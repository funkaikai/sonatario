//! Bounded subtitle transport. URLs and Cookie contents never enter errors or logs.
use super::super::{
    media_auth,
    media_download::{cancelled, configure_download_proxy, kill_process, process_command, RequestGuard},
    media_input::parse_media_url,
};
use eyre::{bail, ContextCompat, Result};
use reqwest::{header, Client};
use std::{path::Path, sync::atomic::Ordering, time::Duration};
use tokio::io::{AsyncRead, AsyncReadExt};
use url::Url;

pub(super) struct Network {
    pub proxy: Option<String>,
    pub cookie: Option<Vec<u8>>,
}

pub(super) fn allowed_url(url: &Url, platform: &str, api: bool) -> bool {
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.as_str().len() > 16_384
    {
        return false;
    }
    let host = url.host_str().unwrap_or_default();
    if api {
        return host == "api.bilibili.com" && ["/x/web-interface/view", "/x/player/wbi/v2"].contains(&url.path());
    }
    match platform {
        "bilibili" => host == "hdslb.com" || host.ends_with(".hdslb.com") || host == "subtitle.bilibili.com",
        "youtube" => {
            ["www.youtube.com", "youtube.com", "www.youtube-nocookie.com"].contains(&host) && url.path() == "/api/timedtext"
        }
        _ => false,
    }
}

pub(super) fn cookie_header(bytes: &[u8], target: &Url) -> Result<header::HeaderValue> {
    if !allowed_url(target, "bilibili", true) {
        bail!("字幕授权目标无效");
    }
    let cookies = media_auth::parse_cookies(bytes, media_auth::now()).map_err(|_| eyre::eyre!("无法读取字幕授权"))?;
    let value = cookies
        .iter()
        .filter(|cookie| {
            (cookie.domain == "api.bilibili.com" || cookie.domain == "bilibili.com" && cookie.subdomains)
                && (target.path() == cookie.path
                    || target.path().starts_with(&cookie.path)
                        && (cookie.path.ends_with('/') || target.path().as_bytes().get(cookie.path.len()) == Some(&b'/')))
        })
        .map(|cookie| format!("{}={}", cookie.name, cookie.value))
        .collect::<Vec<_>>()
        .join("; ");
    let mut header = header::HeaderValue::from_str(&value).map_err(|_| eyre::eyre!("无法读取字幕授权"))?;
    header.set_sensitive(true);
    Ok(header)
}

impl Network {
    pub async fn get(&self, url: Url, platform: &str, api: bool, limit: usize) -> Result<Vec<u8>> {
        if !allowed_url(&url, platform, api) {
            bail!("字幕地址未通过校验");
        }
        let addresses = super::super::media_dns::public_addresses(&url, self.proxy.as_deref()).await?;
        let tunnel = match &self.proxy {
            Some(proxy) => {
                Some(super::super::media_probe_tunnel::open(proxy, *addresses.first().context("字幕地址无效")?, &url).await?)
            }
            None => None,
        };
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .http1_only()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(12));
        builder = if let Some(tunnel) = &tunnel {
            builder.proxy(reqwest::Proxy::all(format!("http://{}", tunnel.address))?)
        } else {
            builder.resolve_to_addrs(url.host_str().context("字幕地址无效")?, &addresses)
        };
        let auth = if api {
            self.cookie.as_deref().map(|bytes| cookie_header(bytes, &url)).transpose()?
        } else {
            None
        };
        let mut request = builder.user_agent("Mozilla/5.0 Sonatario").build()?.get(url).header(
            header::REFERER,
            if platform == "bilibili" {
                "https://www.bilibili.com/"
            } else {
                "https://www.youtube.com/"
            },
        );
        if let Some(cookie) = auth {
            request = request.header(header::COOKIE, cookie);
        }
        let mut response = request.send().await.map_err(|_| eyre::eyre!("字幕网络请求失败"))?;
        if !response.status().is_success() || response.content_length().is_some_and(|size| size > limit as u64) {
            bail!("字幕响应无效");
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| eyre::eyre!("字幕读取失败"))? {
            if bytes.len() + chunk.len() > limit {
                bail!("字幕超过大小限制");
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }
}

async fn bounded(reader: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| eyre::eyre!("字幕读取失败"))?;
    if bytes.len() > limit {
        bail!("字幕响应过大");
    }
    Ok(bytes)
}

pub(super) async fn youtube_metadata(executable: &Path, url: &Url, network: &Network, request: &RequestGuard) -> Result<Vec<u8>> {
    youtube_metadata_with_timeout(executable, url, network, request, Duration::from_secs(40)).await
}

pub(super) async fn youtube_metadata_with_timeout(
    executable: &Path,
    url: &Url,
    network: &Network,
    request: &RequestGuard,
    timeout: Duration,
) -> Result<Vec<u8>> {
    if request.flag.load(Ordering::SeqCst) {
        bail!("字幕读取已取消");
    }
    // Input preflight precedes extraction. Downloader-internal requests share the existing media trust boundary.
    parse_media_url(url.as_str())?;
    let mut command = process_command(executable);
    command.args([
        "--ignore-config",
        "--no-cache-dir",
        "--no-playlist",
        "--skip-download",
        "--simulate",
        "--dump-single-json",
        "--write-subs",
        "--no-warnings",
        "--socket-timeout",
        "12",
        "--retries",
        "0",
        "--extractor-retries",
        "0",
    ]);
    configure_download_proxy(&mut command, network.proxy.as_deref());
    command.args(["--", url.as_str()]);
    let mut child = command.spawn().map_err(|_| eyre::eyre!("无法启动字幕解析器"))?;
    let stdout = child.stdout.take().context("无法读取字幕结果")?;
    let stderr = child.stderr.take().context("无法读取字幕状态")?;
    let result = tokio::select! {
        result = async {
            let (stdout, _, status) = tokio::try_join!(bounded(stdout, 8 * 1024 * 1024), bounded(stderr, 32 * 1024),
                async { child.wait().await.map_err(|_| eyre::eyre!("无法读取字幕进程状态")) })?;
            if !status.success() { bail!("平台字幕暂不可读取"); }
            Ok(stdout)
        } => result,
        _ = cancelled(&request.flag) => Err(eyre::eyre!("字幕读取已取消")),
        _ = tokio::time::sleep(timeout) => Err(eyre::eyre!("字幕读取超时")),
    };
    if result.is_err() {
        kill_process(&mut child).await;
    }
    if request.flag.load(Ordering::SeqCst) {
        bail!("字幕读取已取消");
    }
    result
}
