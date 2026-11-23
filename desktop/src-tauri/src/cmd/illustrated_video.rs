//! Bounded FFmpeg sampling and stable-picture selection; source frames stay on this computer.
use super::{active, storage, IllustratedFrame, Manifest, MAX_DURATION, MAX_FRAMES, MAX_IMAGE};
use crate::cmd::media_download::{
    cancelled, configure_download_proxy, downloader_name, kill_process, process_command, RequestGuard,
};
use crate::cmd::media_failure::DownloadFailure;
use eyre::{bail, ContextCompat, Result};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};

const MAX_VIDEO_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const PIXELS: usize = 96 * 54 * 3;
type Report<'a> = &'a (dyn Fn(&'static str, Option<f32>, usize) + Sync);

// A typed, fixed-message error can cross IPC without forwarding downloader output.
#[derive(Debug)]
pub(super) struct DownloadError {
    pub reason: DownloadFailure,
    pub bilibili: bool,
    pub authenticated: bool,
}

impl std::fmt::Display for DownloadError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(if self.reason.code == "cookies_required" {
            "平台要求有效登录态，请在设置中更新该平台的登录态后手动重试"
        } else {
            self.reason.user_message(self.bilibili, self.authenticated)
        })
    }
}

impl std::error::Error for DownloadError {}

pub(super) fn download_command(executable: &Path, ffmpeg: &str, work: &Path) -> Command {
    let mut command = process_command(executable);
    command
        .args([
            "--ignore-config",
            "--no-cache-dir",
            "--no-playlist",
            "--no-warnings",
            "--no-progress",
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
            "--restrict-filenames",
            "--no-mtime",
            "-f",
            "bestvideo[height<=720]/bestvideo[width<=720]/best[height<=720]/best[width<=720]",
            // Prefer the broadly supported H.264 stream; retain other codecs when unavailable.
            "-S",
            "vcodec:h264",
            "--ffmpeg-location",
            ffmpeg,
            "-o",
        ])
        .arg(work.join("video.%(ext)s"));
    command
}

async fn capture(
    mut command: Command,
    request: &RequestGuard,
    timeout: Duration,
    limit: usize,
    watch: Option<&Path>,
) -> Result<(bool, Vec<u8>)> {
    active(request)?;
    let mut child = command.spawn().map_err(|_| eyre::eyre!("视频读取失败，请检查文件或重试"))?;
    let stdout = child.stdout.take().context("无法读取视频状态")?;
    let stderr = child.stderr.take().context("无法读取视频状态")?;
    async fn bounded(reader: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        reader.take((limit + 1) as u64).read_to_end(&mut bytes).await?;
        if bytes.len() > limit {
            bail!("视频状态过大");
        }
        Ok(bytes)
    }
    let result = tokio::select! {
        result = async {
            let (_, bytes, status) = tokio::try_join!(bounded(stdout, limit), bounded(stderr, limit), async { Ok::<_, eyre::Error>(child.wait().await?) })?;
            Ok((status.success(), bytes))
        } => result,
        _ = cancelled(&request.flag) => Err(eyre::eyre!("图文笔记已取消")),
        _ = async { loop { if let Some(folder) = watch { if folder_size(folder).unwrap_or(u64::MAX) > MAX_VIDEO_BYTES { break; } } tokio::time::sleep(Duration::from_millis(250)).await; } } => Err(eyre::eyre!("视频超过 2 GB 上限")),
        _ = tokio::time::sleep(timeout) => Err(eyre::eyre!("图文笔记处理超时，请选择较短的视频")),
    };
    if result.is_err() {
        kill_process(&mut child).await;
    }
    active(request)?;
    result
}

fn input(path: &Path) -> Result<PathBuf> {
    let metadata = std::fs::metadata(path).map_err(|_| eyre::eyre!("视频读取失败，请检查文件或重试"))?;
    if !path.is_absolute() || !metadata.is_file() || metadata.len() == 0 {
        bail!("视频读取失败，请检查文件或重试");
    }
    if metadata.len() > MAX_VIDEO_BYTES {
        bail!("视频超过 2 GB 上限");
    }
    let path = std::fs::canonicalize(path)?;
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if ![
        "mp4", "mov", "mkv", "webm", "m4v", "avi", "flv", "mpg", "mpeg", "ts", "m2ts", "m4a", "mp3", "wav", "ogg", "flac", "aac",
        "opus", "aiff", "wma",
    ]
    .contains(&ext.as_str())
    {
        bail!("视频读取失败，请检查文件或重试");
    }
    Ok(path)
}

pub(super) fn parse_duration(stderr: &str) -> Option<f64> {
    let value = stderr.split("Duration: ").nth(1)?.split(',').next()?;
    let fields: Vec<_> = value.trim().split(':').collect();
    if fields.len() != 3 {
        return None;
    }
    let duration =
        fields[0].parse::<f64>().ok()? * 3600.0 + fields[1].parse::<f64>().ok()? * 60.0 + fields[2].parse::<f64>().ok()?;
    (duration.is_finite() && duration > 0.0).then_some(duration)
}

async fn probe(path: &Path, ffmpeg: &str, request: &RequestGuard) -> Result<Option<f64>> {
    let mut command = process_command(Path::new(ffmpeg));
    command
        .args(["-nostdin", "-hide_banner", "-protocol_whitelist", "file,crypto,data", "-i"])
        .arg(path)
        .args(["-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", "1", "-f", "null", "-"]);
    let (success, bytes) = capture(command, request, Duration::from_secs(30), 128 * 1024, None).await?;
    let stderr = String::from_utf8_lossy(&bytes);
    if !success || !stderr.contains("Video:") || stderr.contains("(attached pic)") {
        return Ok(None);
    }
    let duration = parse_duration(&stderr).context("视频读取失败，请检查文件或重试")?;
    if duration > MAX_DURATION as f64 / 100.0 {
        bail!("视频超过 4 小时上限");
    }
    Ok(Some(duration))
}

pub(super) async fn source(
    app: &AppHandle,
    media_path: &str,
    source_url: Option<&str>,
    work: &Path,
    ffmpeg: &str,
    request: &RequestGuard,
    report: Report<'_>,
) -> Result<PathBuf> {
    report("scanning", None, 0);
    if let Ok(local) = input(Path::new(media_path)) {
        if probe(&local, ffmpeg, request).await?.is_some() {
            return Ok(local);
        }
    }
    active(request)?;
    let url = source_url.context("纯音频没有可提取的视频画面")?;
    report("downloading", None, 0);
    let proxy = super::super::media_proxy::load(app)?.proxy_url()?;
    let source = tokio::select! {
        result = super::super::media_input::prepare_media_source(url, proxy.as_deref()) => result?,
        _ = cancelled(&request.flag) => bail!("图文笔记已取消"),
        _ = tokio::time::sleep(Duration::from_secs(60)) => bail!("图文笔记处理超时，请选择较短的视频"),
    };
    let executable = app.path().app_local_data_dir()?.join(downloader_name());
    let cookies = super::super::media_auth::download_cookies(source.url.as_str(), work)?;
    let mut command = download_command(&executable, ffmpeg, work);
    if let Some(cookies) = &cookies {
        command.arg("--cookies").arg(cookies.path());
    }
    configure_download_proxy(&mut command, proxy.as_deref());
    command.args(["--", source.url.as_str()]);
    // Watch the actual directory size as platform metadata can omit it.
    let (success, stderr) = capture(command, request, Duration::from_secs(20 * 60), 128 * 1024, Some(work)).await?;
    if !success {
        let reason = DownloadFailure::classify(&String::from_utf8_lossy(&stderr));
        let authenticated = cookies.is_some();
        let bilibili = source
            .url
            .host_str()
            .is_some_and(|host| host == "bilibili.com" || host.ends_with(".bilibili.com"));
        tracing::warn!(request_id = %request.id, code = reason.code, http_status = reason.http_status,
            api_code = reason.api_code, authenticated, proxy_configured = proxy.is_some(), "illustrated_video_download_failed");
        if reason.auth_expired {
            if let Some(cookies) = &cookies {
                cookies.mark_expired();
            }
        }
        return Err(DownloadError {
            reason,
            authenticated,
            bilibili,
        }
        .into());
    }
    tracing::info!(request_id = %request.id, authenticated = cookies.is_some(), "illustrated_video_download_succeeded");
    let files: Vec<_> = std::fs::read_dir(work)?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.file_stem().is_some_and(|name| name == "video"))
        .collect();
    let [path] = files.as_slice() else {
        bail!("视频下载失败，请检查网络与平台登录态后重试");
    };
    input(path)
}

fn folder_size(folder: &Path) -> Result<u64> {
    let mut size = 0;
    for entry in std::fs::read_dir(folder)? {
        let metadata = entry?.metadata()?;
        size += metadata.len();
    }
    Ok(size)
}

// Global SSIM on low-resolution RGB. Color remains part of the comparison,
// so equally bright slide colors are still detected. Stable frames prevent transient animations
// from becoming slides; a cooldown also bounds snapshots of continuously moving footage.
pub(super) fn similarity(left: &[u8], right: &[u8]) -> f64 {
    let n = left.len() as f64;
    let mean_left = left.iter().map(|x| *x as f64).sum::<f64>() / n;
    let mean_right = right.iter().map(|x| *x as f64).sum::<f64>() / n;
    let mut variance_left = 0.0;
    let mut variance_right = 0.0;
    let mut covariance = 0.0;
    for (left, right) in left.iter().zip(right) {
        let a = *left as f64 - mean_left;
        let b = *right as f64 - mean_right;
        variance_left += a * a;
        variance_right += b * b;
        covariance += a * b;
    }
    ((2.0 * mean_left * mean_right + 6.5025) * (2.0 * covariance / n + 58.5225))
        / ((mean_left.powi(2) + mean_right.powi(2) + 6.5025) * ((variance_left + variance_right) / n + 58.5225))
}

pub(super) struct Selector {
    anchor: Vec<u8>,
    previous: Vec<u8>,
    pub times: Vec<f64>,
    minimum_gap: f64,
    pub limited: bool,
}

impl Selector {
    pub fn new(duration: f64) -> Self {
        Self {
            anchor: vec![],
            previous: vec![],
            times: vec![],
            minimum_gap: (duration / (MAX_FRAMES - 1) as f64).max(4.0),
            limited: false,
        }
    }
    pub fn sample(&mut self, time: f64, frame: &[u8]) {
        if self.times.is_empty() {
            self.times.push(0.0);
            self.anchor = frame.to_vec();
            self.previous = frame.to_vec();
            return;
        }
        let last = *self.times.last().unwrap();
        let changed = similarity(&self.anchor, frame) < 0.94;
        let stable = similarity(&self.previous, frame) >= 0.985;
        if changed && time - last >= self.minimum_gap && (stable || time - last >= self.minimum_gap.max(30.0)) {
            if self.times.len() < MAX_FRAMES {
                self.times.push((time - if stable { 1.0 } else { 0.0 }).max(last + 0.01));
                self.anchor = frame.to_vec();
            } else {
                self.limited = true;
            }
        }
        self.previous = frame.to_vec();
    }
}

async fn scan(path: &Path, ffmpeg: &str, duration: f64, request: &RequestGuard, report: Report<'_>) -> Result<Selector> {
    let mut command = process_command(Path::new(ffmpeg));
    command
        .args(["-nostdin", "-v", "error", "-protocol_whitelist", "file,crypto,data", "-i"])
        .arg(path)
        .args([
            "-map",
            "0:v:0",
            "-an",
            "-sn",
            "-dn",
            "-t",
            "14400",
            "-vf",
            "fps=1,scale=96:54:force_original_aspect_ratio=decrease,pad=96:54:(ow-iw)/2:(oh-ih)/2,format=rgb24",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "pipe:1",
        ]);
    let mut child = command.spawn().map_err(|_| eyre::eyre!("视频读取失败，请检查文件或重试"))?;
    let mut stdout = child.stdout.take().context("无法读取视频")?;
    let mut stderr = child.stderr.take().context("无法读取视频")?;
    let draining = tokio::spawn(async move { tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await });
    let sampling = async {
        let mut selector = Selector::new(duration);
        let mut frame = vec![0; PIXELS];
        let mut count = 0;
        loop {
            match stdout.read_exact(&mut frame).await {
                Ok(_) => {
                    if count > 14_400 {
                        bail!("视频超过 4 小时上限");
                    }
                    selector.sample(count as f64, &frame);
                    count += 1;
                    if count % 10 == 0 || count == 1 {
                        report(
                            "scanning",
                            Some(((count as f64 / duration) * 100.0).min(100.0) as f32),
                            selector.times.len(),
                        );
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => break,
                Err(_) => bail!("视频读取失败，请检查文件或重试"),
            }
        }
        if !child.wait().await?.success() || count == 0 {
            bail!("视频中没有可读取的画面");
        }
        Ok(selector)
    };
    let result = tokio::select! {
        result = sampling => result,
        _ = cancelled(&request.flag) => Err(eyre::eyre!("图文笔记已取消")),
        _ = tokio::time::sleep(Duration::from_secs(15 * 60)) => Err(eyre::eyre!("图文笔记处理超时，请选择较短的视频")),
    };
    if result.is_err() {
        kill_process(&mut child).await;
    }
    draining.abort();
    active(request)?;
    result
}

pub(super) async fn extract(
    path: &Path,
    output: &Path,
    ffmpeg: &str,
    request: &RequestGuard,
    report: Report<'_>,
) -> Result<Manifest> {
    report("scanning", None, 0);
    let duration = probe(path, ffmpeg, request).await?.context("纯音频没有可提取的视频画面")?;
    let selected = scan(path, ffmpeg, duration, request, report).await?;
    let total = selected.times.len();
    let started = std::time::Instant::now();
    let mut frames = Vec::new();
    for (index, time) in selected.times.into_iter().enumerate() {
        active(request)?;
        if started.elapsed() > Duration::from_secs(10 * 60) {
            bail!("图文笔记处理超时，请选择较短的视频");
        }
        let image = format!("frame-{:04}.jpg", index + 1);
        report("extracting", Some((index as f32 / total as f32) * 100.0), index);
        let mut command = process_command(Path::new(ffmpeg));
        command
            .args([
                "-nostdin",
                "-v",
                "error",
                "-protocol_whitelist",
                "file,crypto,data",
                "-ss",
                &format!("{time:.3}"),
                "-i",
            ])
            .arg(path)
            .args([
                "-map",
                "0:v:0",
                "-an",
                "-sn",
                "-dn",
                "-frames:v",
                "1",
                "-vf",
                "scale=1280:720:force_original_aspect_ratio=decrease",
                "-q:v",
                "3",
                "-fs",
                &MAX_IMAGE.to_string(),
                "-update",
                "1",
                "-y",
            ])
            .arg(output.join(&image));
        let (success, _) = capture(command, request, Duration::from_secs(30), 32 * 1024, None).await?;
        if !success {
            bail!("视频读取失败，请检查文件或重试");
        }
        storage::jpeg(&output.join(&image))?;
        frames.push(IllustratedFrame {
            time: (time * 100.0).round() as i64,
            image,
        });
    }
    let manifest = Manifest {
        version: 1,
        duration: (duration * 100.0).round() as i64,
        frames,
        limited: selected.limited,
    };
    storage::validate(&manifest)?;
    Ok(manifest)
}
