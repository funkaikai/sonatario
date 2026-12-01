//! Sonatario-owned, single-file planning rules. No global Skill discovery or network updates.
use super::types::AgentError;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

const NAME: &str = "vibe-media-planner";
const MAX_BYTES: u64 = 64 * 1024;
const BUNDLED: &str = include_str!("../../../src/lib/ai/skills/vibe-media-planner/SKILL.md");
static SETTINGS: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Source {
    Default,
    Custom,
}

#[derive(Serialize)]
pub struct SkillIdentity {
    name: &'static str,
    version: String,
    sha256: String,
    source: Source,
}

#[derive(Serialize)]
pub struct SkillStatus {
    #[serde(flatten)]
    identity: SkillIdentity,
    path: String,
}

#[derive(Serialize)]
pub struct SkillSnapshot {
    #[serde(flatten)]
    identity: SkillIdentity,
    content: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    source: Source,
    sha256: Option<String>,
}

fn io_error() -> AgentError {
    AgentError::new("media_skill_io", "无法读写 Sonatario 媒体任务规则，请检查本机文件权限后重试。")
}

fn invalid() -> AgentError {
    AgentError::new(
        "invalid_media_skill",
        "媒体任务 Skill 无效：需为 64 KiB 以内的 UTF-8 SKILL.md，包含 name、description 和 metadata.version。请重新导入或恢复默认规则。",
    )
}

fn digest(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn scalar(value: &str) -> &str {
    let value = value.trim();
    if (value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\'')) {
        value.get(1..value.len().saturating_sub(1)).unwrap_or("")
    } else {
        value
    }
}

/// Support the deliberately small, documented single-file header; never evaluate YAML tags.
fn version(content: &str) -> Result<String, AgentError> {
    if content.len() as u64 > MAX_BYTES || content.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) {
        return Err(invalid());
    }
    let mut lines = content.lines();
    if lines.next() != Some("---") {
        return Err(invalid());
    }
    let mut name = None;
    let mut description = None;
    let mut found_version = None;
    let mut metadata = false;
    let mut metadata_seen = false;
    let mut ended = false;
    for line in lines.by_ref() {
        if line == "---" {
            ended = true;
            break;
        }
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let indented = line.starts_with(' ');
        let (key, value) = line.trim().split_once(':').ok_or_else(invalid)?;
        if indented {
            if metadata && key == "version" {
                if found_version.is_some() {
                    return Err(invalid());
                }
                found_version = Some(scalar(value).to_string());
            }
            continue;
        }
        metadata = false;
        match key {
            "name" if name.is_none() => name = Some(scalar(value)),
            "description" if description.is_none() => description = Some(scalar(value)),
            "metadata" if !metadata_seen && value.trim().is_empty() => {
                metadata = true;
                metadata_seen = true;
            }
            "name" | "description" | "metadata" => return Err(invalid()),
            _ => (),
        }
    }
    let result = found_version.ok_or_else(invalid)?;
    if !ended
        || name != Some(NAME)
        || description.is_none_or(|value| value.is_empty() || value.len() > 2048 || matches!(value, "|" | ">"))
        || result.is_empty()
        || result.len() > 64
        || !result.bytes().next().is_some_and(|byte| byte.is_ascii_alphanumeric())
        || !result
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".+_-".contains(&byte))
        || !lines.any(|line| !line.trim().is_empty())
    {
        return Err(invalid());
    }
    Ok(result)
}

fn check_directory(path: &Path) -> Result<(), AgentError> {
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(io_error()),
        }
    }
    Ok(())
}

fn private_directory(path: &Path) -> Result<(), AgentError> {
    check_directory(path)?;
    fs::create_dir_all(path).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|_| io_error())?;
    }
    Ok(())
}

fn check_file(path: &Path) -> Result<Option<fs::Metadata>, AgentError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => Ok(Some(metadata)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(io_error()),
    }
}

fn read_optional(path: &Path, limit: u64) -> Result<Option<String>, AgentError> {
    check_directory(path.parent().ok_or_else(io_error)?)?;
    let Some(metadata) = check_file(path)? else { return Ok(None) };
    if metadata.len() > limit {
        return Err(invalid());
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
        return Err(invalid());
    }
    String::from_utf8(bytes).map(Some).map_err(|_| invalid())
}

fn atomic_write(path: &Path, content: &str) -> Result<(), AgentError> {
    let parent = path.parent().ok_or_else(io_error)?;
    private_directory(parent)?;
    check_file(path)?;
    let mut builder = tempfile::Builder::new();
    builder.prefix(".vibe-skill-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o600));
    }
    let mut staged = builder.tempfile_in(parent).map_err(|_| io_error())?;
    staged.write_all(content.as_bytes()).map_err(|_| io_error())?;
    staged.as_file().sync_all().map_err(|_| io_error())?;
    staged.persist(path).map_err(|_| io_error())?;
    Ok(())
}

fn ensure_default(root: &Path) -> Result<(), AgentError> {
    version(BUNDLED)?;
    private_directory(root)?;
    let path = root.join("SKILL.md");
    // Only the managed default follows app updates. Imported versions remain immutable copies.
    if check_file(&path)?.is_some_and(|metadata| metadata.len() > MAX_BYTES)
        || read_optional(&path, MAX_BYTES)?.as_deref() != Some(BUNDLED)
    {
        atomic_write(&path, BUNDLED)?;
    }
    Ok(())
}

fn selection(root: &Path) -> Result<Selection, AgentError> {
    let Some(content) = read_optional(&root.join("selection.json"), 1024)? else {
        return Ok(Selection {
            source: Source::Default,
            sha256: None,
        });
    };
    let selected: Selection = serde_json::from_str(&content).map_err(|_| invalid())?;
    match (&selected.source, &selected.sha256) {
        (Source::Default, None) => (),
        (Source::Custom, Some(hash)) if valid_hash(hash) => (),
        _ => return Err(invalid()),
    }
    Ok(selected)
}

fn selected_at(root: &Path) -> Result<(SkillSnapshot, PathBuf), AgentError> {
    ensure_default(root)?;
    let selected = selection(root)?;
    let path = match &selected.sha256 {
        Some(hash) => root.join("custom").join(format!("{hash}.md")),
        None => root.join("SKILL.md"),
    };
    let content = read_optional(&path, MAX_BYTES)?.ok_or_else(invalid)?;
    let version = version(&content)?;
    let sha256 = digest(&content);
    if selected.sha256.is_some_and(|expected| expected != sha256) {
        return Err(invalid());
    }
    Ok((
        SkillSnapshot {
            identity: SkillIdentity {
                name: NAME,
                version,
                sha256,
                source: selected.source,
            },
            content,
        },
        path,
    ))
}

fn status_at(root: &Path) -> Result<SkillStatus, AgentError> {
    let (snapshot, path) = selected_at(root)?;
    Ok(SkillStatus {
        identity: snapshot.identity,
        path: path.to_string_lossy().into_owned(),
    })
}

fn save_selection(root: &Path, selected: Selection) -> Result<(), AgentError> {
    let content = serde_json::to_string(&selected).map_err(|_| invalid())?;
    atomic_write(&root.join("selection.json"), &content)
}

fn import_at(root: &Path, path: &Path) -> Result<SkillStatus, AgentError> {
    if !path.is_absolute() || path.file_name().and_then(|value| value.to_str()) != Some("SKILL.md") {
        return Err(invalid());
    }
    // The picker authorizes this one file. Resolve parent aliases, but reject a linked final file.
    check_file(path)?.ok_or_else(invalid)?;
    let path = path.canonicalize().map_err(|_| io_error())?;
    let content = read_optional(&path, MAX_BYTES)?.ok_or_else(invalid)?;
    version(&content)?;
    ensure_default(root)?;
    let hash = digest(&content);
    let imported = root.join("custom").join(format!("{hash}.md"));
    private_directory(imported.parent().ok_or_else(io_error)?)?;
    match read_optional(&imported, MAX_BYTES)? {
        Some(existing) if existing != content => return Err(invalid()),
        Some(_) => (),
        None => atomic_write(&imported, &content)?,
    }
    // Publish only after the complete, validated copy is durable.
    save_selection(
        root,
        Selection {
            source: Source::Custom,
            sha256: Some(hash),
        },
    )?;
    status_at(root)
}

fn reset_at(root: &Path) -> Result<SkillStatus, AgentError> {
    ensure_default(root)?;
    save_selection(
        root,
        Selection {
            source: Source::Default,
            sha256: None,
        },
    )?;
    status_at(root)
}

fn with_root<T>(app: &AppHandle, action: impl FnOnce(&Path) -> Result<T, AgentError>) -> Result<T, AgentError> {
    let root = app.path().app_config_dir().map_err(|_| io_error())?.join("skills").join(NAME);
    let _guard = SETTINGS.lock().map_err(|_| io_error())?;
    action(&root)
}

#[tauri::command]
pub fn media_planning_skill_status(app: AppHandle) -> Result<SkillStatus, AgentError> {
    with_root(&app, status_at)
}

#[tauri::command]
pub fn media_planning_skill_snapshot(app: AppHandle) -> Result<SkillSnapshot, AgentError> {
    with_root(&app, |root| selected_at(root).map(|(snapshot, _)| snapshot))
}

#[tauri::command]
pub fn media_planning_skill_import(app: AppHandle, path: String) -> Result<SkillStatus, AgentError> {
    with_root(&app, |root| import_at(root, Path::new(&path)))
}

#[tauri::command]
pub fn media_planning_skill_reset(app: AppHandle) -> Result<SkillStatus, AgentError> {
    with_root(&app, reset_at)
}

#[cfg(test)]
#[path = "media_planning_skill_tests.rs"]
mod tests;
