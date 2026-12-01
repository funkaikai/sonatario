//! API authentication for the Sonatario-owned Codex installation only.
use super::types::AgentError;
use once_cell::sync::Lazy;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;
use toml_edit::{value, DocumentMut, Item, Table};
use url::Url;

const DEFAULT_BASE_URL: &str = "https://api.openai.com/v1";
const MAX_CONFIG_BYTES: u64 = 256 * 1024;
const MAX_AUTH_BYTES: u64 = 64 * 1024;
static SETTINGS: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexApiSettings {
    available: bool,
    executable: String,
    base_url: String,
    has_api_key: bool,
}

fn error(code: &str, message: &str) -> AgentError {
    AgentError::new(code, message)
}

fn io_error() -> AgentError {
    error(
        "codex_settings_unavailable",
        "无法读写 Sonatario 专用 Codex 配置，请检查本机安装与文件权限。",
    )
}

fn config_error() -> AgentError {
    error("invalid_codex_config", "Sonatario 专用 Codex 配置无效，请检查专用配置文件。")
}

fn root(app: &AppHandle) -> Result<PathBuf, AgentError> {
    Ok(app.path().app_config_dir().map_err(|_| io_error())?.join("agents/codex"))
}

/// No caller-supplied paths: all reads and writes stay below the app-owned installation.
fn check_directory_path(path: &Path) -> Result<(), AgentError> {
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(io_error()),
        }
    }
    Ok(())
}

pub(super) fn private_directory(path: &Path) -> Result<(), AgentError> {
    check_directory_path(path)?;
    fs::create_dir_all(path).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|_| io_error())?;
    }
    Ok(())
}

pub(super) fn read_optional(path: &Path, limit: u64) -> Result<Option<String>, AgentError> {
    check_directory_path(path.parent().ok_or_else(io_error)?)?;
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(io_error()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > limit {
        return Err(io_error());
    }
    let file = File::open(path).map_err(|_| io_error())?;
    let opened = file.metadata().map_err(|_| io_error())?;
    if !opened.is_file() {
        return Err(io_error());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.dev() != opened.dev() || metadata.ino() != opened.ino() {
            return Err(io_error());
        }
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|_| io_error())?;
    if bytes.len() as u64 > limit {
        return Err(io_error());
    }
    String::from_utf8(bytes).map(Some).map_err(|_| config_error())
}

fn installed(root: &Path) -> Result<bool, AgentError> {
    check_directory_path(&root.join("bin"))?;
    match fs::symlink_metadata(root.join("bin/codex")) {
        Ok(metadata) => Ok(metadata.is_file() && !metadata.file_type().is_symlink()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(io_error()),
    }
}

fn normalize_base_url(input: &str) -> Result<String, AgentError> {
    let input = input.trim();
    let invalid = || {
        error(
            "invalid_base_url",
            "Base URL 需为 HTTPS 地址；本机回环地址可使用 HTTP，且不能包含账号、查询参数或片段。",
        )
    };
    if input.is_empty() || input.len() > 2048 || input.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(invalid());
    }
    let parsed = Url::parse(input).map_err(|_| invalid())?;
    let local = match parsed.host() {
        Some(url::Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    };
    if parsed.host().is_none()
        || !(parsed.scheme() == "https" || (parsed.scheme() == "http" && local))
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 8192 && !key.chars().any(|c| c.is_whitespace() || c.is_control())
}

fn auth_has_key(auth: Option<&str>) -> Result<bool, AgentError> {
    let Some(auth) = auth else { return Ok(false) };
    let parsed: Value = serde_json::from_str(auth).map_err(|_| config_error())?;
    Ok(parsed["auth_mode"] == "apikey" && parsed["OPENAI_API_KEY"].as_str().is_some_and(valid_key))
}

fn config_document(root: &Path) -> Result<DocumentMut, AgentError> {
    read_optional(&root.join("home/config.toml"), MAX_CONFIG_BYTES)?
        .unwrap_or_default()
        .parse()
        .map_err(|_| config_error())
}

fn settings_at(root: &Path) -> Result<CodexApiSettings, AgentError> {
    check_directory_path(root)?;
    let available = installed(root)?;
    let config = config_document(root)?;
    let base_url = config
        .get("model_providers")
        .and_then(|item| item.get("vibe_api"))
        .and_then(|item| item.get("base_url"))
        .and_then(Item::as_str)
        .map(normalize_base_url)
        .transpose()?
        .unwrap_or_else(|| DEFAULT_BASE_URL.to_string());
    let auth = read_optional(&root.join("home/auth.json"), MAX_AUTH_BYTES)?;
    Ok(CodexApiSettings {
        available,
        executable: root.join("bin/codex").to_string_lossy().into_owned(),
        base_url,
        has_api_key: auth_has_key(auth.as_deref())?,
    })
}

fn configured(mut config: DocumentMut, base_url: &str) -> Result<DocumentMut, AgentError> {
    config["forced_login_method"] = value("api");
    config["cli_auth_credentials_store"] = value("file");
    config["model_provider"] = value("vibe_api");
    if config.get("model_providers").is_none() {
        config["model_providers"] = Item::Table(Table::new());
    }
    let providers = config["model_providers"].as_table_like_mut().ok_or_else(config_error)?;
    let mut provider = Table::new();
    provider["name"] = value("Sonatario API");
    provider["base_url"] = value(base_url);
    provider["wire_api"] = value("responses");
    provider["requires_openai_auth"] = value(true);
    providers.insert("vibe_api", Item::Table(provider));
    Ok(config)
}

pub(super) fn staged_file(directory: &Path, contents: &[u8]) -> Result<NamedTempFile, AgentError> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".vibe-api-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o600));
    }
    let mut file = builder.tempfile_in(directory).map_err(|_| io_error())?;
    file.write_all(contents).map_err(|_| io_error())?;
    file.as_file().sync_all().map_err(|_| io_error())?;
    Ok(file)
}

fn save_at(root: &Path, base_url: &str, api_key: Option<&str>) -> Result<CodexApiSettings, AgentError> {
    let base_url = normalize_base_url(base_url)?;
    let api_key = api_key.filter(|key| !key.is_empty());
    if api_key.is_some_and(|key| !valid_key(key)) {
        return Err(error("invalid_api_key", "API Key 不能为空、包含空白或超过 8192 字节。"));
    }
    if !installed(root)? {
        return Err(error("private_codex_missing", "尚未安装 Sonatario 专用 Codex，请先完成安装。"));
    }
    // Validate both existing files before changing either. No raw parser error contains secrets.
    let config = configured(config_document(root)?, &base_url)?;
    let auth_path = root.join("home/auth.json");
    let previous_auth = read_optional(&auth_path, MAX_AUTH_BYTES)?;
    if api_key.is_none() && !auth_has_key(previous_auth.as_deref())? {
        return Err(error("api_key_required", "请填写 API Key；Sonatario 专用 Codex 不使用账号登录。"));
    }
    private_directory(root)?;
    let home = root.join("home");
    private_directory(&home)?;
    let config = config.to_string();
    if config.len() as u64 > MAX_CONFIG_BYTES {
        return Err(config_error());
    }
    let auth = match api_key {
        Some(key) => json!({"auth_mode":"apikey", "OPENAI_API_KEY":key}).to_string(),
        None => previous_auth.ok_or_else(config_error)?,
    };
    let config_file = staged_file(&home, config.as_bytes())?;
    // Re-stage retained credentials too, so file permissions are repaired to 0600.
    let auth_file = staged_file(&home, auth.as_bytes())?;
    auth_file.persist(&auth_path).map_err(|_| io_error())?;
    config_file.persist(home.join("config.toml")).map_err(|_| io_error())?;
    settings_at(root)
}

#[tauri::command]
pub fn private_codex_api_settings(app: AppHandle) -> Result<CodexApiSettings, AgentError> {
    let _guard = SETTINGS.lock().map_err(|_| io_error())?;
    settings_at(&root(&app)?)
}

#[tauri::command]
pub fn save_private_codex_api_settings(
    app: AppHandle,
    base_url: String,
    api_key: Option<String>,
) -> Result<CodexApiSettings, AgentError> {
    let _guard = SETTINGS.lock().map_err(|_| io_error())?;
    save_at(&root(&app)?, &base_url, api_key.as_deref())
}

#[cfg(test)]
#[path = "codex_auth_tests.rs"]
mod tests;
