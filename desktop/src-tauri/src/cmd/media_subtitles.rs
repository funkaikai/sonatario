//! Only evidenced manual original-language captions can bypass speech recognition.
use super::{
    media_auth::download_cookies,
    media_download::{cancelled, downloader_name, RequestGuard},
    media_input::{parse_media_url, prepare_media_source},
    media_proxy, CommandError,
};
use crate::transcript::Segment;
use eyre::{ContextCompat, Result};
use serde::Serialize;
use serde_json::Value;
use std::{path::Path, sync::atomic::Ordering, time::Duration};
use tauri::{AppHandle, Manager};
use url::Url;

#[path = "media_subtitles_io.rs"]
mod io;
#[path = "media_subtitles_parse.rs"]
mod parse;
#[cfg(test)]
#[path = "media_subtitles_tests.rs"]
mod tests;

const TIMEOUT: Duration = Duration::from_secs(60);
const UNAVAILABLE: &str = "字幕读取失败，已改用语音识别。";
const NO_MANUAL: &str = "未找到可确认的人工原语言字幕，已改用语音识别。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleSource {
    provider: &'static str,
    model: &'static str,
    platform: &'static str,
    language: String,
    kind: &'static str,
    validation: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleResult {
    state: &'static str,
    reason: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    segments: Option<Vec<Segment>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<SubtitleSource>,
}

impl SubtitleResult {
    fn fallback(reason: &'static str) -> Self {
        Self {
            state: "fallback",
            reason,
            segments: None,
            source: None,
        }
    }
    fn accepted(segments: Vec<Segment>, platform: &'static str, language: String) -> Self {
        Self {
            state: "accepted",
            reason: "已采用人工原语言字幕；仅通过结构完整性检查，未与音频逐字核对。",
            segments: Some(segments),
            source: Some(SubtitleSource {
                provider: "subtitle",
                model: "platform-manual",
                platform,
                language,
                kind: "manual",
                validation: "structural-v1",
            }),
        }
    }
}

// Do not let signed caption URLs or auth headers acquire Debug/Serialize implementations.
struct Candidate {
    url: Url,
    format: &'static str,
    language: String,
}

fn normalized_language(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 32 || !raw.bytes().all(|ch| ch.is_ascii_alphanumeric() || ch == b'-') {
        return None;
    }
    let lower = raw.to_ascii_lowercase();
    let language = match lower.as_str() {
        "cmn" | "zh" | "zh-cn" | "zh-hans" => "zh-Hans",
        "zh-tw" | "zh-hk" | "zh-hant" => "zh-Hant",
        "jpn" => "ja",
        "eng" => "en",
        "kor" => "ko",
        "fra" => "fr",
        "deu" => "de",
        "und" | "unknown" | "auto" => return None,
        _ => raw,
    };
    let mut parts = language.split('-');
    let base = parts.next()?;
    (base.len() >= 2
        && base.len() <= 3
        && base.bytes().all(|ch| ch.is_ascii_alphabetic())
        && parts.all(|part| (2..=8).contains(&part.len()) && part.bytes().all(|ch| ch.is_ascii_alphanumeric())))
    .then(|| language.to_owned())
}

fn same_language(left: &str, right: &str) -> bool {
    match (normalized_language(left), normalized_language(right)) {
        (Some(left), Some(right)) => left.split('-').next() == right.split('-').next(),
        _ => false,
    }
}

fn nontranslation(url: &Url) -> bool {
    !url.query_pairs()
        .any(|(key, value)| key == "tlang" || key == "kind" && value == "asr")
}

fn bilibili_video(url: &Url) -> Option<(String, usize)> {
    if !matches!(url.host_str(), Some("www.bilibili.com" | "bilibili.com")) {
        return None;
    }
    let path: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let ["video", bvid] = path.as_slice() else { return None };
    if bvid.len() != 12 || !bvid.starts_with("BV") || !bvid.bytes().all(|ch| ch.is_ascii_alphanumeric()) {
        return None;
    }
    let pages: Vec<_> = url
        .query_pairs()
        .filter(|(key, _)| key == "p")
        .map(|(_, page)| page.into_owned())
        .collect();
    let number = match pages.as_slice() {
        [] => 1,
        [page] if page.bytes().all(|ch| ch.is_ascii_digit()) => page.parse().ok()?,
        _ => return None,
    };
    (number > 0 && number <= 1000).then(|| ((*bvid).to_owned(), number))
}

fn api_data(bytes: &[u8]) -> Result<Value> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| eyre::eyre!(UNAVAILABLE))?;
    if value["code"].as_i64() != Some(0) {
        return Err(eyre::eyre!(UNAVAILABLE));
    }
    value
        .get("data")
        .filter(|data| data.is_object())
        .cloned()
        .context(UNAVAILABLE)
}

fn bilibili_candidates(data: &Value, original: &str) -> Vec<Candidate> {
    data["subtitle"]["subtitles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let language = row["lan"].as_str()?;
            // Normal subtitles and ai-* both appear in yt-dlp's `subtitles`; the raw
            // platform flags, not that channel name, are the evidence used here.
            if row["ai_type"].as_i64() != Some(0)
                || row["ai_status"].as_i64() != Some(0)
                || language.starts_with("ai-")
                || row["translated"].as_bool() == Some(true)
                || !same_language(language, original)
            {
                return None;
            }
            let label = row["lan_doc"].as_str().unwrap_or_default().to_ascii_lowercase();
            if ["自动", "翻译", "ai", "automatic", "translated"]
                .iter()
                .any(|needle| label.contains(needle))
            {
                return None;
            }
            let raw = row["subtitle_url"].as_str()?;
            let url = Url::parse(&if raw.starts_with("//") {
                format!("https:{raw}")
            } else {
                raw.to_owned()
            })
            .ok()?;
            if !io::allowed_url(&url, "bilibili", false) || !nontranslation(&url) {
                return None;
            }
            Some(Candidate {
                url,
                format: "bcc",
                language: normalized_language(language)?,
            })
        })
        .take(3)
        .collect()
}

async fn read_candidate(
    network: &io::Network,
    candidates: Vec<Candidate>,
    duration: f64,
    platform: &'static str,
) -> SubtitleResult {
    let mut reason = NO_MANUAL;
    for candidate in candidates {
        let bytes = match network.get(candidate.url, platform, false, parse::MAX_TEXT).await {
            Ok(bytes) => bytes,
            Err(_) => {
                reason = UNAVAILABLE;
                continue;
            }
        };
        let segments = match parse::parse(&bytes, candidate.format) {
            Ok(segments) => segments,
            Err(failure) => {
                reason = failure;
                continue;
            }
        };
        match parse::validate(&segments, duration) {
            Ok(()) => return SubtitleResult::accepted(segments, platform, candidate.language),
            Err(failure) => reason = failure,
        }
    }
    SubtitleResult::fallback(reason)
}

async fn bilibili(network: &io::Network, url: &Url) -> Result<SubtitleResult> {
    let Some((bvid, page)) = bilibili_video(url) else {
        return Ok(SubtitleResult::fallback(NO_MANUAL));
    };
    let mut endpoint = Url::parse("https://api.bilibili.com/x/web-interface/view")?;
    endpoint.query_pairs_mut().append_pair("bvid", &bvid);
    let view = api_data(&network.get(endpoint, "bilibili", true, 1024 * 1024).await?)?;
    let Some(part) = view["pages"].as_array().and_then(|pages| pages.get(page - 1)) else {
        return Ok(SubtitleResult::fallback(NO_MANUAL));
    };
    let cid = part["cid"].as_u64().context(UNAVAILABLE)?;
    let duration = part["duration"].as_f64().context(UNAVAILABLE)?;
    let mut endpoint = Url::parse("https://api.bilibili.com/x/player/wbi/v2")?;
    endpoint
        .query_pairs_mut()
        .append_pair("bvid", &bvid)
        .append_pair("cid", &cid.to_string());
    let data = api_data(&network.get(endpoint, "bilibili", true, 1024 * 1024).await?)?;
    let original = data["original_language"]
        .as_str()
        .filter(|language| normalized_language(language).is_some())
        .or_else(|| {
            data["asr_language"]
                .as_str()
                .filter(|language| normalized_language(language).is_some())
        })
        .unwrap_or_default();
    if normalized_language(original).is_none() {
        return Ok(SubtitleResult::fallback("无法确认字幕是否为原语言，已改用语音识别。"));
    }
    Ok(read_candidate(network, bilibili_candidates(&data, original), duration, "bilibili").await)
}

fn youtube_url_language(url: &Url) -> Option<String> {
    let languages: Vec<_> = url.query_pairs().filter(|(key, _)| key == "lang").collect();
    match languages.as_slice() {
        [(_, language)] => normalized_language(language),
        _ => None,
    }
}

fn youtube_original_language(info: &Value) -> Option<String> {
    let mut evidence = Vec::new();
    if let Some(language) = info["original_language"].as_str().and_then(normalized_language) {
        evidence.push(language);
    }
    for format in info["formats"].as_array().into_iter().flatten() {
        if format["language_preference"].as_i64() == Some(10) {
            if let Some(language) = format["language"].as_str().and_then(normalized_language) {
                evidence.push(language);
            }
        }
    }
    // yt-dlp sets *-orig only for a source ASR track, and uses that language
    // to annotate audio formats. Inspect its metadata only, never its text.
    for (key, formats) in info["automatic_captions"].as_object().into_iter().flatten() {
        let Some(key_language) = key.strip_suffix("-orig").and_then(normalized_language) else {
            continue;
        };
        for format in formats.as_array().into_iter().flatten() {
            let Some(url) = format["url"].as_str().and_then(|raw| Url::parse(raw).ok()) else {
                continue;
            };
            let Some(language) = youtube_url_language(&url) else {
                continue;
            };
            let flags: Vec<_> = url.query_pairs().filter(|(key, _)| key == "kind").collect();
            if io::allowed_url(&url, "youtube", false)
                && !url.query_pairs().any(|(key, _)| key == "tlang")
                && matches!(flags.as_slice(), [(_, kind)] if kind == "asr")
                && same_language(&key_language, &language)
            {
                evidence.push(language);
            }
        }
    }
    let original = evidence.first()?;
    evidence
        .iter()
        .all(|language| same_language(language, original))
        .then(|| original.clone())
}

fn youtube_candidates(info: &Value) -> Vec<Candidate> {
    let Some(original) = youtube_original_language(info) else {
        return vec![];
    };
    let mut candidates = Vec::new();
    for (language, formats) in info["subtitles"].as_object().into_iter().flatten() {
        for format in formats.as_array().into_iter().flatten() {
            let Some(extension) = format["ext"].as_str() else { continue };
            let extension = match extension {
                "json3" => "json3",
                "vtt" => "vtt",
                "srt" => "srt",
                _ => continue,
            };
            let Some(url) = format["url"].as_str().and_then(|url| Url::parse(url).ok()) else {
                continue;
            };
            let Some(wire_language) = youtube_url_language(&url) else {
                continue;
            };
            // The manual channel must also agree with the timedtext wire flags.
            if !io::allowed_url(&url, "youtube", false)
                || !nontranslation(&url)
                || !same_language(&wire_language, &original)
                || !(same_language(language, &wire_language) || language.starts_with(&format!("{wire_language}-")))
            {
                continue;
            }
            candidates.push(Candidate {
                url,
                format: extension,
                language: wire_language,
            });
        }
    }
    candidates.sort_by_key(|candidate| match candidate.format {
        "json3" => 0,
        "vtt" => 1,
        _ => 2,
    });
    candidates.truncate(3);
    candidates
}

async fn youtube(network: &io::Network, url: &Url, executable: &Path, request: &RequestGuard) -> Result<SubtitleResult> {
    let bytes = io::youtube_metadata(executable, url, network, request).await?;
    let info: Value = serde_json::from_slice(&bytes).map_err(|_| eyre::eyre!(UNAVAILABLE))?;
    if info["_type"].as_str().is_some_and(|kind| kind != "video") || info["is_live"].as_bool() == Some(true) {
        return Ok(SubtitleResult::fallback(NO_MANUAL));
    }
    let duration = info["duration"].as_f64().unwrap_or_default();
    Ok(read_candidate(network, youtube_candidates(&info), duration, "youtube").await)
}

fn cancelled_error() -> CommandError {
    CommandError {
        code: "cancelled".into(),
        message: "字幕读取已取消".into(),
    }
}

#[tauri::command]
pub async fn read_media_subtitles(
    app: AppHandle,
    url: String,
    request_id: String,
) -> std::result::Result<SubtitleResult, CommandError> {
    let request = RequestGuard::begin(request_id).map_err(|_| CommandError {
        code: "invalid_request".into(),
        message: "字幕请求无效".into(),
    })?;
    if request.flag.load(Ordering::SeqCst) {
        return Err(cancelled_error());
    }
    let result = tokio::select! {
        result = read_inner(&app, &url, &request) => result.unwrap_or_else(|_| SubtitleResult::fallback(UNAVAILABLE)),
        _ = cancelled(&request.flag) => return Err(cancelled_error()),
        _ = tokio::time::sleep(TIMEOUT) => SubtitleResult::fallback("字幕读取超时，已改用语音识别。"),
    };
    if request.flag.load(Ordering::SeqCst) {
        return Err(cancelled_error());
    }
    Ok(result)
}

async fn read_inner(app: &AppHandle, input: &str, request: &RequestGuard) -> Result<SubtitleResult> {
    let parsed = parse_media_url(input)?;
    let host = parsed.host_str().unwrap_or_default();
    if !["bilibili.com", "b23.tv", "youtube.com", "youtu.be", "youtube-nocookie.com"]
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
    {
        return Ok(SubtitleResult::fallback("此来源暂不支持人工字幕优先，已改用语音识别。"));
    }
    let proxy = media_proxy::load(app)?.proxy_url()?;
    let source = prepare_media_source(input, proxy.as_deref()).await?;
    if source.url.scheme() != "https" {
        return Ok(SubtitleResult::fallback(NO_MANUAL));
    }
    let directory = tempfile::Builder::new()
        .prefix("sonatario-subtitles-")
        .tempdir_in(crate::ffmpeg::get_vibe_temp_folder())?;
    let cookies = download_cookies(source.url.as_str(), directory.path())?;
    let login_jar = crate::favorites::auth::download_jar(app, source.url.as_str(), directory.path())?;
    let cookie = match cookies.as_ref().map(|jar| jar.path()).or_else(|| login_jar.as_ref().map(|jar| jar.path())) {
        Some(path) => Some(tokio::fs::read(path).await?),
        None => None,
    };
    let network = io::Network { proxy, cookie };
    match source.url.host_str().unwrap_or_default() {
        "www.bilibili.com" | "bilibili.com" => bilibili(&network, &source.url).await,
        "www.youtube.com" | "youtube.com" | "m.youtube.com" | "www.youtube-nocookie.com" => {
            let executable = app.path().app_local_data_dir()?.join(downloader_name());
            youtube(&network, &source.url, &executable, request).await
        }
        _ => Ok(SubtitleResult::fallback(NO_MANUAL)),
    }
}
