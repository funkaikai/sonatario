//! Read-only, bounded Bilibili collection expansion using the app-owned yt-dlp.
use super::{
    media_auth::download_cookies,
    media_download::{cancelled, configure_download_proxy, downloader_name, kill_process, process_command, RequestGuard},
    media_failure::DownloadFailure,
    media_input::{parse_media_url, prepare_media_source},
    media_proxy,
};
use eyre::{bail, ContextCompat, Result};
use reqwest::{header, Client};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::Path,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncRead, AsyncReadExt};
use url::Url;

const PAGE_SIZE: usize = 50;
const PREVIEW_LIMIT: usize = 200;
const TIMEOUT: Duration = Duration::from_secs(60);
const MAX_STDOUT: usize = 4 * 1024 * 1024;
const MAX_STDERR: usize = 32 * 1024;
const MAX_METADATA_BYTES: usize = 512 * 1024;
const API_PAGE_SIZE: usize = 30;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCollectionPage {
    platform: &'static str,
    id: String,
    title: String,
    url: String,
    entries: Vec<MediaCollectionEntry>,
    has_more: bool,
}

#[derive(Debug, Serialize)]
pub struct MediaCollectionEntry {
    url: String,
    title: String,
    index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,
}

struct CollectionSource {
    id: String,
    url: String,
}

fn numeric_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 20 && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn collection_source(input: &str) -> Result<CollectionSource> {
    let url = parse_media_url(input)?;
    if url.scheme() != "https" || url.port().is_some() {
        bail!("请提供 B 站视频、合集或系列列表 HTTPS 链接");
    }
    if matches!(url.host_str(), Some("www.bilibili.com" | "bilibili.com")) {
        let (url, bvid) = video_url(url.as_str()).context("分集视频链接无效")?;
        return Ok(CollectionSource {
            id: format!("parts:{bvid}"),
            url: url.split('?').next().context("分集视频链接无效")?.to_string(),
        });
    }
    if url.host_str() != Some("space.bilibili.com") {
        bail!("请提供 B 站视频、合集或系列列表 HTTPS 链接");
    }
    let segments: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let (mid, sid, kind) = match segments.as_slice() {
        [mid, "lists", sid] => {
            let types: Vec<_> = url
                .query_pairs()
                .filter(|(name, _)| name == "type")
                .map(|(_, value)| value.into_owned())
                .collect();
            let kind = match types.as_slice() {
                [] => "season",
                [kind] if kind == "season" => "season",
                [kind] if kind == "series" => "series",
                _ => bail!("合集类型无效，请使用 B 站原始合集链接"),
            };
            (*mid, (*sid).to_owned(), kind)
        }
        [mid, "channel", page @ ("collectiondetail" | "seriesdetail")] => {
            let ids: Vec<_> = url
                .query_pairs()
                .filter(|(name, _)| name == "sid")
                .map(|(_, value)| value.into_owned())
                .collect();
            let [sid] = ids.as_slice() else {
                bail!("合集链接缺少有效的 sid")
            };
            (*mid, sid.clone(), if *page == "seriesdetail" { "series" } else { "season" })
        }
        _ => bail!("该链接不是 B 站 UP 主合集或系列列表"),
    };
    if !numeric_id(mid) || !numeric_id(&sid) {
        bail!("合集标识无效，请使用 B 站原始合集链接");
    }
    Ok(CollectionSource {
        id: format!("{kind}:{mid}:{sid}"),
        url: format!("https://space.bilibili.com/{mid}/lists/{sid}?type={kind}"),
    })
}

#[derive(Deserialize)]
struct Playlist {
    #[serde(rename = "_type")]
    kind: Option<String>,
    title: Option<String>,
    #[serde(default)]
    entries: Vec<Option<PlaylistEntry>>,
    webpage_url: Option<String>,
    duration: Option<f64>,
}

#[derive(Deserialize)]
struct PlaylistEntry {
    url: Option<String>,
    webpage_url: Option<String>,
    title: Option<String>,
    duration: Option<f64>,
}

fn clean_title(value: Option<String>, fallback: &str) -> String {
    let title = value
        .unwrap_or_default()
        .chars()
        .filter(|character| !character.is_control())
        .take(500)
        .collect::<String>();
    if title.trim().is_empty() {
        fallback.to_owned()
    } else {
        title.trim().to_owned()
    }
}

/// Never pass extractor-generated arbitrary URLs, credentials, or CDN signatures into the queue.
fn video_url(value: &str) -> Option<(String, String)> {
    let parsed = Url::parse(value).ok()?;
    if parsed.scheme() != "https"
        || !matches!(parsed.host_str(), Some("www.bilibili.com" | "bilibili.com"))
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return None;
    }
    let segments: Vec<_> = parsed.path().trim_matches('/').split('/').collect();
    let ["video", bvid] = segments.as_slice() else { return None };
    if bvid.len() != 12 || !bvid.starts_with("BV") || !bvid.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return None;
    }
    let pages: Vec<_> = parsed
        .query_pairs()
        .filter(|(key, _)| key == "p")
        .map(|(_, value)| value.into_owned())
        .collect();
    let mut url = Url::parse(&format!("https://www.bilibili.com/video/{bvid}/")).ok()?;
    match pages.as_slice() {
        [] => {}
        [page] if numeric_id(page) && page.len() <= 10 && page.parse::<u32>().ok().is_some_and(|page| page > 0) => {
            url.query_pairs_mut().append_pair("p", &page.parse::<u32>().ok()?.to_string());
        }
        _ => return None,
    }
    Some((url.into(), (*bvid).to_owned()))
}

fn parse_playlist(bytes: &[u8], source: CollectionSource, offset: usize) -> Result<MediaCollectionPage> {
    let mut playlist: Playlist =
        serde_json::from_slice(bytes).map_err(|_| eyre::eyre!("下载器未返回有效的合集清单，请检查链接或下载器版本"))?;
    let part_bvid = source.id.strip_prefix("parts:");
    if part_bvid.is_some() && matches!(playlist.kind.as_deref(), None | Some("video")) && offset == 0 {
        let (url, bvid) =
            video_url(playlist.webpage_url.as_deref().context("视频清单缺少来源链接")?).context("视频清单的来源链接无效")?;
        if Some(bvid.as_str()) != part_bvid {
            bail!("分集清单包含其他视频");
        }
        playlist.entries = vec![Some(PlaylistEntry {
            url: Some(url),
            webpage_url: None,
            title: playlist.title.clone(),
            duration: playlist.duration,
        })];
        playlist.kind = Some("playlist".to_string());
    }
    if playlist.kind.as_deref() != Some("playlist") || playlist.entries.len() > PAGE_SIZE + 1 {
        bail!("下载器返回的合集清单格式无效");
    }
    // Keep the platform's "more items" signal even at the UI preview cap, so the UI can explain
    // that additional videos exist instead of silently presenting the first 200 as a full list.
    let has_more = playlist.entries.len() > PAGE_SIZE;
    let multiple_parts = playlist.entries.len() > 1 || offset > 0;
    if let Some(expected_bvid) = part_bvid {
        for (index, entry) in playlist.entries.iter().enumerate() {
            let entry = entry.as_ref().context("分集清单不完整，请重新解析")?;
            let (url, bvid) = video_url(
                entry
                    .url
                    .as_deref()
                    .or(entry.webpage_url.as_deref())
                    .context("分集缺少链接")?,
            )
            .context("分集链接无效")?;
            let part = Url::parse(&url)?
                .query_pairs()
                .find(|(key, _)| key == "p")
                .and_then(|(_, value)| value.parse::<usize>().ok());
            if bvid != expected_bvid || (multiple_parts || part.is_some()) && part != Some(offset + index + 1) {
                bail!("分集清单的视频或原始位置不一致，请重新解析");
            }
        }
    }
    let mut seen = HashSet::new();
    let entries = playlist
        .entries
        .into_iter()
        .take(PAGE_SIZE)
        .enumerate()
        .filter_map(|(index, entry)| {
            let entry = entry?;
            let (url, bvid) = video_url(entry.url.as_deref().or(entry.webpage_url.as_deref())?)?;
            if !seen.insert(url.clone()) {
                return None;
            }
            Some(MediaCollectionEntry {
                url,
                title: clean_title(entry.title, &format!("视频 {} · {bvid}", offset + index + 1)),
                index: offset + index + 1,
                duration: entry.duration.filter(|duration| duration.is_finite() && *duration > 0.0),
            })
        })
        .collect::<Vec<_>>();
    if entries.is_empty() && offset == 0 {
        bail!("未找到可用视频；合集可能为空、不可访问或暂不受当前下载器支持");
    }
    Ok(MediaCollectionPage {
        platform: "bilibili",
        id: source.id,
        title: clean_title(playlist.title, "未命名合集"),
        url: source.url,
        entries,
        has_more,
    })
}

#[derive(Deserialize)]
struct MetadataResponse {
    code: i32,
    data: Option<MetadataData>,
}

#[derive(Deserialize)]
struct MetadataData {
    archives: Vec<VideoMetadata>,
}

#[derive(Deserialize)]
struct VideoMetadata {
    bvid: String,
    title: Option<String>,
    duration: Option<f64>,
}

fn parse_metadata(bytes: &[u8]) -> Result<Vec<VideoMetadata>> {
    let response: MetadataResponse = serde_json::from_slice(bytes).map_err(|_| eyre::eyre!("合集元信息格式无效"))?;
    if response.code != 0 {
        bail!("平台未返回合集元信息")
    }
    let rows = response.data.context("合集元信息缺少内容")?.archives;
    if rows.len() > API_PAGE_SIZE {
        bail!("合集元信息超过分页上限")
    }
    Ok(rows
        .into_iter()
        .filter(|row| video_url(&format!("https://www.bilibili.com/video/{}/", row.bvid)).is_some())
        .collect())
}

fn metadata_url(id: &str, page: usize) -> Result<Url> {
    let parts: Vec<_> = id.split(':').collect();
    let [kind @ ("season" | "series"), mid, sid] = parts.as_slice() else {
        bail!("合集标识无效")
    };
    if !numeric_id(mid) || !numeric_id(sid) {
        bail!("合集标识无效")
    }
    let season = *kind == "season";
    let mut url = Url::parse(if season {
        "https://api.bilibili.com/x/polymer/web-space/seasons_archives_list"
    } else {
        "https://api.bilibili.com/x/series/archives"
    })?;
    url.query_pairs_mut()
        .append_pair("mid", mid)
        .append_pair(if season { "season_id" } else { "series_id" }, sid)
        .append_pair(if season { "page_num" } else { "pn" }, &page.to_string())
        .append_pair(if season { "page_size" } else { "ps" }, &API_PAGE_SIZE.to_string());
    Ok(url)
}

/// Use only the app-generated cookie jar, with domain/path scoping for the fixed HTTPS API.
async fn metadata_cookies(path: Option<&Path>, target: &Url) -> Result<Option<header::HeaderValue>> {
    let Some(path) = path else { return Ok(None) };
    let bytes = bounded_output(
        tokio::fs::File::open(path)
            .await
            .map_err(|_| eyre::eyre!("无法读取授权登录态"))?,
        1024 * 1024,
    )
    .await?;
    cookie_header(
        &String::from_utf8(bytes).map_err(|_| eyre::eyre!("授权登录态格式无效"))?,
        target,
    )
}

fn cookie_header(jar: &str, target: &Url) -> Result<Option<header::HeaderValue>> {
    if target.scheme() != "https" || target.host_str() != Some("api.bilibili.com") {
        bail!("授权登录态目标无效")
    }
    let mut cookies = Vec::new();
    for line in jar.lines() {
        let line = line.strip_prefix("#HttpOnly_").unwrap_or(line);
        if line.starts_with('#') || line.trim().is_empty() {
            continue;
        }
        let fields: Vec<_> = line.split('\t').collect();
        if fields.len() != 7 {
            continue;
        }
        if fields[5..].iter().any(|value| value.chars().any(char::is_control)) {
            bail!("授权登录态格式无效")
        }
        let domain = fields[0].trim_start_matches('.');
        let host = "api.bilibili.com";
        let matches_domain = domain == host || fields[1] == "TRUE" && domain == "bilibili.com";
        let cookie_path = fields[2];
        let matches_path = target.path() == cookie_path
            || target.path().starts_with(cookie_path)
                && (cookie_path.ends_with('/') || target.path().as_bytes().get(cookie_path.len()) == Some(&b'/'));
        if !matches_domain || !matches_path {
            continue;
        }
        cookies.push(format!("{}={}", fields[5], fields[6]));
    }
    if cookies.is_empty() {
        return Ok(None);
    }
    let mut value = header::HeaderValue::from_str(&cookies.join("; ")).map_err(|_| eyre::eyre!("授权登录态格式无效"))?;
    value.set_sensitive(true);
    Ok(Some(value))
}

fn apply_metadata(page: &mut MediaCollectionPage, rows: &[VideoMetadata]) {
    for entry in &mut page.entries {
        let Some((_, bvid)) = video_url(&entry.url) else { continue };
        if let Some(row) = rows.iter().find(|row| row.bvid == bvid) {
            entry.title = clean_title(row.title.clone(), &entry.title);
            if let Some(duration) = row.duration.filter(|duration| duration.is_finite() && *duration > 0.0) {
                entry.duration = Some(duration);
            }
        }
    }
}

async fn enrich_metadata(
    page: &mut MediaCollectionPage,
    offset: usize,
    cookies: Option<&Path>,
    proxy: Option<&str>,
) -> Result<()> {
    // A displayed block of 50 items overlaps at most three 30-item API pages. Never fetch per video.
    let first = offset / API_PAGE_SIZE + 1;
    let last = (offset + PAGE_SIZE - 1) / API_PAGE_SIZE + 1;
    let endpoint = metadata_url(&page.id, first)?;
    let addresses = super::media_dns::public_addresses(&endpoint, proxy).await?;
    let cookie = metadata_cookies(cookies, &endpoint).await?;
    for number in first..=last {
        let endpoint = metadata_url(&page.id, number)?;
        let tunnel = match proxy {
            Some(proxy) => {
                Some(super::media_probe_tunnel::open(proxy, *addresses.first().context("合集元信息地址无效")?, &endpoint).await?)
            }
            None => None,
        };
        let mut client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .http1_only()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(8));
        client = if let Some(tunnel) = &tunnel {
            client.proxy(reqwest::Proxy::all(format!("http://{}", tunnel.address))?)
        } else {
            client.resolve_to_addrs("api.bilibili.com", &addresses)
        };
        let mut request = client
            .user_agent("Mozilla/5.0 Sonatario")
            .build()?
            .get(endpoint)
            .header(header::REFERER, &page.url);
        if let Some(cookie) = &cookie {
            request = request.header(header::COOKIE, cookie);
        }
        let mut response = request.send().await.map_err(|_| eyre::eyre!("无法获取合集元信息"))?;
        if !response.status().is_success() {
            bail!("合集元信息暂不可用")
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| eyre::eyre!("无法读取合集元信息"))? {
            if bytes.len() + chunk.len() > MAX_METADATA_BYTES {
                bail!("合集元信息超过上限")
            }
            bytes.extend_from_slice(&chunk);
        }
        apply_metadata(page, &parse_metadata(&bytes)?);
    }
    Ok(())
}

async fn bounded_output(reader: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| eyre::eyre!("无法读取合集解析结果"))?;
    if bytes.len() > limit {
        bail!("合集解析输出超过上限，请缩小范围或检查下载器")
    }
    Ok(bytes)
}

async fn run_extractor(
    executable: &Path,
    source: &CollectionSource,
    offset: usize,
    cookies: Option<&Path>,
    proxy: Option<&str>,
    request: &RequestGuard,
    remaining: Duration,
) -> Result<Vec<u8>> {
    let mut command = process_command(executable);
    command.args([
        "--ignore-config",
        "--no-cache-dir",
        "--flat-playlist",
        "--yes-playlist",
        "--skip-download",
        "--dump-single-json",
        "--no-warnings",
        "--socket-timeout",
        "15",
        "--retries",
        "0",
        "--extractor-retries",
        "0",
        "--playlist-items",
        &format!("{}:{}", offset + 1, offset + PAGE_SIZE + 1),
    ]);
    if let Some(cookies) = cookies {
        command.arg("--cookies").arg(cookies);
    }
    configure_download_proxy(&mut command, proxy);
    command.args(["--", &source.url]);
    let mut child = command
        .spawn()
        .map_err(|_| eyre::eyre!("无法启动合集解析器，请检查 yt-dlp 是否已安装"))?;
    let stdout = child.stdout.take().context("无法读取合集清单")?;
    let stderr = child.stderr.take().context("无法读取合集解析状态")?;
    let result = tokio::select! {
        result = async {
            let (stdout, stderr, status) = tokio::try_join!(
                bounded_output(stdout, MAX_STDOUT), bounded_output(stderr, MAX_STDERR),
                async { child.wait().await.map_err(|_| eyre::eyre!("无法读取合集解析进程状态")) },
            )?;
            if !status.success() {
                let failure = DownloadFailure::classify(&String::from_utf8_lossy(&stderr));
                tracing::warn!(request_id = %request.id, code = failure.code, http_status = failure.http_status, exit_code = status.code(), "media_collection_failed");
                bail!(failure.user_message(true, cookies.is_some()));
            }
            Ok(stdout)
        } => result,
        _ = cancelled(&request.flag) => Err(eyre::eyre!("合集解析已取消")),
        _ = tokio::time::sleep(remaining) => Err(eyre::eyre!("合集解析超时，请检查网络或稍后重试")),
    };
    if result.is_err() {
        kill_process(&mut child).await;
    }
    if request.flag.load(Ordering::SeqCst) {
        bail!("合集解析已取消")
    }
    result
}

#[tauri::command]
pub async fn resolve_media_collection(
    app: AppHandle,
    url: String,
    request_id: String,
    offset: usize,
) -> Result<MediaCollectionPage> {
    if offset >= PREVIEW_LIMIT || offset % PAGE_SIZE != 0 {
        bail!("合集分页位置无效")
    }
    let started = Instant::now();
    let source = collection_source(&url)?;
    let request = RequestGuard::begin(request_id)?;
    if request.flag.load(Ordering::SeqCst) {
        bail!("合集解析已取消")
    }
    let proxy = media_proxy::load(&app)?.proxy_url()?;
    tokio::select! {
        result = prepare_media_source(&source.url, proxy.as_deref()) => { result?; },
        _ = cancelled(&request.flag) => bail!("合集解析已取消"),
        _ = tokio::time::sleep(TIMEOUT) => bail!("合集解析超时，请检查网络或稍后重试"),
    }
    let executable = app
        .path()
        .app_local_data_dir()
        .map_err(|_| eyre::eyre!("无法获取下载器目录"))?
        .join(downloader_name());
    if !executable.is_file() {
        bail!("媒体下载器尚未安装，请先安装 yt-dlp 后重试")
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755))
            .await
            .map_err(|_| eyre::eyre!("无法设置下载器权限"))?;
    }
    let directory = tempfile::Builder::new()
        .prefix("vibe-collection-")
        .tempdir_in(crate::ffmpeg::get_vibe_temp_folder())
        .map_err(|_| eyre::eyre!("无法创建合集解析临时目录"))?;
    let cookies = download_cookies(&source.url, directory.path())?;
    let output = run_extractor(
        &executable,
        &source,
        offset,
        cookies.as_ref().map(|cookies| cookies.path()),
        proxy.as_deref(),
        &request,
        TIMEOUT.saturating_sub(started.elapsed()),
    )
    .await?;
    let mut page = parse_playlist(&output, source, offset)?;
    // Metadata is optional. A platform/API failure must not discard an already valid playlist.
    if !page.id.starts_with("parts:") {
        tokio::select! {
            result = enrich_metadata(&mut page, offset, cookies.as_ref().map(|cookies| cookies.path()), proxy.as_deref()) => {
                if result.is_err() { tracing::debug!(request_id = %request.id, "media_collection_metadata_unavailable"); }
            },
            _ = cancelled(&request.flag) => bail!("合集解析已取消"),
            _ = tokio::time::sleep(TIMEOUT.saturating_sub(started.elapsed())) => {},
        }
    }
    if request.flag.load(Ordering::SeqCst) {
        bail!("合集解析已取消")
    }
    Ok(page)
}

#[cfg(test)]
#[path = "media_collection_tests.rs"]
mod tests;
