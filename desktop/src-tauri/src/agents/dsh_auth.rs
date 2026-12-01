//! App-owned DeepSeek credentials. Only status is exposed to the frontend.
use super::{
    codex_auth::{private_directory, read_optional, staged_file},
    detect,
    types::{AgentError, AgentId},
};
use serde::Serialize;
use std::{io::ErrorKind, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

const MAX_KEY_BYTES: u64 = 8192;
static SETTINGS: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DshApiSettings {
    available: bool,
    has_api_key: bool,
}

fn io_error() -> AgentError {
    AgentError::new("dsh_settings_unavailable", "无法读写 Sonatario 的 DSH 配置，请检查本机文件权限。")
}

fn key_path(app: &AppHandle) -> Result<PathBuf, AgentError> {
    Ok(app.path().app_config_dir().map_err(|_| io_error())?.join("agents/dsh/api-key"))
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_KEY_BYTES as usize && key.bytes().all(|byte| byte.is_ascii_graphic())
}

pub(super) fn api_key(app: &AppHandle) -> Result<Option<String>, AgentError> {
    let key = read_optional(&key_path(app)?, MAX_KEY_BYTES).map_err(|_| io_error())?;
    if key.as_deref().is_some_and(|key| !valid_key(key)) {
        return Err(AgentError::new("invalid_api_key", "已保存的 DeepSeek API Key 无效，请重新填写。"));
    }
    Ok(key)
}

fn settings(app: &AppHandle) -> Result<DshApiSettings, AgentError> {
    Ok(DshApiSettings {
        available: detect::resolve(AgentId::Dsh, "").is_ok(),
        has_api_key: api_key(app)?.is_some(),
    })
}

#[tauri::command]
pub fn get_dsh_api_settings(app: AppHandle) -> Result<DshApiSettings, AgentError> {
    settings(&app)
}

#[tauri::command]
pub fn save_dsh_api_settings(app: AppHandle, api_key: String) -> Result<DshApiSettings, AgentError> {
    let _guard = SETTINGS.lock().map_err(|_| io_error())?;
    let key = api_key.trim();
    if !valid_key(key) {
        return Err(AgentError::new("invalid_api_key", "请填写有效的 DeepSeek API Key。"));
    }
    detect::resolve(AgentId::Dsh, "")?;
    let path = key_path(&app)?;
    let directory = path.parent().ok_or_else(io_error)?;
    private_directory(directory).map_err(|_| io_error())?;
    staged_file(directory, key.as_bytes())
        .map_err(|_| io_error())?
        .persist(path)
        .map_err(|_| io_error())?;
    settings(&app)
}

#[tauri::command]
pub fn clear_dsh_api_settings(app: AppHandle) -> Result<DshApiSettings, AgentError> {
    let _guard = SETTINGS.lock().map_err(|_| io_error())?;
    let path = key_path(&app)?;
    // Validate the app-owned path before removing the credential.
    read_optional(&path, MAX_KEY_BYTES).map_err(|_| io_error())?;
    match std::fs::remove_file(path) {
        Ok(()) => (),
        Err(error) if error.kind() == ErrorKind::NotFound => (),
        Err(_) => return Err(io_error()),
    }
    settings(&app)
}
