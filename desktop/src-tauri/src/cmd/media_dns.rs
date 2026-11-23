//! Resolve media hosts through the selected route before validating destination addresses.
use eyre::{bail, ContextCompat, Result};
use reqwest::{header, Client};
use serde::Deserialize;
use std::{net::SocketAddr, time::Duration};
use url::{Host, Url};

const RESOLVER: &str = "https://1.1.1.1/dns-query";
const MAX_DNS_BYTES: usize = 32 * 1024;

#[derive(Deserialize)]
struct DnsResponse {
    #[serde(rename = "Status")]
    status: u16,
    #[serde(rename = "TC", default)]
    truncated: bool,
    #[serde(rename = "Question")]
    questions: Vec<DnsQuestion>,
    #[serde(rename = "Answer", default)]
    answers: Vec<DnsAnswer>,
}

#[derive(Deserialize)]
struct DnsQuestion {
    name: String,
    #[serde(rename = "type")]
    record_type: u16,
}

#[derive(Deserialize)]
struct DnsAnswer {
    #[serde(rename = "type")]
    record_type: u16,
    data: String,
}

fn checked_addresses(addresses: Vec<SocketAddr>, proxied: bool) -> Result<Vec<SocketAddr>> {
    if addresses.is_empty() || addresses.iter().any(|address| !super::media_input::public_ip(address.ip())) {
        if proxied {
            bail!("代理加密 DNS 返回了本机、内网、特殊地址或空结果，已停止下载，请检查链接和代理服务");
        }
        bail!("系统 DNS 将媒体域名解析为本机、内网或特殊地址，已停止下载；关闭 Sonatario 代理不会改变系统 DNS，请检查 DNS，或启用可用的媒体下载代理后重试");
    }
    Ok(addresses)
}

fn parse_answers(bytes: &[u8], host: &str, record_type: u16, port: u16) -> Result<Vec<SocketAddr>> {
    let response: DnsResponse = serde_json::from_slice(bytes).map_err(|_| eyre::eyre!("代理加密 DNS 响应格式无效"))?;
    if response.status != 0
        || response.truncated
        || response.questions.len() != 1
        || !response.questions[0].name.trim_end_matches('.').eq_ignore_ascii_case(host)
        || response.questions[0].record_type != record_type
    {
        bail!("代理加密 DNS 查询失败，请检查链接和代理服务");
    }
    let mut addresses = Vec::new();
    for answer in response.answers {
        // CNAME records accompany address answers; never treat their text as an address.
        if answer.record_type != record_type {
            if answer.record_type != 5 {
                bail!("代理加密 DNS 响应类型不匹配");
            }
            continue;
        }
        let ip: std::net::IpAddr = answer.data.parse().map_err(|_| eyre::eyre!("代理加密 DNS 地址无效"))?;
        if (record_type == 1) != ip.is_ipv4() {
            bail!("代理加密 DNS 地址类型无效");
        }
        addresses.push(SocketAddr::new(ip, port));
    }
    Ok(addresses)
}

async fn proxy_query(host: &str, port: u16, record_type: u16, proxy: &str) -> Result<Vec<SocketAddr>> {
    // Fixed resolver IP: neither its bootstrap nor the media query uses system DNS.
    // Reuse the numeric-target tunnel for HTTP and SOCKS5, retaining HTTPS certificate checks.
    let mut endpoint = Url::parse(RESOLVER)?;
    endpoint
        .query_pairs_mut()
        .append_pair("name", host)
        .append_pair("type", &record_type.to_string());
    let tunnel = super::media_probe_tunnel::open(proxy, "1.1.1.1:443".parse()?, &endpoint).await?;
    let client = Client::builder()
        .no_proxy()
        .proxy(reqwest::Proxy::all(format!("http://{}", tunnel.address))?)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .http1_only()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| eyre::eyre!("无法初始化代理加密 DNS 请求"))?;
    let mut response = client
        .get(endpoint)
        .header(header::ACCEPT, "application/dns-json")
        .send()
        .await
        .map_err(|_| eyre::eyre!("无法通过网络代理查询媒体 DNS，请检查代理服务"))?;
    if !response.status().is_success() {
        bail!("代理加密 DNS 服务不可用（HTTP {}）", response.status().as_u16());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| eyre::eyre!("读取代理加密 DNS 响应失败"))? {
        if bytes.len() + chunk.len() > MAX_DNS_BYTES {
            bail!("代理加密 DNS 响应过大");
        }
        bytes.extend_from_slice(&chunk);
    }
    parse_answers(&bytes, host, record_type, port)
}

pub(super) async fn public_addresses(url: &Url, proxy: Option<&str>) -> Result<Vec<SocketAddr>> {
    let host = url.host_str().context("链接缺少域名")?.trim_matches(['[', ']']);
    let port = url.port_or_known_default().unwrap_or(443);
    let addresses = match url.host() {
        Some(Host::Ipv4(ip)) => vec![SocketAddr::new(ip.into(), port)],
        Some(Host::Ipv6(ip)) => vec![SocketAddr::new(ip.into(), port)],
        _ => match proxy {
            Some(proxy) => {
                let (mut ipv4, ipv6) = tokio::try_join!(proxy_query(host, port, 1, proxy), proxy_query(host, port, 28, proxy))?;
                ipv4.extend(ipv6);
                ipv4
            }
            None => tokio::time::timeout(Duration::from_secs(10), tokio::net::lookup_host((host, port)))
                .await
                .map_err(|_| eyre::eyre!("系统 DNS 解析超时，请检查网络或 DNS"))?
                .map_err(|_| eyre::eyre!("系统 DNS 无法解析媒体域名，请检查网络或 DNS"))?
                .collect(),
        },
    };
    checked_addresses(addresses, proxy.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn response(record_type: u16, data: &str) -> Vec<u8> {
        serde_json::to_vec(
            &json!({"Status": 0, "Question": [{"name": "www.youtube.com.", "type": record_type}],
            "Answer": [{"type": record_type, "data": data}]}),
        )
        .unwrap()
    }

    #[test]
    fn parses_public_dns_records_and_preserves_the_media_port() {
        for (kind, ip) in [(1, "142.251.151.4"), (28, "2001:4860:4829:400::")] {
            let addresses = parse_answers(&response(kind, ip), "www.youtube.com", kind, 8443).unwrap();
            assert_eq!(addresses, vec![SocketAddr::new(ip.parse().unwrap(), 8443)]);
            assert!(checked_addresses(addresses, true).is_ok());
        }
    }

    #[test]
    fn rejects_mixed_public_and_nonpublic_results_without_echoing_addresses() {
        for bad in ["2001::1", "198.18.0.1", "127.0.0.1", "10.0.0.1", "::1", "fc00::1"] {
            for proxy in [false, true] {
                let addresses = vec![
                    "142.251.151.4:443".parse().unwrap(),
                    SocketAddr::new(bad.parse().unwrap(), 443),
                ];
                let error = checked_addresses(addresses, proxy).unwrap_err().to_string();
                assert!(!error.contains(bad));
                assert!(error.contains(if proxy { "代理加密 DNS" } else { "系统 DNS" }));
            }
        }
        assert!(checked_addresses(Vec::new(), true).is_err());
    }

    #[test]
    fn rejects_mismatched_or_failed_dns_responses() {
        let valid = response(1, "142.251.151.4");
        assert!(parse_answers(&valid, "different.example", 1, 443).is_err());
        assert!(parse_answers(&valid, "www.youtube.com", 28, 443).is_err());
        for bad in [response(1, "::1"), response(28, "127.0.0.1"), response(1, "not-an-ip")] {
            assert!(parse_answers(&bad, "www.youtube.com", 1, 443).is_err());
        }
        for field in ["Status", "TC"] {
            let mut body: serde_json::Value = serde_json::from_slice(&valid).unwrap();
            body[field] = if field == "Status" { json!(3) } else { json!(true) };
            assert!(parse_answers(&serde_json::to_vec(&body).unwrap(), "www.youtube.com", 1, 443).is_err());
        }
    }

    #[tokio::test]
    async fn literal_addresses_do_not_use_dns_or_proxy_but_remain_validated() {
        let url = Url::parse("https://1.1.1.1/media").unwrap();
        assert_eq!(
            public_addresses(&url, Some("invalid-proxy")).await.unwrap(),
            vec!["1.1.1.1:443".parse().unwrap()]
        );
        assert!(public_addresses(&Url::parse("https://127.0.0.1/media").unwrap(), None)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn unavailable_proxy_fails_without_using_system_dns_or_direct_access() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let error = public_addresses(&Url::parse("https://media.invalid/audio").unwrap(), Some(&proxy))
            .await
            .unwrap_err();
        assert!(error.to_string().contains("网络代理"));
        assert!(!error.to_string().contains("系统 DNS"));
    }

    #[tokio::test]
    async fn proxy_dns_connects_to_fixed_resolver_and_keeps_tls_validation() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        for scheme in ["http", "socks5"] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let proxy = format!("{scheme}://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let (mut stream, _) = listener.accept().await.unwrap();
                if scheme == "http" {
                    let mut headers = Vec::new();
                    while !headers.ends_with(b"\r\n\r\n") {
                        assert!(headers.len() < 1024);
                        headers.push(stream.read_u8().await.unwrap());
                    }
                    assert_eq!(headers, b"CONNECT 1.1.1.1:443 HTTP/1.1\r\nHost: 1.1.1.1:443\r\n\r\n");
                    stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
                } else {
                    let mut greeting = [0; 3];
                    stream.read_exact(&mut greeting).await.unwrap();
                    assert_eq!(greeting, [5, 1, 0]);
                    stream.write_all(&[5, 0]).await.unwrap();
                    let mut destination = [0; 10];
                    stream.read_exact(&mut destination).await.unwrap();
                    assert_eq!(destination, [5, 1, 0, 1, 1, 1, 1, 1, 1, 187]);
                    stream.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
                }
                // The resolver query must begin with a TLS handshake, never plaintext DNS.
                let mut tls_header = [0; 3];
                stream.read_exact(&mut tls_header).await.unwrap();
                assert_eq!(&tls_header[..2], &[0x16, 0x03]);
                // Plaintext/invalid TLS from a proxy must not be accepted as a DNS reply.
                stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
            });
            assert!(proxy_query("media.invalid", 443, 1, &proxy).await.is_err());
            server.await.unwrap();
        }
    }

    #[tokio::test]
    #[ignore = "requires an explicitly selected public URL and a running user proxy"]
    async fn live_proxy_source_preflight() {
        let input = std::env::var("VIBE_MEDIA_DNS_TEST_URL").expect("VIBE_MEDIA_DNS_TEST_URL");
        let proxy = std::env::var("VIBE_MEDIA_DNS_TEST_PROXY").expect("VIBE_MEDIA_DNS_TEST_PROXY");
        let source = super::super::media_input::prepare_media_source(&input, Some(&proxy))
            .await
            .unwrap();
        assert_eq!(source.url, Url::parse(&input).unwrap());
    }
}
