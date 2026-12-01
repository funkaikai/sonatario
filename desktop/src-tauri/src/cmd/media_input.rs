//! Validation for user-provided media URLs. Downloader-internal CDN requests are outside this layer.
use eyre::{bail, ContextCompat, Result};
use reqwest::{header, Client, Response};
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};
use url::{Host, Url};

const PLATFORM_DOMAINS: &[&str] = &[
    "bilibili.com",
    "b23.tv",
    "xiaohongshu.com",
    "xhslink.com",
    "youtube.com",
    "youtu.be",
    "douyin.com",
    "iesdouyin.com",
    "weibo.com",
    "weibo.cn",
    "t.cn",
];
const SHORT_DOMAINS: &[&str] = &["b23.tv", "xhslink.com", "youtu.be", "v.douyin.com", "t.cn"];
const MAX_REDIRECTS: usize = 6;
const DOUYIN_URL_TRANSCRIPTION_ENABLED: bool = false;
const DOUYIN_TRANSCRIPTION_DISABLED: &str = "当前版本暂不支持抖音链接转录。可以选择本地音视频文件进行转录。";

pub(crate) struct MediaSource {
    pub url: Url,
    pub source_url: Option<String>,
}

fn domain_matches(host: &str, domain: &str) -> bool {
    host == domain || host.strip_suffix(domain).is_some_and(|prefix| prefix.ends_with('.'))
}

pub(crate) fn platform_host(host: &str) -> bool {
    PLATFORM_DOMAINS.iter().any(|domain| domain_matches(host, domain))
}

pub(super) fn ensure_url_transcription_enabled(url: &Url) -> Result<()> {
    if !DOUYIN_URL_TRANSCRIPTION_ENABLED
        && url.host_str().is_some_and(|host| ["douyin.com", "iesdouyin.com"].iter().any(|domain| domain_matches(host, domain)))
    {
        bail!(DOUYIN_TRANSCRIPTION_DISABLED);
    }
    Ok(())
}

fn short_host(host: &str) -> bool {
    SHORT_DOMAINS.iter().any(|domain| domain_matches(host, domain))
}

pub(crate) fn parse_media_url(input: &str) -> Result<Url> {
    if input.len() > 8192 || input.chars().any(char::is_control) {
        bail!("链接过长或包含无效字符");
    }
    let url = Url::parse(input).map_err(|_| eyre::eyre!("链接格式无效"))?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        bail!("仅支持不含账号密码的 HTTP 或 HTTPS 链接");
    }
    let host = url.host_str().context("链接缺少域名")?;
    if host.ends_with('.') || host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        bail!("不支持本机或内网媒体地址");
    }
    match url.host() {
        Some(Host::Ipv4(ip)) if !public_ip(IpAddr::V4(ip)) => bail!("不支持本机或内网媒体地址"),
        Some(Host::Ipv6(ip)) if !public_ip(IpAddr::V6(ip)) => bail!("不支持本机或内网媒体地址"),
        None => bail!("链接缺少域名"),
        _ => {}
    }
    Ok(url)
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_multicast()
        || a == 0
        || a >= 240
        || (a == 100 && (64..=127).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (b == 18 || b == 19)))
}

fn public_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return public_v4(v4);
    }
    let segments = ip.segments();
    // Globally routed unicast only. Exclude documentation and transition ranges.
    (segments[0] & 0xe000 == 0x2000)
        && segments[0] != 0x2002
        && !(segments[0] == 0x2001 && segments[1] < 0x0200)
        && !(segments[0] == 0x2001 && segments[1] == 0x0db8)
        && !(segments[0] == 0x3fff && segments[1] < 0x1000)
}

pub(crate) fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => public_v6(ip),
    }
}

async fn probe(
    url: &Url,
    addresses: &[SocketAddr],
    proxy: Option<&str>,
) -> Result<(Response, Option<super::media_probe_tunnel::ProbeTunnel>)> {
    let tunnel = match proxy {
        Some(proxy) => Some(super::media_probe_tunnel::open(proxy, *addresses.first().context("媒体地址不可用")?, url).await?),
        None => None,
    };
    let mut client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .http1_only()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        // Never inherit system/environment proxies. Proxy tunnels pin the target IP separately.
        .no_proxy();
    let host = url.host_str().context("链接缺少域名")?;
    client = if let Some(tunnel) = &tunnel {
        client
            .proxy(reqwest::Proxy::all(format!("http://{}", tunnel.address)).map_err(|_| eyre::eyre!("无法初始化媒体代理请求"))?)
    } else {
        client.resolve_to_addrs(host, addresses)
    };
    let client = client
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36")
        .build()
        .map_err(|_| eyre::eyre!("无法初始化媒体请求"))?;
    let response = client
        .get(url.clone())
        .header(header::RANGE, "bytes=0-1023")
        .send()
        .await
        .map_err(|_| eyre::eyre!("无法连接媒体地址，请检查网络或代理配置后重试"))?;
    Ok((response, tunnel))
}

fn media_content_type(value: &str) -> bool {
    let mime = value.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
    mime.starts_with("audio/")
        || mime.starts_with("video/")
        || matches!(
            mime.as_str(),
            "application/vnd.apple.mpegurl" | "application/x-mpegurl" | "application/dash+xml"
        )
}

fn media_signature(bytes: &[u8]) -> bool {
    bytes.starts_with(b"ID3")
        || bytes.starts_with(b"fLaC")
        || bytes.starts_with(b"OggS")
        || bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
        || (bytes.len() >= 12 && (&bytes[4..8] == b"ftyp" || (&bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE")))
        || (bytes.len() > 2 && bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0)
}

/// Public social links retain their exact query (e.g. Xiaohongshu's public share token).
/// A direct URL may carry opaque credentials, so only query-free direct URLs are persisted.
pub(crate) fn persistable_source(url: &Url) -> Option<String> {
    let signed = url.query_pairs().any(|(key, _)| {
        let key = key.to_ascii_lowercase();
        key.contains("signature")
            || key.starts_with("x-amz-")
            || key.starts_with("x-goog-")
            || matches!(
                key.as_str(),
                "sig" | "token" | "access_token" | "auth" | "authorization" | "expires" | "expire" | "wssecret" | "wstime"
            )
    });
    if signed || (!platform_host(url.host_str()?) && url.query().is_some()) {
        return None;
    }
    let mut source = url.clone();
    source.set_fragment(None);
    Some(source.to_string())
}

/// Douyin's mobile share route is not supported by its yt-dlp extractor.
/// Keep the original share URL for provenance and download the same public video.
fn canonical_platform_url(url: &Url) -> Option<Url> {
    if !matches!(url.host_str(), Some("www.iesdouyin.com" | "iesdouyin.com"))
        || url.port().is_some()
    {
        return None;
    }
    let path: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let ["share", "video", id] = path.as_slice() else { return None };
    if !(1..=20).contains(&id.len()) || !id.bytes().all(|byte| byte.is_ascii_digit()) || id.bytes().all(|byte| byte == b'0') {
        return None;
    }
    Url::parse(&format!("https://www.douyin.com/video/{id}")).ok()
}

pub(crate) async fn prepare_media_source(input: &str, proxy: Option<&str>) -> Result<MediaSource> {
    let original = parse_media_url(input)?;
    let source_url = persistable_source(&original);
    let mut url = original;
    for redirect_count in 0..=MAX_REDIRECTS {
        // Normalize after every validated redirect, before resolving the next destination.
        url = canonical_platform_url(&url).unwrap_or(url);
        ensure_url_transcription_enabled(&url)?;
        let addresses = super::media_dns::public_addresses(&url, proxy).await?;
        let host = url.host_str().context("链接缺少域名")?;
        // Established platform pages are handled by their registered yt-dlp extractor.
        // Only application-managed short-link hops and direct-link probes are fetched here.
        if platform_host(host) && !short_host(host) {
            return Ok(MediaSource { url, source_url });
        }
        let (mut response, _tunnel) = probe(&url, &addresses, proxy).await?;
        if response.status().is_redirection() {
            if redirect_count == MAX_REDIRECTS {
                bail!("链接跳转次数过多");
            }
            let location = response
                .headers()
                .get(header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .context("链接跳转地址无效")?;
            let target = url.join(location).map_err(|_| eyre::eyre!("链接跳转地址无效"))?;
            url = parse_media_url(target.as_str())?;
            continue;
        }
        if !response.status().is_success() {
            bail!(
                "媒体地址无法访问（HTTP {}），请确认链接有效且无需登录",
                response.status().as_u16()
            );
        }
        if media_content_type(
            response
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default(),
        ) {
            return Ok(MediaSource { url, source_url });
        }
        // Some storage services use application/octet-stream even for media. Read at most
        // a short signature, never an unbounded body or a website supplied by the model.
        let mut prefix = Vec::new();
        while prefix.len() < 16 {
            let chunk = response.chunk().await.map_err(|_| eyre::eyre!("无法检查媒体内容"))?;
            let Some(chunk) = chunk else {
                break;
            };
            prefix.extend_from_slice(&chunk[..chunk.len().min(1024 - prefix.len())]);
        }
        if media_signature(&prefix) {
            return Ok(MediaSource { url, source_url });
        }
        bail!("该地址不是可识别的音视频直链，或所属平台暂不支持");
    }
    bail!("链接跳转次数过多")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    async fn read_headers(stream: &mut tokio::net::TcpStream) -> Vec<u8> {
        let mut bytes = Vec::new();
        while !bytes.ends_with(b"\r\n\r\n") && bytes.len() < 16384 {
            bytes.push(stream.read_u8().await.unwrap());
        }
        bytes
    }

    #[tokio::test]
    async fn http_proxy_probe_pins_public_ip_and_preserves_origin_host() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let connect = String::from_utf8(read_headers(&mut stream).await).unwrap();
            assert!(connect.starts_with("CONNECT 1.1.1.1:80 HTTP/1.1\r\n"));
            stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
            let request = String::from_utf8(read_headers(&mut stream).await).unwrap();
            assert!(request.starts_with("GET /audio?id=1 HTTP/1.1\r\n"));
            assert!(
                request.to_lowercase().contains("host: media.example:80\r\n")
                    || request.to_lowercase().contains("host: media.example\r\n")
            );
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: 4\r\n\r\nRIFF")
                .await
                .unwrap();
        });
        let origin = Url::parse("http://media.example/audio?id=1").unwrap();
        let (response, _guard) = probe(&origin, &["1.1.1.1:80".parse().unwrap()], Some(&proxy)).await.unwrap();
        assert_eq!(response.bytes().await.unwrap().as_ref(), b"RIFF");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn socks_proxy_probe_uses_numeric_target_and_no_second_dns_lookup() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("socks5://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut greeting = [0; 3];
            stream.read_exact(&mut greeting).await.unwrap();
            assert_eq!(greeting, [5, 1, 0]);
            stream.write_all(&[5, 0]).await.unwrap();
            let mut connect = [0; 10];
            stream.read_exact(&mut connect).await.unwrap();
            assert_eq!(connect, [5, 1, 0, 1, 8, 8, 8, 8, 0, 80]);
            stream.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
            let request = String::from_utf8(read_headers(&mut stream).await).unwrap();
            assert!(request.starts_with("GET /media HTTP/1.1\r\n"));
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: 0\r\n\r\n")
                .await
                .unwrap();
        });
        let origin = Url::parse("http://no-dns-needed.example/media").unwrap();
        let (response, _guard) = probe(&origin, &["8.8.8.8:80".parse().unwrap()], Some(&proxy)).await.unwrap();
        assert!(response.status().is_success());
        server.await.unwrap();
    }

    #[tokio::test]
    async fn https_proxy_probe_keeps_tls_and_rejects_plaintext_origin() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let connect = String::from_utf8(read_headers(&mut stream).await).unwrap();
            assert!(connect.starts_with("CONNECT 1.1.1.1:443 HTTP/1.1\r\n"));
            stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
            let mut tls = [0; 5];
            stream.read_exact(&mut tls).await.unwrap();
            assert_eq!(&tls[..2], &[0x16, 0x03]);
            stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
        });
        let origin = Url::parse("https://media.example/media").unwrap();
        assert!(probe(&origin, &["1.1.1.1:443".parse().unwrap()], Some(&proxy)).await.is_err());
        server.await.unwrap();
    }

    #[tokio::test]
    async fn unavailable_proxy_never_falls_back_to_direct() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let origin = Url::parse("http://media.example/media").unwrap();
        let error = probe(&origin, &["1.1.1.1:80".parse().unwrap()], Some(&proxy))
            .await
            .err()
            .unwrap();
        assert!(error.to_string().contains("网络代理"));
        assert!(
            super::super::media_probe_tunnel::open(&proxy, "127.0.0.1:80".parse().unwrap(), &origin)
                .await
                .is_err()
        );
    }

    #[test]
    fn rejects_non_network_credential_and_private_urls() {
        for input in [
            "file:///tmp/test.mp4",
            "https://user:pass@example.com/a.mp4",
            "http://127.1/a",
            "http://[::1]/a",
            "http://localhost/a",
            "http://10.0.0.1/a",
            "http://[::ffff:192.168.1.1]/a",
            "http://example.com./a",
        ] {
            assert!(parse_media_url(input).is_err(), "accepted {input}");
        }
    }

    #[test]
    fn rejects_non_global_dns_answers_for_both_ip_families() {
        for address in [
            "0.0.0.0",
            "100.64.1.1",
            "169.254.169.254",
            "192.0.2.1",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "::",
            "fc00::1",
            "fe80::1",
            "2001:db8::1",
            "2002:7f00:1::",
        ] {
            assert!(!public_ip(address.parse().unwrap()), "accepted {address}");
        }
        for address in ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"] {
            assert!(public_ip(address.parse().unwrap()));
        }
    }

    #[test]
    fn platform_matching_observes_domain_boundaries() {
        assert!(platform_host("www.bilibili.com"));
        assert!(platform_host("v.douyin.com"));
        assert!(!platform_host("evilyoutube.com"));
        assert!(!platform_host("youtube.com.example.org"));
    }

    #[tokio::test]
    async fn disabled_douyin_transcription_rejects_share_and_video_urls_before_network_access() {
        for input in [
            "https://v.douyin.com/share/",
            "https://www.douyin.com/video/7710047119486821233",
            "https://www.iesdouyin.com/share/video/7710047119486821233/",
        ] {
            let error = prepare_media_source(input, Some("invalid proxy")).await.err().unwrap();
            assert_eq!(error.to_string(), DOUYIN_TRANSCRIPTION_DISABLED, "{input}");
        }
        for input in ["https://evildouyin.com/video/123", "https://douyin.com.example.org/video/123"] {
            assert!(ensure_url_transcription_enabled(&Url::parse(input).unwrap()).is_ok(), "{input}");
        }
    }

    #[tokio::test]
    async fn disabled_douyin_transcription_rejects_redirect_destinations() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            assert!(read_headers(&mut stream).await.starts_with(b"CONNECT 1.1.1.1:80 HTTP/1.1\r\n"));
            stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
            assert!(read_headers(&mut stream).await.starts_with(b"GET /shared HTTP/1.1\r\n"));
            stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: https://v.douyin.com/share/\r\nContent-Length: 0\r\n\r\n").await.unwrap();
        });
        let error = prepare_media_source("http://1.1.1.1/shared", Some(&proxy)).await.err().unwrap();
        assert_eq!(error.to_string(), DOUYIN_TRANSCRIPTION_DISABLED);
        server.await.unwrap();
    }

    #[test]
    fn douyin_mobile_video_shares_use_the_supported_extractor_route() {
        for host in ["www.iesdouyin.com", "iesdouyin.com"] {
            let original = Url::parse(&format!("https://{host}/share/video/7710047119486821233/?region=CN&share_sign=public-share")).unwrap();
            let canonical = canonical_platform_url(&original).unwrap();
            assert_eq!(canonical.as_str(), "https://www.douyin.com/video/7710047119486821233");
            assert_eq!(original.host_str(), Some(host));
            assert_eq!(persistable_source(&original).unwrap(), original.as_str());
            assert!(canonical.query().is_none());
        }
    }

    #[test]
    fn douyin_normalization_rejects_other_hosts_routes_ports_and_non_numeric_ids() {
        for input in [
            "https://iesdouyin.com.evil.test/share/video/7710047119486821233/",
            "https://eviliesdouyin.com/share/video/7710047119486821233/",
            "https://www.iesdouyin.com:8443/share/video/7710047119486821233/",
            "https://www.iesdouyin.com/share/user/7710047119486821233/",
            "https://www.iesdouyin.com/share/video/7710047119486821233/extra",
            "https://www.iesdouyin.com/share/video/000/",
            "https://www.iesdouyin.com/share/video/not-an-id/",
            "https://www.iesdouyin.com/share/video/%31%32%33/",
            "https://www.iesdouyin.com/share/video/123456789012345678901/",
            "https://www.douyin.com/video/7710047119486821233",
            "https://v.douyin.com/OUs6v2SgfA4/",
        ] {
            assert!(canonical_platform_url(&Url::parse(input).unwrap()).is_none(), "{input}");
        }
    }

    #[test]
    fn source_history_omits_signatures_and_direct_query_strings() {
        for input in [
            "https://example.com/media?token=secret",
            "https://example.com/media?opaque=value",
            "https://www.youtube.com/watch?v=test&signature=secret",
        ] {
            assert_eq!(persistable_source(&Url::parse(input).unwrap()), None);
        }
        assert!(persistable_source(&Url::parse("https://www.youtube.com/watch?v=test").unwrap()).is_some());
        assert!(
            persistable_source(&Url::parse("https://www.xiaohongshu.com/explore/a?xsec_token=publicshare").unwrap()).is_some()
        );
    }

    #[test]
    fn identifies_media_by_type_or_signature_not_extension() {
        assert!(media_content_type("video/mp4; charset=binary"));
        assert!(media_content_type("application/vnd.apple.mpegurl"));
        assert!(media_signature(b"\0\0\0\x18ftypisom"));
        assert!(!media_content_type("text/html"));
        assert!(!media_signature(b"<html>not a video.mp4</html>"));
    }
}
