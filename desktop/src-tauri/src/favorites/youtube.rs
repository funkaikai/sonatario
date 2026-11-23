use super::{
    platforms::{self, Http, MAX_ITEMS},
    types::{Folder, Item, Platform, Session},
};
use crate::cmd::media_download::{configure_download_proxy, downloader_name, kill_process, process_command};
use eyre::{bail, eyre, Result};
use reqwest::Method;
use serde::Deserialize;
use std::{collections::HashSet, io::Write, time::Duration};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncRead, AsyncReadExt};
use url::Url;

const MAX_STDOUT: usize = 4 * 1024 * 1024;
const MAX_STDERR: usize = 128 * 1024;
const FEED: &str = "https://www.youtube.com/feed/playlists";

fn logged_in(bytes: &[u8]) -> bool {
    let html = String::from_utf8_lossy(bytes);
    // Parse actual bootstrap objects, rather than matching user-controlled page text.
    html.match_indices("ytcfg.set(").any(|(offset, token)| {
        serde_json::Deserializer::from_str(&html[offset + token.len()..])
            .into_iter::<serde_json::Value>()
            .next()
            .and_then(|value| value.ok())
            .and_then(|value| value.get("LOGGED_IN").and_then(|v| v.as_bool()))
            == Some(true)
    })
}

async fn check_session(app: &AppHandle, session: &Session) -> Result<()> {
    let html = Http::new(app, Platform::Youtube, session)?
        .bytes(Method::GET, Url::parse(FEED)?, &[])
        .await?;
    if !logged_in(&html) {
        bail!("YouTube 未确认已登录，可能需要浏览器验证，请重新连接后再读取收藏")
    }
    Ok(())
}

fn playlist_id(id: &str) -> bool {
    id == "WL"
        || (id.starts_with("PL")
            && (12..=100).contains(&id.len())
            && id.bytes().all(|v| v.is_ascii_alphanumeric() || matches!(v, b'_' | b'-')))
}

fn playlist_url(id: &str) -> String {
    format!("https://www.youtube.com/playlist?list={id}")
}

pub(super) fn validate_folder(folder: &Folder) -> Result<()> {
    if !playlist_id(&folder.id) || folder.url != playlist_url(&folder.id) {
        bail!("YouTube 播放列表地址与标识不匹配，请重新读取播放列表")
    }
    Ok(())
}

async fn bounded(reader: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    reader
        .take((limit + 1) as u64)
        .read_to_end(&mut body)
        .await
        .map_err(|_| eyre!("无法读取 YouTube 收藏清单"))?;
    if body.len() > limit {
        bail!("YouTube 收藏清单超过读取上限")
    }
    Ok(body)
}

async fn extract(app: &AppHandle, session: &Session, url: &str) -> Result<Playlist> {
    if url != FEED {
        let parsed = Url::parse(url).map_err(|_| eyre!("YouTube 收藏地址无效"))?;
        let id = parsed
            .query_pairs()
            .find(|(key, _)| key == "list")
            .map(|(_, value)| value.into_owned())
            .unwrap_or_default();
        if !playlist_id(&id) || playlist_url(&id) != url {
            bail!("YouTube 收藏地址无效")
        }
    }
    check_session(app, session).await?;
    let executable = app
        .path()
        .app_local_data_dir()
        .map_err(|_| eyre!("无法获取媒体下载器目录"))?
        .join(downloader_name());
    if !executable.is_file() {
        bail!("媒体下载器尚未安装，请先安装 yt-dlp 后读取 YouTube 收藏")
    }
    let mut cookie_file = tempfile::Builder::new()
        .prefix("sonatario-youtube-favorites-")
        .suffix(".txt")
        .tempfile()
        .map_err(|_| eyre!("无法创建 YouTube 临时登录态文件"))?;
    cookie_file
        .write_all(platforms::youtube_jar(session)?.as_bytes())
        .and_then(|_| cookie_file.flush())
        .map_err(|_| eyre!("无法保存 YouTube 临时登录态"))?;
    let proxy = crate::cmd::media_proxy::load(app)?.proxy_url()?;
    let mut command = process_command(&executable);
    command.args([
        "--ignore-config",
        "--no-cache-dir",
        "--no-plugin-dirs",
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
        "--playlist-end",
        "1001",
    ]);
    command.arg("--cookies").arg(cookie_file.path());
    configure_download_proxy(&mut command, proxy.as_deref());
    command.args(["--", url]);
    let mut child = command
        .spawn()
        .map_err(|_| eyre!("无法启动 YouTube 收藏读取，请检查媒体下载器"))?;
    let stdout = child.stdout.take().ok_or_else(|| eyre!("无法读取 YouTube 收藏输出"))?;
    let stderr = child.stderr.take().ok_or_else(|| eyre!("无法读取 YouTube 收藏状态"))?;
    let outcome = tokio::time::timeout(Duration::from_secs(90), async {
        let (output, errors, status) = tokio::try_join!(bounded(stdout, MAX_STDOUT), bounded(stderr, MAX_STDERR), async {
            child.wait().await.map_err(|_| eyre!("无法读取 YouTube 收藏进程状态"))
        })?;
        if !status.success() {
            let error = String::from_utf8_lossy(&errors).to_ascii_lowercase();
            if error.contains("sign in")
                || error.contains("log in")
                || error.contains("cookies")
                || error.contains("private playlist")
            {
                bail!("YouTube 登录态已失效或需要验证，请在浏览器确认登录后重新连接")
            }
            if error.contains("429") || error.contains("too many requests") {
                bail!("YouTube 暂时限制收藏访问，请稍后手动重试")
            }
            bail!("YouTube 收藏读取失败，请检查网络、登录态或更新媒体下载器")
        }
        parse(&output)
    })
    .await;
    match outcome {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => {
            kill_process(&mut child).await;
            Err(error)
        }
        Err(_) => {
            kill_process(&mut child).await;
            bail!("YouTube 收藏读取超时，请检查网络后重试")
        }
    }
}

#[derive(Deserialize)]
struct Playlist {
    entries: Vec<Option<Row>>,
}

#[derive(Deserialize)]
struct Row {
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    url: Option<String>,
    webpage_url: Option<String>,
    playlist_count: Option<usize>,
    uploader: Option<String>,
    channel: Option<String>,
    duration: Option<f64>,
    availability: Option<String>,
    #[serde(rename = "_type")]
    kind: Option<String>,
}

fn parse(bytes: &[u8]) -> Result<Playlist> {
    let playlist: Playlist = serde_json::from_slice(bytes).map_err(|_| eyre!("YouTube 未返回有效收藏清单，可能需要重新登录"))?;
    if playlist.entries.len() > MAX_ITEMS {
        bail!("YouTube 清单超过 1000 条，首版请使用更小的播放列表")
    }
    if playlist.entries.iter().any(Option::is_none) {
        bail!("YouTube 返回了不完整的收藏清单，请重新同步")
    }
    Ok(playlist)
}

fn row_playlist_id(row: &Row) -> Option<String> {
    // Metadata links are inspected only; never pass them back to the downloader.
    for value in [row.url.as_deref(), row.webpage_url.as_deref()].into_iter().flatten() {
        if playlist_id(value) {
            return Some(value.to_owned());
        }
        if let Ok(url) = Url::parse(value) {
            if url.scheme() == "https"
                && matches!(url.host_str(), Some("www.youtube.com" | "youtube.com"))
                && url.path() == "/playlist"
                && url.username().is_empty()
                && url.password().is_none()
                && url.port().is_none()
            {
                if let Some((_, id)) = url.query_pairs().find(|(key, _)| key == "list") {
                    if playlist_id(&id) {
                        return Some(id.into_owned());
                    }
                }
            }
        }
    }
    if playlist_id(&row.id) && row.kind.as_deref() == Some("playlist") {
        return Some(row.id.clone());
    }
    None
}

fn normalize_folders(playlist: Playlist) -> Vec<Folder> {
    let mut seen = HashSet::from(["WL".to_owned()]);
    let mut folders = vec![Folder {
        id: "WL".into(),
        title: "稍后观看".into(),
        url: playlist_url("WL"),
        count: None,
    }];
    for row in playlist.entries.into_iter().flatten() {
        let Some(id) = row_playlist_id(&row) else {
            continue;
        };
        if seen.insert(id.clone()) {
            folders.push(Folder {
                title: platforms::title(&row.title, "YouTube 播放列表"),
                url: playlist_url(&id),
                id,
                count: row.playlist_count,
            });
        }
    }
    folders
}

pub(super) async fn folders(app: &AppHandle, session: &Session) -> Result<Vec<Folder>> {
    Ok(normalize_folders(extract(app, session, FEED).await?))
}

fn normalize_items(playlist: Playlist) -> Result<Vec<Item>> {
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for row in playlist.entries.into_iter().flatten() {
        if row.id.len() != 11 || !row.id.bytes().all(|v| v.is_ascii_alphanumeric() || matches!(v, b'-' | b'_')) {
            bail!("YouTube 收藏视频标识无效，请重新同步")
        }
        if !seen.insert(row.id.clone()) {
            continue;
        }
        let available = !matches!(
            row.availability.as_deref(),
            Some("private" | "needs_auth" | "premium_only" | "subscriber_only")
        ) && !matches!(
            row.title.as_str(),
            "[Private video]" | "[Deleted video]" | "Private video" | "Deleted video"
        ) && !row.title.trim().is_empty();
        items.push(Item {
            url: format!("https://www.youtube.com/watch?v={}", row.id),
            id: row.id,
            title: platforms::title(&row.title, "已失效视频"),
            author: platforms::author(row.uploader.as_deref().or(row.channel.as_deref())),
            duration: platforms::duration(row.duration),
            available,
        });
    }
    Ok(items)
}

pub(super) async fn items(app: &AppHandle, session: &Session, folder: &Folder) -> Result<Vec<Item>> {
    validate_folder(folder)?;
    normalize_items(extract(app, session, &folder.url).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_authenticated_bootstrap_instead_of_accepting_a_logged_out_empty_library() {
        assert!(logged_in(
            br#"<script>ytcfg.set({"LOGGED_IN":true,"SESSION_INDEX":"0"});</script>"#
        ));
        assert!(!logged_in(br#"<script>ytcfg.set({"LOGGED_IN":false});</script>"#));
        assert!(!logged_in(br#"<p>\"LOGGED_IN\":true</p>"#));
        assert!(!logged_in(br#"<script>ytcfg.set({"other":"LOGGED_IN:true"});</script>"#));
    }

    #[test]
    fn discovers_only_canonical_lists_and_always_includes_watch_later() {
        let list = parse(br#"{"entries":[{"id":"PL1234567890abcd","title":"Courses","url":"https://www.youtube.com/playlist?list=PL1234567890abcd"},{"id":"PL1234567890abcd","title":"Duplicate","url":"PL1234567890abcd"},{"id":"12345678901","url":"https://attacker.test/playlist?list=PL0000000000"},{"id":"LL","url":"https://www.youtube.com/playlist?list=LL"}]}"#).unwrap();
        let folders = normalize_folders(list);
        assert_eq!(folders.len(), 2);
        assert_eq!(folders[0].id, "WL");
        assert_eq!(folders[1].url, "https://www.youtube.com/playlist?list=PL1234567890abcd");
        let invalid = Folder {
            id: "WL".into(),
            title: "Later".into(),
            url: "https://www.youtube.com/playlist?list=WL&redirect=http://localhost".into(),
            count: None,
        };
        assert!(validate_folder(&invalid).is_err());
    }

    #[test]
    fn unavailable_videos_remain_visible_and_urls_are_generated_from_ids() {
        let list = parse(br#"{"entries":[{"id":"Vs_MXCT5yQM","title":"Lecture","duration":36.5,"url":"https://attacker.test"},{"id":"m3vBh80pi9g","title":"[Private video]","availability":"private"}]}"#).unwrap();
        let rows = normalize_items(list).unwrap();
        assert_eq!(rows[0].url, "https://www.youtube.com/watch?v=Vs_MXCT5yQM");
        assert!(rows[0].available);
        assert!(!rows[1].available);
        assert!(parse(br#"{"entries":[null]}"#).is_err());
        assert!(parse(br#"{"entries":null}"#).is_err());
    }
}
