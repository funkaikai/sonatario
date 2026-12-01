use crate::ffmpeg::get_vibe_temp_folder;
use eyre::{bail, Context, ContextCompat, Result};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader},
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
#[cfg(not(target_os = "macos"))]
use tauri::Manager;
use tauri::{AppHandle, Emitter, Listener};

use crate::error::LogError;

use super::{
    files::get_ffmpeg_path,
    media_input::{ensure_url_transcription_enabled, parse_media_url},
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::process::Stdio;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(not(target_os = "macos"))]
fn get_binary_name() -> &'static str {
    if cfg!(windows) {
        if cfg!(target_arch = "aarch64") {
            "yt-dlp_arm64.exe"
        } else {
            "yt-dlp.exe"
        }
    } else if cfg!(target_os = "linux") {
        if cfg!(target_arch = "aarch64") {
            "yt-dlp_linux_aarch64"
        } else {
            "yt-dlp_linux"
        }
    } else {
        "yt-dlp_macos"
    }
}

#[cfg(target_os = "macos")]
fn find_media_downloader(_app: &AppHandle) -> Result<Option<PathBuf>> {
    let executable = std::env::current_exe().context("无法定位 Sonatario 应用程序")?;
    #[cfg(debug_assertions)]
    let staged = Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries/yt-dlp_macos"));
    #[cfg(not(debug_assertions))]
    let staged = None;
    find_bundled_media_downloader(&executable, staged).map(Some)
}

#[cfg(target_os = "macos")]
fn find_bundled_media_downloader(executable: &std::path::Path, staged: Option<PathBuf>) -> Result<PathBuf> {
    let bundled = executable.with_file_name("yt-dlp_macos");
    std::iter::once(bundled)
        .chain(staged)
        .find(|path| path.is_file())
        .context("Sonatario 安装包缺少内置媒体下载器，请重新安装完整安装包")
}

#[cfg(not(target_os = "macos"))]
fn find_media_downloader(app: &AppHandle) -> Result<Option<PathBuf>> {
    let executable = app
        .path()
        .app_local_data_dir()
        .context("无法获取下载器目录")?
        .join(get_binary_name());
    Ok(executable.is_file().then_some(executable))
}

pub(crate) fn resolve_media_downloader(app: &AppHandle) -> Result<PathBuf> {
    find_media_downloader(app)?.context("媒体下载器尚未安装，请先安装 yt-dlp 后重试")
}

#[tauri::command]
pub fn media_downloader_ready(app: AppHandle) -> Result<bool> {
    Ok(find_media_downloader(&app)?.is_some())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn get_latest_ytdlp_version() -> Result<String> {
    bail!("macOS 使用安装包内置的媒体下载器，请通过更新 Sonatario 更新下载器")
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn get_latest_ytdlp_version() -> Result<String> {
    let client = reqwest::Client::builder().user_agent("sonatario").build()?;
    let resp = client
        .get("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest")
        .send()
        .await?
        .error_for_status()?;
    let json: Value = resp.json().await?;
    let tag = json["tag_name"]
        .as_str()
        .context("missing tag_name in latest release response")?
        .to_string();
    Ok(tag)
}

#[tauri::command]
pub fn get_temp_path(ext: String) -> String {
    let mut base_path = get_vibe_temp_folder();
    let extension = ext.trim_start_matches('.');
    let extension =
        if !extension.is_empty() && extension.len() <= 10 && extension.chars().all(|character| character.is_ascii_alphanumeric())
        {
            extension.to_ascii_lowercase()
        } else {
            "m4a".to_string()
        };

    base_path.push(format!(
        "{}-{}.{}",
        crate::ffmpeg::get_local_time(),
        crate::ffmpeg::random_string(10),
        extension
    ));
    base_path.to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn download_paths_are_always_staged_in_vibe_temp() {
        let path = PathBuf::from(get_temp_path("m4a".to_string()));

        assert_eq!(path.parent(), Some(get_vibe_temp_folder().as_path()));
        assert_eq!(path.extension().and_then(|ext| ext.to_str()), Some("m4a"));
    }

    #[test]
    fn concurrent_downloads_receive_distinct_safe_paths() {
        let first = get_temp_path("../wav".to_string());
        let second = get_temp_path("../wav".to_string());

        assert_ne!(first, second);
        assert_eq!(PathBuf::from(first).extension().and_then(|ext| ext.to_str()), Some("m4a"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_prefers_the_packaged_downloader_and_fails_without_it_in_release() {
        let directory = tempfile::tempdir().unwrap();
        let executable = directory.path().join("Sonatario");
        let staged = directory.path().join("binaries/yt-dlp_macos");
        std::fs::create_dir(staged.parent().unwrap()).unwrap();
        std::fs::write(&staged, []).unwrap();

        assert!(find_bundled_media_downloader(&executable, None).is_err());
        assert_eq!(
            find_bundled_media_downloader(&executable, Some(staged.clone())).unwrap(),
            staged
        );

        let bundled = directory.path().join("yt-dlp_macos");
        std::fs::write(&bundled, []).unwrap();
        assert_eq!(
            find_bundled_media_downloader(&executable, Some(staged)).unwrap(),
            bundled
        );
    }
}

#[tauri::command]
pub async fn download_audio(app_handle: AppHandle, url: String, out_path: String) -> Result<()> {
    ensure_url_transcription_enabled(&parse_media_url(&url)?)?;
    tracing::debug!("download audio {}", url);
    let path = resolve_media_downloader(&app_handle)?;
    tracing::debug!("path is {}", path.display());
    let ffmpeg_path = get_ffmpeg_path();

    // Set permission
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = std::fs::metadata(path.clone())?;
        let mut perm = meta.permissions();
        // chmod +x
        perm.set_mode(0o755);
        std::fs::set_permissions(path.clone(), perm)?;
    }

    let mut cmd = std::process::Command::new(path);
    #[cfg(target_os = "macos")]
    cmd.args(["--ignore-config", "--no-plugin-dirs"]);
    let cmd = cmd
        .args([
            "--progress-template",
            "{\"progress\": \"%(progress.percent)s\", \"total_bytes\": \"%(progress.total_bytes)s\", \"progress_str\": \"%(progress._percent_str)s\"}\n",
            "--no-playlist",
            "-x",
            "--audio-format",
            "m4a",
            "--ffmpeg-location",
            &ffmpeg_path,
            &url,
            "-o",
            &out_path,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    let cmd = cmd.creation_flags(CREATE_NO_WINDOW);

    let cancel_flag = std::sync::Arc::new(AtomicBool::new(false));
    let cancel_flag_c = cancel_flag.clone();
    app_handle.once("ytdlp-cancel", move |_| {
        cancel_flag_c.store(true, Ordering::Relaxed);
    });

    let mut child = cmd.spawn()?;

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);

        // yt-dlp can print bytes that are not UTF-8 (a title in the platform's code page on
        // Windows), and `lines()` would abort the whole download on the first one.
        for line in reader.split(b'\n') {
            if cancel_flag.load(Ordering::Relaxed) {
                let _ = child.kill();
                break;
            }

            let mut line = String::from_utf8_lossy(&line?).into_owned();
            line = line.replace("\r", "").trim().to_string();

            if line.starts_with("{\"progress") {
                // try parse progress
                let result: Result<Value, _> = serde_json::from_str(&line);
                if let Ok(value) = result {
                    // remove % and parse to number
                    let percentage_str = value["progress_str"].as_str().unwrap_or_default().trim().replace("%", "");
                    if let Ok(percentage_number) = percentage_str.parse::<f32>() {
                        app_handle
                            .emit("ytdlp-progress", percentage_number)
                            .context("failed to emit")
                            .log_error();
                    }
                }
            }
        }
    }

    let ret = child.wait()?;
    if !ret.success() && !cancel_flag.load(Ordering::Relaxed) {
        let mut stderr_output: String = "".to_string();
        if let Some(stderr) = child.stderr.take() {
            stderr_output = BufReader::new(stderr)
                .split(b'\n')
                .map_while(Result::ok)
                .map(|line| String::from_utf8_lossy(&line).into_owned())
                .collect::<Vec<_>>()
                .join("\n");
            eprintln!("Error: {}", stderr_output);
        }
        bail!("Failed to download audio: {}", stderr_output);
    }
    Ok(())
}
