//! Task-scoped downloads with bounded output, cancellation and verified audio/video.
use super::{
    files::get_ffmpeg_path, media_auth::download_cookies, media_failure::DownloadFailure, media_input::prepare_media_source,
    media_proxy, ytdlp::resolve_media_downloader,
};
use eyre::{bail, ContextCompat, Result};
use once_cell::sync::Lazy;
use serde::Serialize;
use std::{
    collections::HashMap,
    path::Path,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
#[cfg(test)]
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader},
    process::{Child, Command},
    sync::mpsc,
};

#[path = "media_download_video.rs"]
mod video;
use video::DownloadKind;

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 8192;
const MAX_ERROR_BYTES: usize = 32_768;

fn media_platform(url: &str) -> &'static str {
    url::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .map(|host| {
            let matches = |domain: &str| host == domain || host.strip_suffix(domain).is_some_and(|prefix| prefix.ends_with('.'));
            if matches("bilibili.com") {
                "bilibili"
            } else if ["youtube.com", "youtu.be", "youtube-nocookie.com"].into_iter().any(matches) {
                "youtube"
            } else if ["douyin.com", "iesdouyin.com"].into_iter().any(matches) {
                "douyin"
            } else {
                "other"
            }
        })
        .unwrap_or("other")
}

struct RequestState {
    flag: Arc<AtomicBool>,
    active: bool,
    created: Instant,
}
static REQUESTS: Lazy<Mutex<HashMap<String, RequestState>>> = Lazy::new(|| Mutex::new(HashMap::new()));

pub(super) struct RequestGuard {
    pub(super) id: String,
    pub(super) flag: Arc<AtomicBool>,
}

impl RequestGuard {
    pub(super) fn begin(id: String) -> Result<Self> {
        validate_request_id(&id)?;
        let mut requests = REQUESTS.lock().map_err(|_| eyre::eyre!("下载状态不可用"))?;
        requests.retain(|_, state| state.active || state.created.elapsed() < Duration::from_secs(60));
        if requests.get(&id).is_some_and(|state| state.active) {
            bail!("相同下载任务正在运行");
        }
        if requests.len() >= 128 {
            bail!("下载任务过多，请稍后重试");
        }
        let state = requests.entry(id.clone()).or_insert_with(|| RequestState {
            flag: Arc::new(AtomicBool::new(false)),
            active: false,
            created: Instant::now(),
        });
        state.active = true;
        Ok(Self {
            id,
            flag: state.flag.clone(),
        })
    }
}

impl Drop for RequestGuard {
    fn drop(&mut self) {
        if let Ok(mut requests) = REQUESTS.lock() {
            if requests
                .get(&self.id)
                .is_some_and(|state| Arc::ptr_eq(&self.flag, &state.flag))
            {
                requests.remove(&self.id);
            }
        }
    }
}

fn validate_request_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > 128 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        bail!("下载任务标识无效");
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedMedia {
    pub path: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress<'a> {
    request_id: &'a str,
    stage: &'static str,
    progress: Option<f32>,
}

#[tauri::command]
pub fn cancel_media_download(request_id: String) -> Result<()> {
    validate_request_id(&request_id)?;
    let mut requests = REQUESTS.lock().map_err(|_| eyre::eyre!("下载状态不可用"))?;
    requests.retain(|_, state| state.active || state.created.elapsed() < Duration::from_secs(60));
    if let Some(state) = requests.get(&request_id) {
        state.flag.store(true, Ordering::SeqCst);
    } else if requests.len() < 128 {
        // Cancellation may overtake the async invocation before it registers its task.
        requests.insert(
            request_id,
            RequestState {
                flag: Arc::new(AtomicBool::new(true)),
                active: false,
                created: Instant::now(),
            },
        );
    }
    Ok(())
}

fn ensure_active(flag: &AtomicBool) -> Result<()> {
    if flag.load(Ordering::SeqCst) {
        bail!("下载已取消");
    }
    Ok(())
}

pub(super) async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn emit_progress(app: &AppHandle, request_id: &str, stage: &'static str, progress: Option<f32>) {
    let _ = app.emit(
        "media-download-progress",
        DownloadProgress {
            request_id,
            stage,
            progress,
        },
    );
}

pub(crate) fn process_command(executable: &Path) -> Command {
    let mut command = Command::new(executable);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.as_std_mut().process_group(0);
    }
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
    }
    command
}

pub(crate) async fn kill_process(child: &mut Child) {
    #[cfg(unix)]
    if let Some(id) = child.id() {
        // Each subprocess has its own process group, so this also stops FFmpeg children.
        let _ = Command::new("/bin/kill")
            .args(["-KILL", "--", &format!("-{id}")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

/// Drain invalid UTF-8 and excessively long lines without retaining unbounded process output.
async fn read_output(reader: impl AsyncRead + Unpin, tx: mpsc::Sender<String>) {
    let mut reader = BufReader::new(reader);
    loop {
        let mut line = Vec::new();
        loop {
            let Ok(buffer) = reader.fill_buf().await else {
                return;
            };
            if buffer.is_empty() {
                if !line.is_empty() {
                    let _ = tx.send(String::from_utf8_lossy(&line).into_owned()).await;
                }
                return;
            }
            let end = buffer.iter().position(|byte| *byte == b'\n').map(|index| index + 1);
            let consumed = end.unwrap_or(buffer.len());
            let keep = consumed.min(MAX_LINE_BYTES.saturating_sub(line.len()));
            line.extend_from_slice(&buffer[..keep]);
            reader.consume(consumed);
            if end.is_some() {
                break;
            }
        }
        if tx.send(String::from_utf8_lossy(&line).trim().to_string()).await.is_err() {
            return;
        }
    }
}

fn parse_progress(line: &str) -> Option<f32> {
    let value = line.strip_prefix("VIBE_PROGRESS:")?.trim().trim_end_matches('%').trim();
    value
        .parse::<f32>()
        .ok()
        .filter(|value| value.is_finite() && (0.0..=100.0).contains(value))
}

fn parse_title(line: &str) -> Option<String> {
    let title: String = serde_json::from_str(line.strip_prefix("VIBE_TITLE:")?).ok()?;
    let title = title.chars().filter(|c| !c.is_control()).take(200).collect::<String>();
    (!title.trim().is_empty()).then(|| title.trim().to_string())
}

fn retain_error_tail(errors: &mut String, line: &str) {
    errors.push_str(line);
    errors.push('\n');
    if errors.len() > MAX_ERROR_BYTES {
        let mut start = errors.len() - MAX_ERROR_BYTES;
        while !errors.is_char_boundary(start) {
            start += 1;
        }
        errors.drain(..start);
    }
}

async fn directory_size(directory: &Path) -> u64 {
    let Ok(mut files) = tokio::fs::read_dir(directory).await else {
        return 0;
    };
    let mut total: u64 = 0;
    while let Ok(Some(file)) = files.next_entry().await {
        if let Ok(meta) = file.metadata().await {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

struct AttemptFailure {
    reason: DownloadFailure,
    exit_code: Option<i32>,
    phase: &'static str,
}

pub(crate) fn configure_download_proxy(command: &mut Command, proxy: Option<&str>) {
    // yt-dlp must not inherit proxy/bypass rules from the shell, including mixed-case variants.
    let variables: Vec<_> = std::env::vars_os()
        .map(|(name, _)| name)
        .chain(command.as_std().get_envs().map(|(name, _)| name.to_os_string()))
        .filter(|name| {
            name.to_str()
                .is_some_and(|name| name.to_ascii_lowercase().ends_with("_proxy"))
        })
        .collect();
    for name in variables {
        command.env_remove(name);
    }
    command.args(["--proxy", proxy.unwrap_or("")]);
}

async fn run_download(
    on_progress: &(dyn Fn(&'static str, Option<f32>) + Sync),
    request: &RequestGuard,
    url: &str,
    executable: &Path,
    ffmpeg: &str,
    directory: &Path,
    started: Instant,
    proxy: Option<&str>,
    kind: DownloadKind,
    extra_cookies: Option<&Path>,
) -> Result<String> {
    let cookies = download_cookies(url, directory)?;
    let authenticated = cookies.is_some() || extra_cookies.is_some();
    let platform = media_platform(url);
    let proxy_mode = if proxy.is_some() { "configured" } else { "direct" };
    let mut retries = 0;
    loop {
        ensure_active(&request.flag)?;
        if started.elapsed() >= DOWNLOAD_TIMEOUT {
            bail!("下载超时，请重试或选择本地文件");
        }
        let outcome = run_attempt(
            on_progress,
            request,
            url,
            executable,
            ffmpeg,
            directory,
            started,
            cookies.as_ref().map(|value| value.path()).or(extra_cookies),
            proxy,
            kind,
        )
        .await?;
        let failure = match outcome {
            Ok(title) => {
                tracing::info!(request_id = %request.id, platform, attempt = retries + 1,
                    authenticated, proxy_mode, preserve_video = kind == DownloadKind::Video, "media_download_succeeded");
                return Ok(title);
            }
            Err(failure) => failure,
        };
        tracing::warn!(request_id = %request.id, platform, attempt = retries + 1,
            code = failure.reason.code, http_status = failure.reason.http_status,
            api_code = failure.reason.api_code, exit_code = failure.exit_code, phase = failure.phase,
            authenticated, proxy_mode, "media_download_failed");
        let phase = failure.phase;
        let failure = failure.reason;
        if failure.auth_expired {
            if let Some(cookies) = &cookies {
                cookies.mark_expired();
            }
        }
        let Some(delay) = failure.retry_delay(retries) else {
            if platform == "douyin" && phase == "extracting" && matches!(failure.code, "access_denied" | "auth_required" | "cookies_required") {
                let detail = match failure.http_status {
                    Some(403) => "抖音拒绝了下载器的视频详情请求（HTTP 403）。",
                    Some(401) => "抖音要求验证下载器的视频详情请求（HTTP 401）。",
                    _ => "下载器无法读取抖音视频详情，可能是会话校验或平台兼容问题。",
                };
                let next_step = if authenticated {
                    "本次已携带登录态。请在浏览器确认视频能实际播放，可尝试重新连接抖音账号，或选择本地文件。"
                } else {
                    "本次未携带登录态。可在设置 → 收藏来源 → 抖音连接自己的账号后重试，或选择本地文件。"
                };
                bail!("{detail}{next_step}");
            }
            bail!(failure.user_message(platform == "bilibili", authenticated));
        };
        retries += 1;
        on_progress("downloading", None);
        let remaining = DOWNLOAD_TIMEOUT.saturating_sub(started.elapsed());
        tokio::select! {
            _ = cancelled(&request.flag) => bail!("下载已取消"),
            _ = tokio::time::sleep(remaining) => bail!("下载超时，请重试或选择本地文件"),
            _ = tokio::time::sleep(delay) => {},
        }
    }
}

async fn run_attempt(
    on_progress: &(dyn Fn(&'static str, Option<f32>) + Sync),
    request: &RequestGuard,
    url: &str,
    executable: &Path,
    ffmpeg: &str,
    directory: &Path,
    started: Instant,
    cookies: Option<&Path>,
    proxy: Option<&str>,
    kind: DownloadKind,
) -> Result<std::result::Result<String, AttemptFailure>> {
    let output = directory.join("media.%(ext)s");
    let mut command = process_command(executable);
    // Douyin may report the actual HTTP status in a warning before a generic cookie error.
    if media_platform(url) != "douyin" {
        command.arg("--no-warnings");
    }
    command.args([
        "--ignore-config",
        "--no-cache-dir",
        "--no-playlist",
        "--newline",
        "--progress",
        "--no-simulate",
        "--socket-timeout",
        "20",
        "--retries",
        "0",
        "--fragment-retries",
        "0",
        "--extractor-retries",
        "0",
        "--abort-on-unavailable-fragments",
        "--concurrent-fragments",
        "1",
        "--max-filesize",
        "2G",
        "--match-filter",
        "duration <=? 14400",
        "--progress-template",
        "download:VIBE_PROGRESS:%(progress._percent_str)s",
        "--print",
        "before_dl:VIBE_TITLE:%(title)j",
        "--print",
        "post_process:VIBE_PREPARING %(ext)s",
        "--restrict-filenames",
        "--no-mtime",
        "--ffmpeg-location",
        ffmpeg,
        "-o",
        output.to_str().context("下载目录无效")?,
    ]);
    kind.configure(&mut command);
    if let Some(path) = cookies {
        command.arg("--cookies").arg(path);
    }
    configure_download_proxy(&mut command, proxy);
    command.args(["--", url]);
    let mut child = command
        .spawn()
        .map_err(|_| eyre::eyre!("无法启动媒体下载器，请重新安装下载器"))?;
    let (tx, mut rx) = mpsc::channel(32);
    let stdout = tokio::spawn(read_output(child.stdout.take().context("无法读取下载进度")?, tx.clone()));
    let stderr = tokio::spawn(read_output(child.stderr.take().context("无法读取下载错误")?, tx));
    let mut tick = tokio::time::interval(Duration::from_millis(100));
    let mut errors = String::new();
    let mut title = None;
    let mut phase = "extracting";
    let mut output_open = true;
    let result = loop {
        tokio::select! {
            line = rx.recv(), if output_open => {
                match line {
                    Some(line) => {
                        if let Some(progress) = parse_progress(&line) {
                            if phase != "postprocessing" { phase = "downloading"; }
                            on_progress("downloading", Some(progress));
                        }
                        else if let Some(value) = parse_title(&line) {
                            if phase != "postprocessing" { phase = "downloading"; }
                            title = Some(value);
                        }
                        else if line == "VIBE_PREPARING" || line.starts_with("VIBE_PREPARING ") {
                            phase = "postprocessing";
                            on_progress("preparing", None);
                        }
                        else { retain_error_tail(&mut errors, &line); }
                    },
                    None => output_open = false,
                }
            },
            _ = tick.tick() => {
                if request.flag.load(Ordering::SeqCst) { break Err(eyre::eyre!("下载已取消")); }
                if started.elapsed() > DOWNLOAD_TIMEOUT { break Err(eyre::eyre!("下载超时，请重试或选择本地文件")); }
                if directory_size(directory).await > MAX_FILE_BYTES { break Err(eyre::eyre!("媒体超过 2 GB 上限，请选择较小的文件")); }
                match child.try_wait() {
                    Ok(Some(status)) if !output_open => break Ok(if status.success() { None } else {
                        Some(AttemptFailure {
                            reason: DownloadFailure::classify(&errors),
                            exit_code: status.code(),
                            phase,
                        })
                    }),
                    Ok(_) => {},
                    Err(_) => break Err(eyre::eyre!("无法读取下载进程状态")),
                }
            }
        }
    };
    // Never leave a child or its readers alive after an error/cancel/timeout.
    if result.is_err() {
        kill_process(&mut child).await;
    }
    stdout.abort();
    stderr.abort();
    let failure = result?;
    ensure_active(&request.flag)?;
    Ok(match failure {
        Some(failure) => Err(failure),
        None => Ok(title.unwrap_or_else(|| "链接音视频".to_string())),
    })
}

async fn verify_audio(path: &Path, ffmpeg: &str, flag: &AtomicBool, remaining: Duration) -> Result<()> {
    if remaining.is_zero() {
        bail!("下载超时，请重试或选择本地文件");
    }
    let metadata = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|_| eyre::eyre!("下载完成但未生成音频文件"))?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_FILE_BYTES {
        bail!("下载产物为空、过大或不是音频文件");
    }
    let mut command = process_command(Path::new(ffmpeg));
    command.args([
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        "file,crypto,data",
        "-i",
        path.to_str().context("音频路径无效")?,
        "-map",
        "0:a:0",
        "-t",
        "0.25",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "pipe:1",
    ]);
    let mut child = command.spawn().map_err(|_| eyre::eyre!("无法启动 FFmpeg 验证音轨"))?;
    let mut stdout = child.stdout.take().context("无法读取音轨")?;
    let mut stderr = child.stderr.take().context("无法读取音轨状态")?;
    let read_stdout = tokio::spawn(async move {
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).await.map(|_| bytes.len())
    });
    let read_stderr = tokio::spawn(async move {
        let mut sink = tokio::io::sink();
        tokio::io::copy(&mut stderr, &mut sink).await
    });
    let result = tokio::select! {
        result = child.wait() => result.map_err(|_| eyre::eyre!("音轨检查失败")),
        _ = cancelled(flag) => Err(eyre::eyre!("下载已取消")),
        _ = tokio::time::sleep(remaining.min(Duration::from_secs(30))) => Err(eyre::eyre!("音轨检查超时")),
    };
    if result.as_ref().is_err() {
        kill_process(&mut child).await;
        read_stdout.abort();
        read_stderr.abort();
    }
    let status = result?;
    let bytes = read_stdout
        .await
        .map_err(|_| eyre::eyre!("音轨检查失败"))?
        .map_err(|_| eyre::eyre!("音轨检查失败"))?;
    let _ = read_stderr.await;
    ensure_active(flag)?;
    if !status.success() || bytes == 0 {
        bail!("下载内容没有可解码的音轨，请选择包含声音的视频或音频");
    }
    Ok(())
}

#[tauri::command]
pub async fn download_media(
    app: AppHandle,
    url: String,
    request_id: String,
    preserve_video: Option<bool>,
) -> Result<DownloadedMedia> {
    let kind = if preserve_video.unwrap_or(false) {
        DownloadKind::Video
    } else {
        DownloadKind::Audio
    };
    let started = Instant::now();
    let request = RequestGuard::begin(request_id)?;
    ensure_active(&request.flag)?;
    let proxy = media_proxy::load(&app)?.proxy_url()?;
    emit_progress(&app, &request.id, "downloading", None);
    let source = tokio::select! {
        source = prepare_media_source(&url, proxy.as_deref()) => source?,
        _ = cancelled(&request.flag) => bail!("下载已取消"),
        _ = tokio::time::sleep(Duration::from_secs(90)) => bail!("链接解析超时，请检查网络或重试"),
    };
    ensure_active(&request.flag)?;
    let executable = resolve_media_downloader(&app)?;
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755))
            .await
            .map_err(|_| eyre::eyre!("无法设置下载器权限"))?;
    }
    let ffmpeg = get_ffmpeg_path();
    if ffmpeg.is_empty() {
        bail!("FFmpeg 不可用，请重新安装应用");
    }
    // tempfile owns all partial files and deletes them on every error path.
    let directory = tempfile::Builder::new()
        .prefix("vibe-media-")
        .tempdir_in(crate::ffmpeg::get_vibe_temp_folder())?;
    let login_jar = crate::favorites::auth::download_jar(&app, source.url.as_str(), directory.path())?;
    let progress = |stage, value| emit_progress(&app, &request.id, stage, value);
    let title = run_download(
        &progress,
        &request,
        source.url.as_str(),
        &executable,
        &ffmpeg,
        directory.path(),
        started,
        proxy.as_deref(),
        kind,
        login_jar.as_ref().map(|jar| jar.path()),
    )
    .await?;
    emit_progress(&app, &request.id, "preparing", None);
    let output = video::stage_output(kind, directory.path(), &ffmpeg, &request.flag, started).await?;
    Ok(DownloadedMedia {
        path: output.to_string_lossy().into_owned(),
        title,
        source_url: source.source_url,
    })
}

#[cfg(test)]
#[path = "media_download_tests.rs"]
mod tests;
