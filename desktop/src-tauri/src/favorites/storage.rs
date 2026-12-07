//! Bounded, private, atomic local storage. Contents never appear in errors.
use eyre::{eyre, Result};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

const LIMIT: u64 = 32 * 1024 * 1024;

fn unavailable() -> eyre::Error {
    eyre!("无法读写本机收藏配置，请检查应用配置目录权限。")
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && !name.starts_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

fn path(app: &AppHandle, namespace: &str, name: &str) -> Result<PathBuf> {
    if !valid_name(name) {
        return Err(unavailable());
    }
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|_| unavailable())?
        .join(namespace)
        .join(name))
}

fn directory(root: &Path, create: bool) -> Result<()> {
    for ancestor in root.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(unavailable()),
        }
    }
    if create {
        fs::create_dir_all(root).map_err(|_| unavailable())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root, fs::Permissions::from_mode(0o700)).map_err(|_| unavailable())?;
        }
    }
    Ok(())
}

fn read_at(path: &Path) -> Result<Option<Vec<u8>>> {
    directory(path.parent().ok_or_else(unavailable)?, false)?;
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(unavailable()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > LIMIT {
        return Err(unavailable());
    }
    let file = fs::File::open(path).map_err(|_| unavailable())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let opened = file.metadata().map_err(|_| unavailable())?;
        if opened.ino() != metadata.ino() || opened.dev() != metadata.dev() {
            return Err(unavailable());
        }
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| unavailable())?;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).map_err(|_| unavailable())?;
    if bytes.len() as u64 > LIMIT {
        return Err(unavailable());
    }
    Ok(Some(bytes))
}

fn write_at(path: &Path, bytes: &[u8]) -> Result<()> {
    if bytes.len() as u64 > LIMIT {
        return Err(unavailable());
    }
    let parent = path.parent().ok_or_else(unavailable)?;
    directory(parent, true)?;
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        _ => return Err(unavailable()),
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|_| unavailable())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| unavailable())?;
    }
    temporary
        .write_all(bytes)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| unavailable())?;
    temporary.persist(path).map_err(|_| unavailable())?;
    Ok(())
}

fn remove_at(path: &Path) -> Result<()> {
    directory(path.parent().ok_or_else(unavailable)?, false)?;
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => fs::remove_file(path).map_err(|_| unavailable()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err(unavailable()),
    }
}

pub fn read(app: &AppHandle, name: &str) -> Result<Option<Vec<u8>>> {
    read_at(&path(app, "favorites-data", name)?)
}
pub fn write(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<()> {
    write_at(&path(app, "favorites-data", name)?, bytes)
}
pub(super) fn read_auth(app: &AppHandle, name: &str) -> Result<Option<Vec<u8>>> {
    read_at(&path(app, "favorites-auth", name)?)
}
pub(super) fn write_auth(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<()> {
    write_at(&path(app, "favorites-auth", name)?, bytes)
}
pub(super) fn remove_auth(app: &AppHandle, name: &str) -> Result<()> {
    remove_at(&path(app, "favorites-auth", name)?)
}

pub(super) fn private_cli_directory(app: &AppHandle, name: &str) -> Result<PathBuf> {
    let dir = path(app, "favorites-auth/douyin-cli", name)?;
    directory(&dir, true)?;
    dir.canonicalize().map_err(|_| unavailable())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_names_and_roundtrips_private_atomic_storage() {
        for name in ["", "../a", "/tmp/a", "a/b", ".hidden", "a..b"] {
            assert!(!valid_name(name));
        }
        assert!(valid_name("catalog.json"));
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().canonicalize().unwrap().join("private/catalog.json");
        assert!(read_at(&path).unwrap().is_none());
        write_at(&path, b"first").unwrap();
        write_at(&path, b"second").unwrap();
        assert_eq!(read_at(&path).unwrap().unwrap(), b"second");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(path.parent().unwrap()).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        remove_at(&path).unwrap();
        remove_at(&path).unwrap();
        assert!(write_at(&path, &vec![0; LIMIT as usize + 1]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_files_and_ancestors() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let target = root.join("target");
        fs::write(&target, b"keep").unwrap();
        let link = root.join("link");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(read_at(&link).is_err());
        assert!(write_at(&link, b"replace").is_err());
        assert!(remove_at(&link).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"keep");
        let parent = root.join("parent");
        std::os::unix::fs::symlink(&root, &parent).unwrap();
        assert!(write_at(&parent.join("other"), b"secret").is_err());
    }
}
