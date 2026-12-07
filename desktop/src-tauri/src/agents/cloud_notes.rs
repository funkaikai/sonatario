//! App-owned credentials and the isolated DSH cloud notes runner.
mod progress;
mod stop;

use super::{
    codex_auth::{private_directory, read_optional, staged_file},
    detect, runner,
    types::{AgentError, AgentId},
    AgentState,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

const CONFIG_LIMIT: u64 = 65536;
const STATE_LIMIT: u64 = 64 * 1024 * 1024;
const RUN_LIMIT: u64 = 8 * 1024 * 1024;
const ACTIVE_TASK: &str = "cloud-notes-task";
static SETTINGS: Mutex<()> = Mutex::new(());
static JOURNAL: Mutex<()> = Mutex::new(());
const SCOPES: &str = "offline_access contact:user.base:readonly wiki:wiki wiki:node:create wiki:space:read docx:document docs:document.media:upload";

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    #[serde(default)]
    cli_configured: bool,
    connection_id: Option<String>,
    account_id: Option<String>,
    tenant_id: Option<String>,
    space_id: Option<String>,
    space_name: Option<String>,
    paused: bool,
}

fn error(code: &str, message: &str) -> AgentError {
    AgentError::new(code, message)
}
fn io_error() -> AgentError {
    error("cloud_notes_io", "无法读写云笔记本机数据。")
}
fn invalid() -> AgentError {
    error("cloud_notes_invalid", "云笔记配置或任务参数无效。")
}
fn safe_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
fn clean(s: &str, limit: usize) -> bool {
    s.len() <= limit && !s.chars().any(char::is_control)
}
fn root(app: &AppHandle) -> Result<PathBuf, AgentError> {
    Ok(app.path().app_config_dir().map_err(|_| io_error())?.join("cloud-notes"))
}

fn load(root: &Path) -> Result<Preferences, AgentError> {
    read_optional(&root.join("connection.json"), CONFIG_LIMIT)
        .map_err(|_| io_error())?
        .map(|value| serde_json::from_str(&value).map_err(|_| io_error()))
        .transpose()
        .map(Option::unwrap_or_default)
}

fn store(root: &Path, state: &Preferences) -> Result<(), AgentError> {
    private_directory(root).map_err(|_| io_error())?;
    let value = serde_json::to_vec(state).map_err(|_| io_error())?;
    if value.len() as u64 > CONFIG_LIMIT {
        return Err(invalid());
    }
    staged_file(root, &value)
        .map_err(|_| io_error())?
        .persist(root.join("connection.json"))
        .map_err(|_| io_error())?;
    Ok(())
}

fn view(state: &Preferences) -> Value {
    let mut result = json!({
        "kind": "larkCli",
        "cliAvailable": bundled_cli().is_ok(),
    });
    for (key, value) in [
        ("configured", json!(state.cli_configured)),
        ("enabled", json!(state.space_id.is_some())),
        ("paused", json!(state.paused)),
        ("connectionId", json!(state.connection_id)),
        ("accountId", json!(state.account_id)),
        ("tenantId", json!(state.tenant_id)),
        ("spaceId", json!(state.space_id)),
        ("spaceName", json!(state.space_name)),
    ] {
        if !value.is_null() {
            result[key] = value;
        }
    }
    result
}

#[tauri::command]
pub fn cloud_notes_get_settings(app: AppHandle) -> Result<Value, AgentError> {
    Ok(view(&load(&root(&app)?)?))
}

#[tauri::command]
pub fn cloud_notes_set_paused(app: AppHandle, paused: bool) -> Result<Value, AgentError> {
    let _guard = SETTINGS.lock().map_err(|_| io_error())?;
    let root = root(&app)?;
    let mut saved = load(&root)?;
    saved.paused = paused;
    store(&root, &saved)?;
    Ok(view(&saved))
}

#[tauri::command]
pub fn cloud_notes_set_space(
    app: AppHandle,
    connection_id: String,
    account_id: String,
    space_id: String,
    name: String,
) -> Result<Value, AgentError> {
    let _guard = SETTINGS.lock().map_err(|_| io_error())?;
    let root = root(&app)?;
    let mut saved = load(&root)?;
    if saved.connection_id.as_deref() != Some(&connection_id)
        || saved.account_id.as_deref() != Some(&account_id)
        || !safe_id(&space_id)
        || !clean(&name, 256)
        || name.trim().is_empty()
        || saved.space_id.as_ref().is_some_and(|id| id != &space_id)
    {
        return Err(invalid());
    }
    saved.space_id = Some(space_id);
    saved.space_name = Some(name);
    store(&root, &saved)?;
    Ok(view(&saved))
}

fn runtime() -> Result<PathBuf, AgentError> {
    detect::resolve(AgentId::Dsh, "")?
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(io_error)
}

fn bundled_cli() -> Result<PathBuf, AgentError> {
    let path = runtime()?.join("lark-cli");
    let metadata =
        std::fs::symlink_metadata(&path).map_err(|_| error("cloud_notes_cli_missing", "此安装包缺少内置飞书 CLI。"))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(error("cloud_notes_cli_missing", "此安装包缺少内置飞书 CLI。"));
    }
    Ok(path)
}

fn cli_env(home: &Path) -> [(&str, String); 5] {
    let path = home.to_string_lossy().into_owned();
    [
        ("HOME", path.clone()),
        ("LARKSUITE_CLI_CONFIG_DIR", path),
        ("LARKSUITE_CLI_NO_UPDATE_NOTIFIER", "1".into()),
        ("LARKSUITE_CLI_NO_SKILLS_NOTIFIER", "1".into()),
        ("NO_COLOR", "1".into()),
    ]
}

fn authorization_home(root: &Path, id: &str) -> Result<PathBuf, AgentError> {
    if !safe_id(id) {
        return Err(invalid());
    }
    let home = root.join("authorization").join(id);
    private_directory(&home).map_err(|_| io_error())?;
    Ok(home)
}

fn linked_illustration_directory(link: &Value, request: &Value) -> bool {
    let Some(directory) = request["illustrationDirectory"].as_str() else {
        return request["illustrations"].is_null() || request["illustrations"].as_array().is_some_and(Vec::is_empty);
    };
    let Some(record) = link["path"].as_str() else { return false };
    let record = Path::new(record);
    let Some(name) = record.file_name().and_then(|value| value.to_str()) else {
        return false;
    };
    let folder = if name == "transcript.vibe.json" {
        "illustrated-notes".to_owned()
    } else {
        format!("{name}.illustrated-notes")
    };
    record
        .parent()
        .is_some_and(|parent| Path::new(directory).parent() == Some(parent.join(folder).as_path()))
}

fn check_task_scope(root: &Path, saved: &Preferences, request: &Value, op: &str) -> Result<(), AgentError> {
    if op == "check" {
        return Ok(());
    }
    let raw = read_optional(&root.join("sync.json"), STATE_LIMIT)
        .map_err(|_| io_error())?
        .ok_or_else(invalid)?;
    let journal: Value = serde_json::from_str(&raw).map_err(|_| io_error())?;
    if journal["connectionId"].as_str() != saved.connection_id.as_deref() {
        return Err(invalid());
    }
    if matches!(op, "init" | "recoverSpace") {
        let task = &journal["initializing"];
        if saved.space_id.is_none()
            && task["accountId"].as_str() == saved.account_id.as_deref()
            && task["tenantId"].as_str() == saved.tenant_id.as_deref()
            && task["id"] == request["operationId"]
            && task["name"] == request["name"]
            && task["attempted"] == true
        {
            return Ok(());
        }
        return Err(invalid());
    }
    let links = journal["links"].as_object().ok_or_else(invalid)?;
    if op == "deleteDoc" {
        return stop::authorize_delete(&journal, request);
    }
    let valid = links.values().any(|link| {
        if !link["stop"].is_null() && !(op == "recoverDoc" && link["stop"]["state"] == "requested") {
            return false;
        }
        if op == "recoverDoc" && saved.paused && link["stop"]["state"] != "requested" {
            return false;
        }
        if matches!(op, "create" | "recoverDoc") {
            return link["document"].is_null() && link["attempted"] == true && link["operationId"] == request["operationId"];
        }
        let document = &link["document"];
        if !["spaceId", "nodeToken", "docToken"]
            .iter()
            .all(|key| !request[*key].is_null() && document[*key] == request[*key])
        {
            return false;
        }
        if op == "read" {
            return true;
        }
        let pending = &link["pending"];
        pending["kind"] == op
            && pending["id"] == request["operationId"]
            && pending["title"] == request["title"]
            && pending["illustrationDirectory"] == request["illustrationDirectory"]
            && pending["illustrations"] == request["illustrations"]
            && linked_illustration_directory(link, request)
    });
    if valid {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn authorization_url(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let json_value = serde_json::from_str::<Value>(trimmed).ok();
    let candidate = if let Some(value) = json_value.as_ref() {
        value["verification_uri_complete"]
            .as_str()
            .or_else(|| value["verification_url"].as_str())?
    } else {
        trimmed
    };
    if candidate.len() > 4096 || !candidate.starts_with("https://") || candidate.chars().any(char::is_whitespace) {
        return None;
    }
    let url = url::Url::parse(candidate).ok()?;
    let host = url.host_str()?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !["feishu.cn", "larksuite.com", "feishu.com"]
            .iter()
            .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
    {
        return None;
    }
    Some(candidate.to_owned())
}

async fn run_cli_setup(app: &AppHandle, state: &AgentState, home: &Path, args: &[&str]) -> Result<(), AgentError> {
    let mut command = runner::command(&bundled_cli()?);
    command
        .env_clear()
        .envs(cli_env(home))
        .env("PATH", "/usr/bin:/bin")
        .current_dir(home)
        .args(args);
    let id = "cloud-notes-auth";
    let cancel = state.begin(id)?;
    let sent = std::sync::atomic::AtomicBool::new(false);
    let forward = |line: &str| {
        if sent.load(std::sync::atomic::Ordering::Relaxed) {
            return;
        }
        if let Some(url) = authorization_url(line) {
            let qr_data_url = qrcode::QrCode::new(url.as_bytes()).ok().map(|code| {
                let svg = code.render::<qrcode::render::svg::Color>().min_dimensions(180, 180).build();
                format!(
                    "data:image/svg+xml;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(svg)
                )
            });
            let _ = app.emit_to(
                "main",
                "cloud-notes:authorization",
                json!({ "url": url, "qrDataUrl": qr_data_url }),
            );
            sent.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    };
    let result = runner::run_with_stderr(
        command,
        String::new(),
        Duration::from_secs(360),
        &cancel,
        |pid| state.process(id, pid),
        |line| {
            forward(line);
            Ok(())
        },
        &forward,
    )
    .await;
    state.finish(id);
    if !result?.0.success() {
        return Err(error("cloud_notes_auth", "飞书配置或授权未完成，请在浏览器重试。"));
    }
    Ok(())
}

#[tauri::command]
pub async fn cloud_notes_initialize_cli(app: AppHandle, state: State<'_, AgentState>) -> Result<Value, AgentError> {
    let root = root(&app)?;
    let connection_id = {
        let _guard = SETTINGS.lock().map_err(|_| io_error())?;
        let mut saved = load(&root)?;
        if saved.cli_configured {
            return Ok(view(&saved));
        }
        let id = saved
            .connection_id
            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string())
            .clone();
        store(&root, &saved)?;
        id
    };
    let home = authorization_home(&root, &connection_id)?;
    if !cli_config_exists(&home)? {
        run_cli_setup(
            &app,
            &state,
            &home,
            &["config", "init", "--new", "--brand", "feishu", "--lang", "zh"],
        )
        .await?;
    }
    if !cli_config_exists(&home)? {
        return Err(io_error());
    }
    let _guard = SETTINGS.lock().map_err(|_| io_error())?;
    let mut saved = load(&root)?;
    if saved.connection_id.as_deref() != Some(&connection_id) {
        return Err(invalid());
    }
    saved.cli_configured = true;
    store(&root, &saved)?;
    Ok(view(&saved))
}

fn cli_config_exists(home: &Path) -> Result<bool, AgentError> {
    let value = read_optional(&home.join("config.json"), CONFIG_LIMIT).map_err(|_| io_error())?;
    Ok(value.is_some_and(|raw| serde_json::from_str::<Value>(&raw).is_ok_and(|v| v.is_object())))
}

// 复用图文笔记的受限读取：清单成员、托管目录、符号链接与 JPEG 大小均先验证。
async fn stage_illustrations(app: &AppHandle, request: &mut Value, directory: &Path) -> Result<(), AgentError> {
    let Some(images) = request.get("illustrations") else {
        if request.get("illustrationDirectory").is_some() {
            return Err(invalid());
        }
        return Ok(());
    };
    let images = images.as_array().ok_or_else(invalid)?.clone();
    if images.len() > 240 || !matches!(request["op"].as_str(), Some("seed" | "write")) {
        return Err(invalid());
    }
    if images.is_empty() {
        request.as_object_mut().ok_or_else(invalid)?.remove("illustrationDirectory");
        return Ok(());
    }
    let source = request["illustrationDirectory"].as_str().ok_or_else(invalid)?.to_owned();
    if !Path::new(&source).is_absolute() {
        return Err(invalid());
    }
    let line_count = request["body"]
        .as_str()
        .ok_or_else(invalid)?
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .count();
    let mut staged = Vec::new();
    let mut previous = None;
    let mut total_bytes = 0usize;
    for (index, image) in images.iter().enumerate() {
        let after = image["afterLine"].as_u64().ok_or_else(invalid)?;
        if after >= line_count as u64 || previous.is_some_and(|value| after <= value) {
            return Err(invalid());
        }
        previous = Some(after);
        let name = image["image"].as_str().ok_or_else(invalid)?;
        let encoded = crate::cmd::illustrated_note::read_illustrated_image(app.clone(), source.clone(), name.to_owned())
            .await
            .map_err(|_| error("cloud_notes_image_invalid", "图文截图无法读取，请重新生成图文笔记。"))?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded.strip_prefix("data:image/jpeg;base64,").ok_or_else(invalid)?)
            .map_err(|_| invalid())?;
        total_bytes = total_bytes.checked_add(bytes.len()).ok_or_else(invalid)?;
        if total_bytes > 128 * 1024 * 1024 {
            return Err(error("content_limit", "本次图文图片总量超过 128 MB。"));
        }
        let file = format!("cloud-image-{index:04}.jpg");
        staged_file(directory, &bytes)
            .map_err(|_| io_error())?
            .persist(directory.join(&file))
            .map_err(|_| io_error())?;
        staged.push(json!({"afterLine":after,"image":file,"sourceHash":format!("{:x}", Sha256::digest(&bytes))}));
    }
    request["illustrations"] = json!(staged);
    request.as_object_mut().ok_or_else(invalid)?.remove("illustrationDirectory");
    Ok(())
}

#[tauri::command]
pub async fn cloud_notes_authorize(app: AppHandle, state: State<'_, AgentState>) -> Result<(), AgentError> {
    let root = root(&app)?;
    let saved = load(&root)?;
    if !saved.cli_configured {
        return Err(invalid());
    }
    let home = authorization_home(&root, saved.connection_id.as_deref().ok_or_else(invalid)?)?;
    run_cli_setup(&app, &state, &home, &["auth", "login", "--scope", SCOPES, "--json"]).await
}

#[tauri::command]
pub async fn cloud_notes_execute(
    app: AppHandle,
    mut request: Value,
    progress_id: Option<String>,
    state: State<'_, AgentState>,
) -> Result<Value, AgentError> {
    if progress_id
        .as_ref()
        .is_some_and(|value| !uuid::Uuid::parse_str(value).is_ok_and(|id| id.to_string() == *value))
    {
        return Err(invalid());
    }
    let root = root(&app)?;
    let saved = load(&root)?;
    let op = request["op"].as_str().ok_or_else(invalid)?.to_owned();
    if ![
        "check",
        "init",
        "recoverSpace",
        "create",
        "recoverDoc",
        "read",
        "seed",
        "write",
        "deleteDoc",
    ]
    .contains(&op.as_str())
    {
        return Err(invalid());
    }
    if saved.paused && !matches!(op.as_str(), "check" | "deleteDoc" | "recoverDoc") {
        return Err(error("cloud_notes_paused", "云笔记同步已暂停。"));
    }
    if !["check", "init", "recoverSpace"].contains(&op.as_str())
        && (saved.space_id.is_none() || request["spaceId"].as_str() != saved.space_id.as_deref())
    {
        return Err(invalid());
    }
    if !saved.cli_configured {
        return Err(invalid());
    }
    let cid = saved.connection_id.as_deref().ok_or_else(invalid)?;
    let run = stop::Run::begin(&state, &root, &saved, &request, &op)?;
    if op != "check" {
        request["expectedAccountId"] = json!(saved.account_id.as_deref().ok_or_else(invalid)?);
        if let Some(tenant) = &saved.tenant_id {
            request["expectedTenantId"] = json!(tenant);
        }
    }
    let home = authorization_home(&root, cid)?;
    let runtime = runtime()?;
    let temp = tempfile::Builder::new()
        .prefix("notes-")
        .tempdir_in(&root)
        .map_err(|_| io_error())?;
    stage_illustrations(&app, &mut request, temp.path()).await?;
    let output = temp.path().join("result.json");
    let env: std::collections::BTreeMap<_, _> = cli_env(&home).into_iter().collect();
    let input = serde_json::to_string(&json!({
        "request": request,
        "transport": { "type": "lark-cli", "command": bundled_cli()?, "env": env }
    }))
    .map_err(|_| invalid())?;
    if input.len() as u64 > RUN_LIMIT {
        return Err(invalid());
    }
    let mut command = runner::command(&runtime.join("node"));
    command
        .env_clear()
        .env("HOME", temp.path())
        .env("DSH_HOME", temp.path().join("dsh-home"))
        .env("TMPDIR", temp.path())
        .env("PATH", "/usr/bin:/bin")
        .env("DSH_TELEMETRY_DISABLED", "1")
        .env("NODE_NO_WARNINGS", "1")
        .env("CLOUD_NOTES_RESULT_FILE", &output)
        .current_dir(temp.path())
        .arg(runtime.join("cloud-notes.mjs"));
    if progress_id.is_some() {
        command.env("CLOUD_NOTES_PROGRESS", "1");
    }
    let image_count = request["illustrations"].as_array().map_or(0, Vec::len);
    if image_count > 0 {
        let operation = request["operationId"]
            .as_str()
            .filter(|value| safe_id(value))
            .ok_or_else(invalid)?;
        let receipts = root.join("image-receipts").join(cid);
        private_directory(&receipts).map_err(|_| io_error())?;
        command.env("CLOUD_NOTES_IMAGE_RECEIPTS", receipts.join(format!("{operation}.json")));
    }
    let result = runner::run(
        command,
        input,
        Duration::from_secs(900),
        &run.cancellation,
        |pid| state.process(ACTIVE_TASK, pid),
        |line| {
            if let Some(id) = progress_id.as_deref() {
                progress::forward(&app, id, image_count, line);
            }
            Ok(())
        },
    )
    .await;
    result?;
    let unknown = || error("cloud_notes_result_unknown", "未取得完整同步结果，需要先核对飞书状态。");
    let raw = read_optional(&output, RUN_LIMIT)
        .map_err(|_| unknown())?
        .ok_or_else(unknown)?;
    let envelope: Value = serde_json::from_str(&raw).map_err(|_| unknown())?;
    if envelope["ok"] != true {
        let code = envelope["code"]
            .as_str()
            .filter(|value| safe_id(value))
            .unwrap_or("cloud_notes_result_unknown");
        if op == "deleteDoc" && code == "cloud_delete_failed" && request["taskId"].is_string() {
            stop::forget_failed_task(&root, cid, &request)?;
        }
        if code == "identity_changed" || code == "cloud_auth_required" {
            let _guard = SETTINGS.lock().map_err(|_| io_error())?;
            let mut current = load(&root)?;
            if current.connection_id.as_deref() == Some(cid) && current.space_id.is_some() {
                current.paused = true;
                store(&root, &current)?;
            }
        }
        return Err(error(code, "云笔记任务未完成，请检查连接和远端状态。"));
    }
    let data = envelope.get("data").ok_or_else(unknown)?;
    if op == "deleteDoc" {
        stop::record_delete(&root, cid, &request, data)?;
    }
    if op == "check" {
        let _guard = SETTINGS.lock().map_err(|_| io_error())?;
        let mut current = load(&root)?;
        let account = data["accountId"]
            .as_str()
            .filter(|value| safe_id(value))
            .ok_or_else(unknown)?;
        let tenant = data["tenantId"].as_str().filter(|value| safe_id(value));
        if current.connection_id.as_deref() != Some(cid) {
            return Err(invalid());
        }
        if current.space_id.is_some()
            && (current.account_id.as_deref() != Some(account) || current.tenant_id.as_deref() != tenant)
        {
            current.paused = true;
            store(&root, &current)?;
            return Err(error("cloud_notes_identity", "飞书身份与已绑定账户不同，已暂停同步。"));
        }
        current.account_id = Some(account.to_owned());
        current.tenant_id = tenant.map(str::to_owned);
        store(&root, &current)?;
        return Ok(view(&current));
    }
    Ok(data.clone())
}

#[tauri::command]
pub fn cloud_notes_read_state(app: AppHandle) -> Result<Option<String>, AgentError> {
    let _guard = JOURNAL.lock().map_err(|_| io_error())?;
    read_optional(&root(&app)?.join("sync.json"), STATE_LIMIT).map_err(|_| io_error())
}

#[tauri::command]
pub fn cloud_notes_write_state(app: AppHandle, contents: String) -> Result<(), AgentError> {
    stop::write_snapshot(&root(&app)?, &contents)
}

#[tauri::command]
pub fn cloud_notes_begin_stop(app: AppHandle, project_id: String, connection_id: String) -> Result<(), AgentError> {
    stop::change_stop(&root(&app)?, &project_id, &connection_id, false)
}

#[tauri::command]
pub fn cloud_notes_clear_stop(app: AppHandle, project_id: String, connection_id: String) -> Result<(), AgentError> {
    stop::change_stop(&root(&app)?, &project_id, &connection_id, true)
}

#[cfg(test)]
mod image_scope_tests {
    use super::*;

    #[test]
    fn images_must_belong_to_the_linked_project() {
        let link = json!({"path":"/projects/interview/transcript.vibe.json"});
        assert!(linked_illustration_directory(
            &link,
            &json!({"illustrationDirectory":"/projects/interview/illustrated-notes/generation"})
        ));
        assert!(!linked_illustration_directory(
            &link,
            &json!({"illustrationDirectory":"/projects/other/illustrated-notes/generation"})
        ));
        assert!(!linked_illustration_directory(
            &link,
            &json!({"illustrationDirectory":"/cache/illustrated-notes/generation"})
        ));
        assert!(!linked_illustration_directory(
            &json!({}),
            &json!({"illustrationDirectory":"/projects/interview/illustrated-notes/generation"})
        ));
    }

    #[test]
    fn named_project_attachments_use_the_full_record_name() {
        let link = json!({"path":"/projects/meeting.vibe.json"});
        assert!(linked_illustration_directory(
            &link,
            &json!({"illustrationDirectory":"/projects/meeting.vibe.json.illustrated-notes/generation"})
        ));
        assert!(!linked_illustration_directory(
            &link,
            &json!({"illustrationDirectory":"/projects/illustrated-notes/generation"})
        ));
        assert!(linked_illustration_directory(&link, &json!({})));
        assert!(!linked_illustration_directory(
            &link,
            &json!({"illustrations":[{"afterLine":0,"image":"a.jpg"}]})
        ));
    }
}
