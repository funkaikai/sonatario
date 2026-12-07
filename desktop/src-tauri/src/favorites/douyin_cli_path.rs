use super::storage;
use eyre::{eyre, Result};
use once_cell::sync::OnceCell;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::AppHandle;

const BINARY: &str = if cfg!(windows) {
    "douyin-open-cli.exe"
} else {
    "douyin-open-cli"
};
const OFFICIAL_BINARY: &[u8] = include_bytes!(env!("SONATARIO_DOUYIN_CLI"));

// The device SDK needs the vendor's original filename and executable signature.
// Verify the private copy once on launch, including after a Sonatario upgrade.
pub(super) fn executable(app: &AppHandle) -> Result<PathBuf> {
    static VERIFIED: OnceCell<PathBuf> = OnceCell::new();
    VERIFIED
        .get_or_try_init(|| {
            let directory = storage::private_cli_directory(app, "bin")?;
            install(&directory, OFFICIAL_BINARY)
        })
        .cloned()
}

pub(super) fn install(directory: &Path, bytes: &[u8]) -> Result<PathBuf> {
    let unavailable = || eyre!("无法准备内置抖音 CLI，请检查 Sonatario 的本机配置目录权限。");
    let path = directory.join(BINARY);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_file() => {
            #[cfg(unix)]
            let executable = {
                use std::os::unix::fs::PermissionsExt;
                meta.permissions().mode() & 0o777 == 0o700
            };
            #[cfg(not(unix))]
            let executable = true;
            if executable && meta.len() == bytes.len() as u64 && fs::read(&path).is_ok_and(|copy| copy == bytes) {
                return Ok(path);
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        _ => return Err(unavailable()),
    }
    let mut replacement = tempfile::NamedTempFile::new_in(directory).map_err(|_| unavailable())?;
    replacement.write_all(bytes).map_err(|_| unavailable())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        replacement
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o700))
            .map_err(|_| unavailable())?;
    }
    replacement.persist(&path).map_err(|_| unavailable())?;
    Ok(path)
}

#[cfg(test)]
pub(super) fn install_for_smoke(directory: &Path) -> Result<PathBuf> {
    install(directory, OFFICIAL_BINARY)
}
