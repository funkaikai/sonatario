pub mod model;
mod transcription;

pub use transcription::transcribe;

use crate::cmd::download::{download_model, DownloadIntegrity, DownloadModelResult};
use eyre::{bail, Context, Result};
use once_cell::sync::Lazy;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{Emitter, Listener, Manager};
use tauri_plugin_store::StoreExt;
use tokio::sync::Mutex;

static DOWNLOAD_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
static SELECTION_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
const QWEN_PATH_KEY: &str = "model.qwenPath";
const MODEL_PATH_KEY: &str = "model.path";
const TRANSCRIPTION_SERVICE_KEY: &str = "transcription.service";

#[derive(Serialize)]
pub struct ModelStatus {
    path: String,
    installed: bool,
    reason: Option<String>,
}

#[derive(Serialize)]
pub struct InstalledModel {
    name: String,
    path: String,
    valid: bool,
    reason: Option<String>,
}

#[derive(Serialize)]
pub struct QwenModelSelection {
    path: String,
    metadata: crate::server::ModelMetadata,
}

pub fn resolve_binary(app: &tauri::AppHandle) -> Result<PathBuf> {
    if !cfg!(target_os = "macos") {
        bail!("本地 Qwen 引擎目前仅支持 macOS");
    }
    let mut candidates = Vec::new();
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("qwen-asr"));
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            candidates.push(parent.join("qwen-asr"));
        }
    }
    #[cfg(debug_assertions)]
    {
        let triple = format!("{}-apple-darwin", std::env::consts::ARCH);
        candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("binaries/qwen-asr-{triple}")));
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| eyre::eyre!("未找到本地 Qwen 引擎，请先运行 uv run scripts/prepare_qwen.py 再构建应用"))
}

fn status(path: PathBuf, missing_reason: Option<&str>) -> Result<ModelStatus> {
    if !path.try_exists().context("无法检查 Qwen 模型目录")? {
        return Ok(ModelStatus {
            path: path.to_string_lossy().into_owned(),
            installed: false,
            reason: missing_reason.map(str::to_owned),
        });
    }
    let error = model::metadata(&path).err();
    Ok(ModelStatus {
        path: path.to_string_lossy().into_owned(),
        installed: error.is_none(),
        reason: error.map(|error| error.to_string()),
    })
}

fn registered_path(app: &tauri::AppHandle) -> Result<Option<PathBuf>> {
    let store = app.store(crate::config::STORE_FILENAME)?;
    let Some(value) = store.get(QWEN_PATH_KEY) else {
        return Ok(None);
    };
    let text = value
        .as_str()
        .ok_or_else(|| eyre::eyre!("已保存的 Qwen 模型路径无效，请重新选择目录"))?;
    let path = PathBuf::from(text);
    if !path.is_absolute() || text.len() >= 500 || text.as_bytes().contains(&0) {
        bail!("已保存的 Qwen 模型路径无效，请重新选择目录");
    }
    Ok(Some(path))
}

#[tauri::command]
pub fn qwen_model_status(app_handle: tauri::AppHandle, model_path: Option<String>) -> Result<ModelStatus> {
    if let Some(path) = model_path {
        let path = PathBuf::from(path);
        if !path.is_absolute() {
            bail!("请选择 Qwen 模型的完整目录路径");
        }
        return status(path, Some("所选 Qwen 模型目录不存在，请重新选择"));
    }
    match registered_path(&app_handle)? {
        Some(path) => status(path, Some("已保存的 Qwen 模型目录不存在，请重新选择")),
        None => status(model::model_path(&app_handle)?, None),
    }
}

#[tauri::command]
pub fn list_qwen_models(app_handle: tauri::AppHandle, folder: Option<String>) -> Result<Vec<InstalledModel>> {
    let path = match folder {
        Some(folder) => PathBuf::from(folder).join(model::manifest()?.directory),
        None => model::model_path(&app_handle)?,
    };
    installed_models(path, registered_path(&app_handle)?)
}

fn installed_models(default: PathBuf, registered: Option<PathBuf>) -> Result<Vec<InstalledModel>> {
    let mut paths = Vec::new();
    if default.try_exists().context("无法检查默认 Qwen 模型目录")? {
        paths.push((default, None));
    }
    if let Some(path) = registered {
        let normalized = path.canonicalize().unwrap_or_else(|_| path.clone());
        if !paths
            .iter()
            .any(|(existing, _)| existing.canonicalize().unwrap_or_else(|_| existing.clone()) == normalized)
        {
            paths.push((path, Some("已保存的 Qwen 模型目录不存在，请重新选择")));
        }
    }
    paths
        .into_iter()
        .map(|(path, reason)| {
            let status = status(path, reason)?;
            Ok(InstalledModel {
                name: "Qwen3-ASR-1.7B".into(),
                path: status.path,
                valid: status.installed,
                reason: status.reason,
            })
        })
        .collect()
}

fn persist_selection(
    path: &str,
    read: impl Fn(&str) -> Option<serde_json::Value>,
    write: impl Fn(&str, Option<serde_json::Value>),
    mut save: impl FnMut() -> Result<()>,
) -> Result<()> {
    let updates = [
        (QWEN_PATH_KEY, path),
        (MODEL_PATH_KEY, path),
        (TRANSCRIPTION_SERVICE_KEY, "local"),
    ];
    let previous: Vec<_> = updates.iter().map(|(key, _)| (*key, read(key))).collect();
    for (key, value) in updates {
        write(key, Some(serde_json::Value::String(value.to_owned())));
    }
    if let Err(error) = save() {
        for (key, value) in previous {
            write(key, value);
        }
        // The store cache must reflect the previous selection even when the disk remains unwritable.
        // Attempt to restore disk too, as a failed save may have written only part of the new file.
        let _ = save();
        return Err(error).context("无法保存 Qwen 模型配置，已恢复原有选择，请重试");
    }
    Ok(())
}

#[tauri::command]
pub async fn qwen_save_local_model(app_handle: tauri::AppHandle, model_path: String) -> Result<QwenModelSelection> {
    let _selection = SELECTION_LOCK.try_lock().context("正在保存 Qwen 模型配置，请稍后重试")?;
    let _download = DOWNLOAD_LOCK
        .try_lock()
        .context("Qwen 模型正在下载，请完成后再选择本地目录")?;
    // Hashing 4.7 GB stays off the UI thread. No files are copied or executable weights loaded.
    let (path, metadata) = tokio::task::spawn_blocking(move || model::local_selection(Path::new(&model_path))).await??;
    let path = path.to_string_lossy().into_owned();
    let store = app_handle.store(crate::config::STORE_FILENAME)?;
    persist_selection(
        &path,
        |key| store.get(key),
        |key, value| match value {
            Some(value) => store.set(key, value),
            None => {
                store.delete(key);
            }
        },
        || store.save().map_err(Into::into),
    )?;
    Ok(QwenModelSelection { path, metadata })
}

pub(super) struct AbortListener {
    app: tauri::AppHandle,
    listener: tauri::EventId,
}

impl AbortListener {
    pub(super) fn new(app: &tauri::AppHandle, event: &'static str, aborted: Arc<AtomicBool>) -> Self {
        let listener = app.listen(event, move |_| aborted.store(true, Ordering::Release));
        Self {
            app: app.clone(),
            listener,
        }
    }
}

impl Drop for AbortListener {
    fn drop(&mut self) {
        self.app.unlisten(self.listener);
    }
}

#[tauri::command]
pub async fn download_qwen_model(app_handle: tauri::AppHandle) -> Result<DownloadModelResult> {
    let _lock = DOWNLOAD_LOCK.try_lock().context("Qwen 模型已在下载中")?;
    let manifest = model::manifest()?;
    let directory = model::model_path(&app_handle)?;
    std::fs::create_dir_all(&directory)?;
    model::validate_directory_path(&directory)?;
    let aborted = Arc::new(AtomicBool::new(false));
    let _listener = AbortListener::new(&app_handle, "abort_download", aborted.clone());

    for file in manifest.files {
        if aborted.load(Ordering::Acquire) {
            return Ok(DownloadModelResult::Cancelled);
        }
        let path = directory.join(&file.name);
        reject_symlink(&path)?;
        reject_symlink(&directory.join(format!("{}.part", file.name)))?;
        let checked_path = path.clone();
        let checked_file = model::ModelFile {
            name: file.name.clone(),
            size: file.size,
            sha256: file.sha256.clone(),
        };
        let already_valid =
            tokio::task::spawn_blocking(move || model::check_file(&checked_path, &checked_file, true).is_ok()).await?;
        if aborted.load(Ordering::Acquire) {
            return Ok(DownloadModelResult::Cancelled);
        }
        if already_valid {
            continue;
        }
        let url = format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            manifest.id, manifest.revision, file.name
        );
        let download = download_model(
            app_handle.clone(),
            url,
            path.to_string_lossy().into_owned(),
            Some(DownloadIntegrity {
                size: Some(file.size),
                sha256: Some(file.sha256),
            }),
        );
        tokio::pin!(download);
        let mut cancellation_check = tokio::time::interval(std::time::Duration::from_millis(50));
        // Re-deliver an abort that arrived in the gap before download_model registered its own
        // listener. Poll to completion so the shared downloader can remove its listener and .part.
        let result = loop {
            tokio::select! {
                result = &mut download => break result?,
                _ = cancellation_check.tick() => {
                    if aborted.load(Ordering::Acquire) {
                        app_handle.emit("abort_download", ()).ok();
                    }
                }
            }
        };
        if matches!(result, DownloadModelResult::Cancelled) {
            return Ok(result);
        }
    }
    if aborted.load(Ordering::Acquire) {
        return Ok(DownloadModelResult::Cancelled);
    }
    // Download_model already hashed each file; check the directory as a whole before exposing it.
    model::metadata(&directory)?;
    Ok(DownloadModelResult::Completed {
        path: directory.to_string_lossy().into_owned(),
    })
}

fn reject_symlink(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => bail!("模型下载路径不能是符号链接"),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;

    #[test]
    fn saves_both_paths_and_local_service_without_changing_other_settings() {
        let values = RefCell::new(HashMap::from([("unrelated".to_owned(), json!("keep"))]));
        let saved = Cell::new(false);
        persist_selection(
            "/external/chinese-model",
            |key| values.borrow().get(key).cloned(),
            |key, value| {
                if let Some(value) = value {
                    values.borrow_mut().insert(key.to_owned(), value);
                }
            },
            || {
                let values = values.borrow();
                assert_eq!(values.get(QWEN_PATH_KEY), Some(&json!("/external/chinese-model")));
                assert_eq!(values.get(MODEL_PATH_KEY), Some(&json!("/external/chinese-model")));
                assert_eq!(values.get(TRANSCRIPTION_SERVICE_KEY), Some(&json!("local")));
                saved.set(true);
                Ok(())
            },
        )
        .unwrap();
        assert!(saved.get());
        assert_eq!(values.borrow().get("unrelated"), Some(&json!("keep")));
    }

    #[test]
    fn failed_save_restores_existing_and_absent_keys() {
        for previous in [
            HashMap::new(),
            HashMap::from([
                (QWEN_PATH_KEY.to_owned(), json!("/previous/qwen")),
                (MODEL_PATH_KEY.to_owned(), json!("/previous/whisper.bin")),
                (TRANSCRIPTION_SERVICE_KEY.to_owned(), json!("aliyun")),
            ]),
        ] {
            let values = RefCell::new(previous.clone());
            let saves = Cell::new(0);
            let result = persist_selection(
                "/new/qwen",
                |key| values.borrow().get(key).cloned(),
                |key, value| match value {
                    Some(value) => {
                        values.borrow_mut().insert(key.to_owned(), value);
                    }
                    None => {
                        values.borrow_mut().remove(key);
                    }
                },
                || {
                    saves.set(saves.get() + 1);
                    if saves.get() == 1 {
                        bail!("disk full");
                    }
                    assert_eq!(*values.borrow(), previous);
                    Ok(())
                },
            );
            assert!(result.is_err());
            assert_eq!(*values.borrow(), previous);
            assert_eq!(saves.get(), 2);
        }
    }

    #[test]
    fn keeps_missing_registered_directories_visible_as_invalid() {
        let root = tempfile::tempdir().unwrap();
        let default = root.path().join("default/Qwen3-ASR-1.7B");
        assert!(installed_models(default.clone(), None).unwrap().is_empty());
        let missing = root.path().join("external-model");
        let installed = installed_models(default, Some(missing.clone())).unwrap();
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].path, missing.to_string_lossy());
        assert!(!installed[0].valid);
        assert!(installed[0].reason.as_ref().unwrap().contains("不存在"));
    }

    #[test]
    fn lists_default_and_external_directories_once_each() {
        let root = tempfile::tempdir().unwrap();
        let default = root.path().join("Qwen3-ASR-1.7B");
        let external = root.path().join("another-name");
        std::fs::create_dir(&default).unwrap();
        std::fs::create_dir(&external).unwrap();
        assert_eq!(installed_models(default.clone(), Some(default.join("."))).unwrap().len(), 1);
        let installed = installed_models(default, Some(external)).unwrap();
        assert_eq!(installed.len(), 2);
        assert!(installed.iter().all(|model| !model.valid && model.reason.is_some()));
    }
}
