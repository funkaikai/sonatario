//! Download mode and validated staging of the retained video used for illustrated notes.
use super::{cancelled, ensure_active, kill_process, process_command, verify_audio, DOWNLOAD_TIMEOUT, MAX_FILE_BYTES};
use eyre::{bail, ContextCompat, Result};
use std::{
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};
use tokio::{io::AsyncReadExt, process::Command};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum DownloadKind {
    Audio,
    Video,
}

impl DownloadKind {
    pub(super) fn configure(self, command: &mut Command) {
        match self {
            Self::Audio => {
                command.args(["-f", "bestaudio/best", "-x", "--audio-format", "m4a"]);
            }
            Self::Video => {
                command.args([
                    "-f",
                    "bestvideo[height<=720]+bestaudio/bestvideo[width<=720]+bestaudio/best[height<=720]/best[width<=720]",
                    "-S",
                    "vcodec:h264",
                    "--merge-output-format",
                    "mp4/mkv",
                ]);
            }
        }
    }

    async fn output(self, directory: &Path) -> Result<PathBuf> {
        if self == Self::Audio {
            return Ok(directory.join("media.m4a"));
        }
        let mut entries = tokio::fs::read_dir(directory).await?;
        let mut found = None;
        while let Some(entry) = entries.next_entry().await? {
            let path = entry.path();
            if path.file_stem().is_none_or(|name| name != "media") {
                continue;
            }
            let extension = path.extension().and_then(|value| value.to_str()).unwrap_or_default();
            if !["mp4", "mkv", "webm", "mov", "m4v", "flv", "avi", "ts", "m2ts", "mpg", "mpeg"].contains(&extension) {
                continue;
            }
            let metadata = tokio::fs::symlink_metadata(&path).await?;
            if found.is_some() || !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_FILE_BYTES {
                bail!("下载视频产物无效，请重试或选择本地视频");
            }
            found = Some(path);
        }
        found.context("下载完成但未生成视频文件，请重试或选择本地视频")
    }
}

fn duration(stderr: &str) -> Option<f64> {
    let value = stderr.split("Duration: ").nth(1)?.split(',').next()?;
    let mut parts = value.trim().split(':');
    let seconds = parts.next()?.parse::<f64>().ok()? * 3600.0
        + parts.next()?.parse::<f64>().ok()? * 60.0
        + parts.next()?.parse::<f64>().ok()?;
    (parts.next().is_none() && seconds.is_finite() && seconds > 0.0).then_some(seconds)
}

async fn verify_video(path: &Path, ffmpeg: &str, flag: &AtomicBool, remaining: Duration) -> Result<()> {
    ensure_active(flag)?;
    if remaining.is_zero() {
        bail!("下载超时，请重试或选择本地文件");
    }
    let mut command = process_command(Path::new(ffmpeg));
    command
        .args(["-nostdin", "-hide_banner", "-protocol_whitelist", "file,crypto,data", "-i"])
        .arg(path)
        // Uppercase V excludes attached artwork, so an audio cover cannot become a video.
        .args([
            "-map",
            "0:V:0",
            "-an",
            "-sn",
            "-dn",
            "-frames:v",
            "2",
            "-vf",
            "scale=16:16",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "pipe:1",
        ]);
    let mut child = command.spawn().map_err(|_| eyre::eyre!("无法启动 FFmpeg 验证视频"))?;
    let stdout = child.stdout.take().context("无法读取视频画面")?;
    let stderr = child.stderr.take().context("无法读取视频信息")?;
    let result = tokio::select! {
        result = async {
            let mut frames = Vec::new();
            let mut info = Vec::new();
            let mut stdout = stdout.take(1537);
            let mut stderr = stderr.take(131_073);
            let (status, _, _) = tokio::try_join!(child.wait(), stdout.read_to_end(&mut frames),
                stderr.read_to_end(&mut info))?;
            if !status.success() || frames.len() != 1536 || info.len() > 131_072 {
                bail!("下载内容没有可解码的视频画面，请选择包含画面的视频");
            }
            let seconds = duration(&String::from_utf8_lossy(&info)).context("无法确定视频时长，请选择本地视频")?;
            if seconds > 14_400.0 { bail!("视频超过 4 小时上限，请选择较短的视频"); }
            Ok(())
        } => result,
        _ = cancelled(flag) => Err(eyre::eyre!("下载已取消")),
        _ = tokio::time::sleep(remaining.min(Duration::from_secs(30))) => Err(eyre::eyre!("视频检查超时，请选择本地视频")),
    };
    if result.is_err() {
        kill_process(&mut child).await;
    }
    ensure_active(flag)?;
    result
}

pub(super) async fn stage_output(
    kind: DownloadKind,
    directory: &Path,
    ffmpeg: &str,
    flag: &AtomicBool,
    started: Instant,
) -> Result<PathBuf> {
    let path = kind.output(directory).await?;
    verify_audio(&path, ffmpeg, flag, DOWNLOAD_TIMEOUT.saturating_sub(started.elapsed())).await?;
    if kind == DownloadKind::Video {
        verify_video(&path, ffmpeg, flag, DOWNLOAD_TIMEOUT.saturating_sub(started.elapsed())).await?;
    }
    ensure_active(flag)?;
    // Transfer just the verified media; tempfile still owns metadata and partial downloads.
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .context("下载文件格式无效")?;
    let output = PathBuf::from(super::super::ytdlp::get_temp_path(extension.into()));
    tokio::fs::rename(&path, &output)
        .await
        .map_err(|_| eyre::eyre!("无法暂存已下载媒体"))?;
    if let Err(error) = ensure_active(flag) {
        let _ = tokio::fs::remove_file(&output).await;
        return Err(error);
    }
    Ok(output)
}

#[cfg(test)]
#[path = "media_download_video_tests.rs"]
mod tests;
