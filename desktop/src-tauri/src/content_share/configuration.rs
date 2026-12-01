//! Private local connection settings; no browser cookies or account passwords.
use super::{ShareError, ShareResult};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectionConfig {
    pub path: String,
    pub token: String,
}

pub fn io_error() -> ShareError {
    ShareError::new("share_configuration_io", "无法读写本机转发配置，请检查应用配置目录权限。")
}

pub fn validate_token(token: &str) -> ShareResult<()> {
    if !token.is_empty() && (token.len() < 16 || token.len() > 4096 || token.chars().any(|c| c.is_control() || c.is_whitespace()))
    {
        return Err(ShareError::new(
            "share_invalid_token",
            "请填写 Wechatsync 扩展设置中生成的完整 Token，不要填写平台密码或 Cookie。",
        ));
    }
    Ok(())
}

fn directory(root: &Path) -> ShareResult<()> {
    for ancestor in root.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => (),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(io_error()),
        }
    }
    fs::create_dir_all(root).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(root, fs::Permissions::from_mode(0o700)).map_err(|_| io_error())?;
    }
    Ok(())
}

pub fn save(root: &Path, config: &ConnectionConfig) -> ShareResult<()> {
    directory(root)?;
    let path = root.join("connection.json");
    if fs::symlink_metadata(&path).is_ok_and(|meta| !meta.is_file() || meta.file_type().is_symlink()) {
        return Err(io_error());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(root).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| io_error())?;
    }
    let bytes = serde_json::to_vec(config).map_err(|_| io_error())?;
    temporary
        .write_all(&bytes)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| io_error())?;
    temporary.persist(path).map_err(|_| io_error())?;
    Ok(())
}

pub fn load(root: &Path) -> ShareResult<ConnectionConfig> {
    directory(root)?;
    let path = root.join("connection.json");
    let metadata = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let config = ConnectionConfig {
                path: format!("/vibe-{}", Uuid::new_v4()),
                token: String::new(),
            };
            save(root, &config)?;
            return Ok(config);
        }
        Err(_) => return Err(io_error()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 8192 {
        return Err(io_error());
    }
    let file = fs::File::open(path).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let opened = file.metadata().map_err(|_| io_error())?;
        if opened.ino() != metadata.ino() || opened.dev() != metadata.dev() {
            return Err(io_error());
        }
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| io_error())?;
    }
    let mut bytes = Vec::new();
    file.take(8193).read_to_end(&mut bytes).map_err(|_| io_error())?;
    if bytes.len() > 8192 {
        return Err(io_error());
    }
    let config: ConnectionConfig = serde_json::from_slice(&bytes).map_err(|_| io_error())?;
    validate_token(&config.token)?;
    let valid_path = config
        .path
        .strip_prefix("/vibe-")
        .and_then(|value| Uuid::parse_str(value).ok())
        .is_some_and(|id| id.get_version_num() == 4);
    if !valid_path {
        return Err(io_error());
    }
    Ok(config)
}

pub fn load_existing(root: &Path) -> ShareResult<Option<ConnectionConfig>> {
    match fs::symlink_metadata(root.join("connection.json")) {
        Ok(_) => load(root).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(io_error()),
    }
}
