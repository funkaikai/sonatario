//! App-owned credentials; IPC exposes configuration, presence flags and masked hints only.
use super::{storage, types::*};
use once_cell::sync::Lazy;
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;

static LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
const LIMIT: u64 = 128 * 1024;
pub fn io_error() -> CloudError {
    CloudError::new("cloud_credentials_io", "无法读写本机云转录配置，请检查应用目录权限。")
}
pub fn root(app: &tauri::AppHandle) -> CloudResult<PathBuf> {
    Ok(app.path().app_config_dir().map_err(|_| io_error())?.join("cloud-asr"))
}

pub fn private_directory(path: &Path) -> CloudResult<()> {
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => (),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(io_error()),
        }
    }
    fs::create_dir_all(path).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|_| io_error())?;
    }
    Ok(())
}

pub fn read_private(path: &Path, limit: u64) -> CloudResult<Option<Vec<u8>>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(io_error()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > limit {
        return Err(io_error());
    }
    let file = fs::File::open(path).map_err(|_| io_error())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let opened = file.metadata().map_err(|_| io_error())?;
        if metadata.ino() != opened.ino() || metadata.dev() != opened.dev() {
            return Err(io_error());
        }
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|_| io_error())?;
    if bytes.len() as u64 > limit {
        return Err(io_error());
    }
    Ok(Some(bytes))
}

pub fn write_private<T: serde::Serialize>(path: &Path, value: &T) -> CloudResult<()> {
    let parent = path.parent().ok_or_else(io_error)?;
    private_directory(parent)?;
    if fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_file() || meta.file_type().is_symlink()) {
        return Err(io_error());
    }
    let bytes = serde_json::to_vec(value).map_err(|_| io_error())?;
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

pub fn load(root: &Path) -> CloudResult<CloudConfiguration> {
    private_directory(root)?;
    match read_private(&root.join("credentials.json"), LIMIT)? {
        None => Ok(CloudConfiguration::default()),
        Some(bytes) => serde_json::from_slice(&bytes).map_err(|_| io_error()),
    }
}

pub fn validate_provider(config: &ProviderConfig) -> CloudResult<()> {
    let safe = |s: &str| s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if ![
        &config.model,
        &config.region,
        &config.workspace_id,
        &config.app_id,
        &config.resource_id,
    ]
    .into_iter()
    .all(|s| safe(s))
    {
        return Err(CloudError::new(
            "cloud_invalid_config",
            "服务配置含无效字符，请检查模型、地域和应用标识。",
        ));
    }
    let valid = match config.provider {
        ProviderId::Aliyun => {
            ["paraformer-v2", "paraformer-v1", "qwen-audio-3.1-asr-flash-filetrans"].contains(&config.model.as_str())
                && ["", "cn-beijing"].contains(&config.region.as_str())
        }
        ProviderId::Volcengine => {
            config.model == "bigmodel" && ["volc.seedasr.auc", "volc.bigasr.auc"].contains(&config.resource_id.as_str())
        }
        ProviderId::Tencent => ["16k_zh_en_2.0", "16k_zh", "16k_en"].contains(&config.model.as_str()),
        ProviderId::Iflytek => config.model == "autodialect" && !config.app_id.is_empty(),
    };
    if !valid {
        return Err(CloudError::new(
            "cloud_invalid_config",
            "请选择该服务已支持的模型并填写必要应用配置。",
        ));
    }
    Ok(())
}

fn valid_secret(value: &str) -> bool {
    value.len() <= 8192 && !value.chars().any(|c| c.is_control() || c.is_whitespace())
}
pub fn has_provider_credentials(config: &ProviderConfig, secrets: &ProviderSecrets) -> bool {
    match config.provider {
        ProviderId::Aliyun | ProviderId::Volcengine => !secrets.api_key.is_empty(),
        ProviderId::Tencent => !secrets.secret_id.is_empty() && !secrets.secret_key.is_empty(),
        ProviderId::Iflytek => !config.app_id.is_empty() && !secrets.api_key.is_empty() && !secrets.api_secret.is_empty(),
    }
}

fn credential_hint(value: &str) -> Option<String> {
    let characters: Vec<char> = value.chars().collect();
    let visible = match characters.len() {
        0 => return None,
        1..=7 => return Some("••••••••".into()),
        8..=15 => 2,
        _ => 4,
    };
    let beginning: String = characters[..visible].iter().collect();
    let ending: String = characters[characters.len() - visible..].iter().collect();
    Some(format!("{beginning}…{ending}"))
}

fn provider_hints(provider: ProviderId, secrets: &ProviderSecrets) -> ProviderCredentialHints {
    match provider {
        ProviderId::Aliyun | ProviderId::Volcengine => ProviderCredentialHints {
            api_key: credential_hint(&secrets.api_key),
            ..Default::default()
        },
        ProviderId::Tencent => ProviderCredentialHints {
            secret_id: credential_hint(&secrets.secret_id),
            secret_key: credential_hint(&secrets.secret_key),
            ..Default::default()
        },
        ProviderId::Iflytek => ProviderCredentialHints {
            api_key: credential_hint(&secrets.api_key),
            api_secret: credential_hint(&secrets.api_secret),
            ..Default::default()
        },
    }
}

pub fn view(configuration: &CloudConfiguration) -> CloudSettingsView {
    CloudSettingsView {
        providers: ProviderId::ALL
            .into_iter()
            .map(
                |id| match configuration.providers.iter().find(|entry| entry.config.provider == id) {
                    Some(entry) => ProviderView {
                        config: entry.config.clone(),
                        has_credentials: has_provider_credentials(&entry.config, &entry.secrets),
                        credential_hints: provider_hints(id, &entry.secrets),
                    },
                    None => ProviderView {
                        config: ProviderConfig::default_for(id),
                        has_credentials: false,
                        credential_hints: ProviderCredentialHints::default(),
                    },
                },
            )
            .collect(),
        storage: match &configuration.storage {
            Some(entry) => StorageView {
                config: Some(entry.config.clone()),
                has_credentials: !entry.secrets.access_key_id.is_empty() && !entry.secrets.access_key_secret.is_empty(),
                has_security_token: !entry.secrets.security_token.is_empty(),
                credential_hints: StorageCredentialHints {
                    access_key_id: credential_hint(&entry.secrets.access_key_id),
                    access_key_secret: credential_hint(&entry.secrets.access_key_secret),
                    security_token: credential_hint(&entry.secrets.security_token),
                },
            },
            None => StorageView {
                config: None,
                has_credentials: false,
                has_security_token: false,
                credential_hints: StorageCredentialHints::default(),
            },
        },
    }
}

pub fn save_provider(root: &Path, update: ProviderUpdate) -> CloudResult<CloudSettingsView> {
    let _guard = LOCK.lock().map_err(|_| io_error())?;
    validate_provider(&update.config)?;
    for value in [
        &update.secrets.api_key,
        &update.secrets.secret_id,
        &update.secrets.secret_key,
        &update.secrets.api_secret,
    ] {
        if !valid_secret(value) {
            return Err(CloudError::new("cloud_invalid_credentials", "密钥格式无效。"));
        }
    }
    let mut configuration = load(root)?;
    let previous = configuration
        .providers
        .iter()
        .find(|entry| entry.config.provider == update.config.provider);
    let mut secrets = if update.clear_credentials {
        ProviderSecrets::default()
    } else {
        previous.map(|entry| entry.secrets.clone()).unwrap_or_default()
    };
    if !update.clear_credentials {
        if !update.secrets.api_key.is_empty() {
            secrets.api_key = update.secrets.api_key;
        }
        if !update.secrets.secret_id.is_empty() {
            secrets.secret_id = update.secrets.secret_id;
        }
        if !update.secrets.secret_key.is_empty() {
            secrets.secret_key = update.secrets.secret_key;
        }
        if !update.secrets.api_secret.is_empty() {
            secrets.api_secret = update.secrets.api_secret;
        }
    }
    configuration
        .providers
        .retain(|entry| entry.config.provider != update.config.provider);
    configuration.providers.push(ProviderEntry {
        config: update.config,
        secrets,
    });
    write_private(&root.join("credentials.json"), &configuration)?;
    Ok(view(&configuration))
}

pub fn save_storage(root: &Path, update: StorageUpdate) -> CloudResult<CloudSettingsView> {
    let _guard = LOCK.lock().map_err(|_| io_error())?;
    let mut configuration = load(root)?;
    if let Some(config) = update.config {
        storage::validate_config(&config)?;
        for value in [
            &update.secrets.access_key_id,
            &update.secrets.access_key_secret,
            &update.secrets.security_token,
        ] {
            if !valid_secret(value) {
                return Err(CloudError::new("cloud_invalid_credentials", "存储密钥格式无效。"));
            }
        }
        let previous = configuration.storage.as_ref().filter(|entry| {
            entry.config.kind == config.kind
                && entry.config.endpoint == config.endpoint
                && entry.config.bucket == config.bucket
                && entry.config.region == config.region
        });
        let mut secrets = if update.clear_credentials {
            StorageSecrets::default()
        } else {
            previous.map(|entry| entry.secrets.clone()).unwrap_or_default()
        };
        if !update.clear_credentials {
            if !update.secrets.access_key_id.is_empty() {
                secrets.access_key_id = update.secrets.access_key_id;
            }
            if !update.secrets.access_key_secret.is_empty() {
                secrets.access_key_secret = update.secrets.access_key_secret;
            }
            if update.clear_security_token {
                secrets.security_token.clear();
            } else if !update.secrets.security_token.is_empty() {
                secrets.security_token = update.secrets.security_token;
            }
        }
        configuration.storage = Some(StorageEntry { config, secrets });
    } else {
        configuration.storage = None;
    }
    write_private(&root.join("credentials.json"), &configuration)?;
    Ok(view(&configuration))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hints_bound_visible_characters_without_exposing_short_credentials() {
        for (value, expected) in [
            ("", None),
            ("a", Some("••••••••")),
            ("1234567", Some("••••••••")),
            ("12345678", Some("12…78")),
            ("123456789012345", Some("12…45")),
            ("1234567890123456", Some("1234…3456")),
            ("一二三四五六七八", Some("一二…七八")),
            ("一二三四五六七八九十一二三四五六", Some("一二三四…三四五六")),
        ] {
            assert_eq!(credential_hint(value).as_deref(), expected);
        }
    }

    #[test]
    fn secret_updates_preserve_blanks_and_public_view_never_returns_secrets() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let config = ProviderConfig::default_for(ProviderId::Aliyun);
        save_provider(
            root.as_path(),
            ProviderUpdate {
                config: config.clone(),
                secrets: ProviderSecrets {
                    api_key: "test-secret".into(),
                    ..Default::default()
                },
                clear_credentials: false,
            },
        )
        .unwrap();
        let view = save_provider(
            root.as_path(),
            ProviderUpdate {
                config: config.clone(),
                secrets: Default::default(),
                clear_credentials: false,
            },
        )
        .unwrap();
        assert!(view.providers[0].has_credentials);
        let encoded = serde_json::to_string(&view).unwrap();
        assert!(!encoded.contains("test-secret"));
        assert!(!encoded.contains("\"secrets\""));
        assert_eq!(view.providers[0].credential_hints.api_key.as_deref(), Some("te…et"));
        let cleared = save_provider(
            root.as_path(),
            ProviderUpdate {
                config,
                secrets: Default::default(),
                clear_credentials: true,
            },
        )
        .unwrap();
        assert!(cleared.providers[0].credential_hints.api_key.is_none());
        assert!(!load(root.as_path()).unwrap().providers[0]
            .secrets
            .api_key
            .contains("test-secret"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(root.as_path().join("credentials.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }
    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_credential_files() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let target = root.as_path().join("elsewhere");
        fs::write(&target, b"{}").unwrap();
        symlink(&target, root.as_path().join("credentials.json")).unwrap();
        assert!(load(root.as_path()).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"{}");
    }
}
