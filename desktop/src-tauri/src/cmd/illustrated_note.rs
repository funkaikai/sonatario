//! Local video pictures and their timeline; no model calls or image uploads.
use super::{media_download::RequestGuard, CommandError};
use eyre::Result;
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::atomic::Ordering};
use tauri::{AppHandle, Emitter};

#[path = "illustrated_storage.rs"]
mod storage;
#[cfg(test)]
#[path = "illustrated_tests.rs"]
mod tests;
#[path = "illustrated_video.rs"]
mod video;

pub(super) const MAX_FRAMES: usize = 240;
pub(super) const MAX_DURATION: i64 = 1_440_000;
pub(super) const MAX_IMAGE: u64 = 2 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IllustratedFrame {
    pub time: i64,
    pub image: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Manifest {
    pub version: u8,
    pub duration: i64,
    pub frames: Vec<IllustratedFrame>,
    pub limited: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IllustratedNote {
    version: u8,
    directory: String,
    duration: i64,
    frames: Vec<IllustratedFrame>,
    limited: bool,
}

impl Manifest {
    fn note(self, directory: &Path) -> IllustratedNote {
        IllustratedNote {
            version: self.version,
            directory: directory.to_string_lossy().into_owned(),
            duration: self.duration,
            frames: self.frames,
            limited: self.limited,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    request_id: &'a str,
    stage: &'static str,
    progress: Option<f32>,
    frames: usize,
}

fn error(code: &str, message: &str) -> CommandError {
    CommandError {
        code: code.into(),
        message: message.into(),
    }
}

pub(super) fn active(request: &RequestGuard) -> Result<()> {
    if request.flag.load(Ordering::SeqCst) {
        eyre::bail!("图文笔记已取消");
    }
    Ok(())
}

#[tauri::command]
pub async fn create_illustrated_note(
    app: AppHandle,
    media_path: String,
    source_url: Option<String>,
    request_id: String,
) -> std::result::Result<IllustratedNote, CommandError> {
    let request = RequestGuard::begin(request_id).map_err(|_| error("invalid_request", "图文笔记请求无效"))?;
    let progress = |stage, value, frames| {
        let _ = app.emit(
            "illustrated-note-progress",
            Progress {
                request_id: &request.id,
                stage,
                progress: value,
                frames,
            },
        );
    };
    let result = async {
        active(&request)?;
        let cache = storage::cache_root(&app)?;
        let work = tempfile::Builder::new().prefix("work-").tempdir_in(&cache)?;
        let ffmpeg = super::files::get_ffmpeg_path();
        if ffmpeg.is_empty() {
            eyre::bail!("FFmpeg 不可用，请重新安装应用");
        }
        let path = video::source(
            &app,
            &media_path,
            source_url.as_deref(),
            work.path(),
            &ffmpeg,
            &request,
            &progress,
        )
        .await?;
        let output = tempfile::Builder::new().prefix("work-").tempdir_in(&cache)?;
        let manifest = video::extract(&path, output.path(), &ffmpeg, &request, &progress).await?;
        active(&request)?;
        progress("saving", Some(0.0), manifest.frames.len());
        storage::write_manifest(output.path(), &manifest)?;
        let directory = cache.join(uuid::Uuid::new_v4().to_string());
        std::fs::rename(output.path(), &directory)?;
        active(&request).inspect_err(|_| {
            let _ = std::fs::remove_dir_all(&directory);
        })?;
        progress("saving", Some(100.0), manifest.frames.len());
        Ok::<_, eyre::Error>(manifest.note(&directory))
    }
    .await;
    result.map_err(|cause| {
        if request.flag.load(Ordering::SeqCst) {
            return error("cancelled", "图文笔记已取消");
        }
        if let Some(failure) = cause.downcast_ref::<video::DownloadError>() {
            return error(failure.reason.code, &failure.to_string());
        }
        // Only known product messages cross IPC; subprocess output and input paths never do.
        let message = cause.to_string();
        let public = [
            "纯音频没有可提取的视频画面",
            "视频超过 4 小时上限",
            "视频超过 2 GB 上限",
            "视频中没有可读取的画面",
            "视频读取失败，请检查文件或重试",
            "视频下载失败，请检查网络与平台登录态后重试",
            "图文笔记处理超时，请选择较短的视频",
            "FFmpeg 不可用，请重新安装应用",
            super::media_auth::BILIBILI_AUTH_EXPIRED_MESSAGE,
        ];
        error(
            "illustration_failed",
            public
                .into_iter()
                .find(|value| *value == message)
                .unwrap_or("图文笔记生成失败，原始文稿已保留，请重试。"),
        )
    })
}

#[tauri::command]
pub async fn save_illustrated_note(
    app: AppHandle,
    directory: String,
    record_path: String,
    request_id: Option<String>,
) -> std::result::Result<IllustratedNote, CommandError> {
    let request = request_id
        .map(RequestGuard::begin)
        .transpose()
        .map_err(|_| error("invalid_request", "图文笔记请求无效"))?;
    let flag = request.as_ref().map(|request| request.flag.clone());
    let result =
        tokio::task::spawn_blocking(move || storage::save(&app, Path::new(&directory), Path::new(&record_path), flag.as_deref()))
            .await;
    if request.as_ref().is_some_and(|request| request.flag.load(Ordering::SeqCst)) {
        return Err(error("cancelled", "图文笔记已取消"));
    }
    result
        .map_err(|_| error("illustration_save_failed", "图文笔记保存失败，已有笔记和原始文稿已保留。"))?
        .map_err(|_| error("illustration_save_failed", "图文笔记保存失败，已有笔记和原始文稿已保留。"))
}

#[tauri::command]
pub async fn load_illustrated_note(
    app: AppHandle,
    record_path: String,
) -> std::result::Result<Option<IllustratedNote>, CommandError> {
    storage::load(&app, Path::new(&record_path))
        .map_err(|_| error("illustration_load_failed", "无法读取已保存的图文笔记，可重新生成。"))
}

#[tauri::command]
pub async fn read_illustrated_image(
    app: AppHandle,
    directory: String,
    image: String,
) -> std::result::Result<String, CommandError> {
    use base64::Engine;
    let bytes = storage::read_image(&app, Path::new(&directory), &image)
        .map_err(|_| error("illustration_image_failed", "截图无法读取，请重新生成图文笔记。"))?;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}
