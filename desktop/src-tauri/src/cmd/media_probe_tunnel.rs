//! One-request proxy tunnel: pin the validated destination IP while retaining origin TLS/Host.
use eyre::{bail, ContextCompat, Result};
use std::{net::SocketAddr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};
use url::Url;

pub(super) struct ProbeTunnel {
    pub address: SocketAddr,
    task: JoinHandle<()>,
}

impl Drop for ProbeTunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(super) async fn open(proxy: &str, target: SocketAddr, origin: &Url) -> Result<ProbeTunnel> {
    if !super::media_input::public_ip(target.ip()) {
        bail!("不支持本机或内网媒体地址");
    }
    let proxy = Url::parse(proxy).map_err(|_| eyre::eyre!("网络代理配置无效"))?;
    if !matches!(proxy.scheme(), "http" | "socks5") || !proxy.username().is_empty() || proxy.password().is_some() {
        bail!("网络代理配置无效");
    }
    let host = proxy.host_str().context("网络代理配置无效")?.trim_matches(['[', ']']);
    let ip = host.parse().map_err(|_| eyre::eyre!("网络代理 IP 无效"))?;
    let port = proxy
        .port_or_known_default()
        .filter(|port| *port > 0)
        .context("网络代理端口无效")?;
    let proxy_address = SocketAddr::new(ip, port);
    let socks = proxy.scheme() == "socks5";
    // Connect and negotiate before exposing the local listener; failure never falls back to direct.
    let upstream = tokio::time::timeout(Duration::from_secs(10), async {
        let mut stream = TcpStream::connect(proxy_address).await?;
        if socks {
            connect_socks(&mut stream, target).await?;
        } else {
            connect_http(&mut stream, target).await?;
        }
        Ok::<_, eyre::Report>(stream)
    })
    .await
    .map_err(|_| eyre::eyre!("连接网络代理超时，请检查代理服务"))?
    .map_err(|_| eyre::eyre!("无法通过网络代理连接媒体地址，请检查代理配置与服务"))?;
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
    let address = listener.local_addr()?;
    let mut origin = origin.clone();
    origin.set_fragment(None);
    let task = tokio::spawn(async move {
        if let Ok(Ok((mut local, _))) = tokio::time::timeout(Duration::from_secs(20), listener.accept()).await {
            let mut upstream = upstream;
            let _ = tokio::time::timeout(Duration::from_secs(20), async {
                forward_request(&mut local, &mut upstream, &origin).await?;
                tokio::io::copy_bidirectional(&mut local, &mut upstream).await?;
                Ok::<_, eyre::Report>(())
            })
            .await;
        }
    });
    Ok(ProbeTunnel { address, task })
}

async fn forward_request(local: &mut TcpStream, upstream: &mut TcpStream, origin: &Url) -> Result<()> {
    let mut headers = Vec::new();
    while !headers.ends_with(b"\r\n\r\n") {
        if headers.len() >= 16384 {
            bail!("媒体请求头过长");
        }
        headers.push(local.read_u8().await?);
    }
    let line_end = headers
        .windows(2)
        .position(|window| window == b"\r\n")
        .context("媒体请求无效")?;
    let first_line = std::str::from_utf8(&headers[..line_end])?;
    if origin.scheme() == "https" {
        let authority = &origin[url::Position::BeforeHost..url::Position::AfterHost];
        let expected = format!(
            "CONNECT {authority}:{} HTTP/1.1",
            origin.port_or_known_default().unwrap_or(443)
        );
        if first_line != expected {
            bail!("媒体请求目标不匹配");
        }
        local.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await?;
    } else {
        if first_line != format!("GET {origin} HTTP/1.1") {
            bail!("媒体请求目标不匹配");
        }
        let path = &origin[url::Position::BeforePath..url::Position::AfterQuery];
        upstream.write_all(format!("GET {path} HTTP/1.1").as_bytes()).await?;
        upstream.write_all(&headers[line_end..]).await?;
    }
    Ok(())
}

async fn connect_http(stream: &mut TcpStream, target: SocketAddr) -> Result<()> {
    // Only the numeric, already validated destination reaches the proxy's CONNECT resolver.
    stream
        .write_all(format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n").as_bytes())
        .await?;
    let mut headers = Vec::new();
    while headers.len() < 8192 {
        headers.push(stream.read_u8().await?);
        if headers.ends_with(b"\r\n\r\n") {
            let status = std::str::from_utf8(&headers)?.lines().next().unwrap_or_default();
            let mut fields = status.split_whitespace();
            if matches!(fields.next(), Some("HTTP/1.0" | "HTTP/1.1")) && fields.next() == Some("200") {
                return Ok(());
            }
            bail!("代理拒绝媒体连接");
        }
    }
    bail!("代理响应过长")
}

async fn connect_socks(stream: &mut TcpStream, target: SocketAddr) -> Result<()> {
    stream.write_all(&[5, 1, 0]).await?;
    let mut greeting = [0; 2];
    stream.read_exact(&mut greeting).await?;
    if greeting != [5, 0] {
        bail!("代理不支持无认证 SOCKS5");
    }
    let mut request = vec![5, 1, 0];
    match target.ip() {
        std::net::IpAddr::V4(ip) => {
            request.push(1);
            request.extend_from_slice(&ip.octets());
        }
        std::net::IpAddr::V6(ip) => {
            request.push(4);
            request.extend_from_slice(&ip.octets());
        }
    }
    request.extend_from_slice(&target.port().to_be_bytes());
    stream.write_all(&request).await?;
    let mut reply = [0; 4];
    stream.read_exact(&mut reply).await?;
    if reply[..3] != [5, 0, 0] {
        bail!("代理拒绝媒体连接");
    }
    let length = match reply[3] {
        1 => 4,
        4 => 16,
        3 => stream.read_u8().await? as usize,
        _ => bail!("代理响应无效"),
    };
    let mut bound_address = vec![0; length + 2];
    stream.read_exact(&mut bound_address).await?;
    Ok(())
}
