//! Private, atomic Bilibili authorization storage; never included in projects or IPC.
use super::{
    media_auth::{auth_error, parse_cookies, Cookie},
    CommandError,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::Manager;

const LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedAuth {
    cookies: String,
    account_name: Option<String>,
}

fn io_error() -> CommandError {
    auth_error("auth_storage", "无法读写本机 B 站登录态，请检查应用配置目录权限。")
}

pub(super) fn path(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|_| io_error())?
        .join("media-auth/bilibili.json"))
}

fn directory(root: &Path, create: bool) -> Result<(), CommandError> {
    for ancestor in root.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(io_error()),
        }
    }
    if create {
        fs::create_dir_all(root).map_err(|_| io_error())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root, fs::Permissions::from_mode(0o700)).map_err(|_| io_error())?;
        }
    }
    Ok(())
}

pub(super) fn save(path: &Path, cookies: &[Cookie], account_name: Option<&str>) -> Result<(), CommandError> {
    let parent = path.parent().ok_or_else(io_error)?;
    directory(parent, true)?;
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        _ => return Err(io_error()),
    }
    let mut jar = b"# Netscape HTTP Cookie File\n".to_vec();
    for cookie in cookies {
        cookie.write_to(&mut jar).map_err(|_| io_error())?;
    }
    let saved = SavedAuth {
        cookies: String::from_utf8(jar).map_err(|_| io_error())?,
        account_name: account_name.map(str::to_owned),
    };
    let bytes = serde_json::to_vec(&saved).map_err(|_| io_error())?;
    if bytes.len() as u64 > LIMIT {
        return Err(io_error());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| io_error())?;
    }
    temporary
        .write_all(&bytes)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| io_error())?;
    temporary.persist(path).map_err(|_| io_error())?;
    Ok(())
}

pub(super) type SavedLogin = (Vec<Cookie>, Option<String>);

pub(super) fn load(path: &Path) -> Result<Option<SavedLogin>, CommandError> {
    directory(path.parent().ok_or_else(io_error)?, false)?;
    let metadata = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(io_error()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > LIMIT {
        return Err(io_error());
    }
    let file = fs::File::open(path).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let opened = file.metadata().map_err(|_| io_error())?;
        if metadata.ino() != opened.ino() || metadata.dev() != opened.dev() {
            return Err(io_error());
        }
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| io_error())?;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).map_err(|_| io_error())?;
    if bytes.len() as u64 > LIMIT {
        return Err(io_error());
    }
    let saved: SavedAuth = serde_json::from_slice(&bytes).map_err(|_| io_error())?;
    if saved
        .account_name
        .as_ref()
        .is_some_and(|name| name.is_empty() || name.len() > 256 || name.chars().any(char::is_control))
    {
        return Err(io_error());
    }
    // Parse at epoch to retain expired credentials as an explicit expired status.
    let cookies = parse_cookies(saved.cookies.as_bytes(), 0).map_err(|_| io_error())?;
    Ok(Some((cookies, saved.account_name)))
}

pub(super) fn clear(path: &Path) -> Result<(), CommandError> {
    directory(path.parent().ok_or_else(io_error)?, false)?;
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => fs::remove_file(path).map_err(|_| io_error()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err(io_error()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookies() -> Vec<Cookie> {
        parse_cookies(
            b"# Netscape HTTP Cookie File\n.bilibili.com\tTRUE\t/\tTRUE\t200\tSESSDATA\tsynthetic-session\n",
            100,
        )
        .unwrap()
    }

    #[test]
    fn persists_restores_and_clears_private_login_including_expired_cookie() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("auth/bilibili.json");
        assert!(load(&path).unwrap().is_none());
        save(&path, &cookies(), Some("测试用户")).unwrap();
        let (restored, name) = load(&path).unwrap().unwrap();
        assert_eq!(name.as_deref(), Some("测试用户"));
        assert_eq!(restored.len(), 1);
        assert!(!restored[0].active(201));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(path.parent().unwrap()).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        clear(&path).unwrap();
        clear(&path).unwrap();
        assert!(load(&path).unwrap().is_none());
    }

    #[test]
    fn malformed_or_oversized_storage_errors_do_not_expose_content() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("bilibili.json");
        for input in [b"synthetic-secret".to_vec(), vec![b'x'; LIMIT as usize + 1]] {
            fs::write(&path, input).unwrap();
            let error = load(&path).err().unwrap();
            assert_eq!(error.code, "auth_storage");
            assert!(!error.message.contains("synthetic-secret"));
        }
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_storage_or_parent_without_overwriting_target() {
        let root = tempfile::tempdir().unwrap();
        let root_path = root.path().canonicalize().unwrap();
        let target = root_path.join("target.json");
        fs::write(&target, "keep").unwrap();
        let link = root_path.join("link.json");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(save(&link, &cookies(), None).is_err());
        assert!(load(&link).is_err());
        assert!(clear(&link).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
        let parent_link = root_path.join("parent");
        std::os::unix::fs::symlink(&root_path, &parent_link).unwrap();
        assert!(save(&parent_link.join("other.json"), &cookies(), None).is_err());
    }
}
