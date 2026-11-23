//! Credential isolation and filesystem boundaries, using synthetic local credentials only.
use super::{credentials, types::*};
use std::{fs, path::PathBuf};

fn private_root() -> (tempfile::TempDir, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    // macOS exposes its temporary root through /var, which is itself a symlink.
    let root = directory.path().canonicalize().unwrap().join("cloud-asr");
    (directory, root)
}

fn oss() -> StorageConfig {
    StorageConfig {
        kind: StorageKind::Oss,
        region: "cn-beijing".into(),
        endpoint: "https://oss-cn-beijing.aliyuncs.com".into(),
        bucket: "app-test-audio".into(),
        prefix: "vibe-cloud-asr/".into(),
    }
}

fn storage_update(config: StorageConfig, secrets: StorageSecrets) -> StorageUpdate {
    StorageUpdate {
        config: Some(config),
        secrets,
        clear_credentials: false,
        clear_security_token: false,
    }
}

fn seed_storage(root: &std::path::Path) {
    credentials::save_storage(
        root,
        storage_update(
            oss(),
            StorageSecrets {
                access_key_id: "synthetic-access-id".into(),
                access_key_secret: "synthetic-access-secret".into(),
                security_token: "synthetic-session-token".into(),
            },
        ),
    )
    .unwrap();
}

#[test]
fn changing_storage_account_boundaries_never_reuses_previous_credentials() {
    let mut other_bucket = oss();
    other_bucket.bucket = "other-test-audio".into();
    let mut other_region = oss();
    other_region.region = "cn-hangzhou".into();
    other_region.endpoint = "https://oss-cn-hangzhou.aliyuncs.com".into();
    let tos = StorageConfig {
        kind: StorageKind::Tos,
        region: "cn-beijing".into(),
        endpoint: "https://tos-cn-beijing.volces.com".into(),
        ..oss()
    };
    for config in [other_bucket, other_region, tos] {
        let (_directory, root) = private_root();
        seed_storage(&root);
        let view = credentials::save_storage(&root, storage_update(config.clone(), StorageSecrets::default())).unwrap();
        assert!(!view.storage.has_credentials);
        assert!(!view.storage.has_security_token);
        assert_eq!(
            serde_json::to_value(&view.storage.credential_hints).unwrap(),
            serde_json::json!({})
        );
        let entry = credentials::load(&root).unwrap().storage.unwrap();
        assert_eq!(entry.config, config);
        assert!(entry.secrets.access_key_id.is_empty());
        assert!(entry.secrets.access_key_secret.is_empty());
        assert!(entry.secrets.security_token.is_empty());
    }
}

#[test]
fn changing_only_storage_prefix_preserves_credentials_and_explicit_token_clear_is_scoped() {
    let (_directory, root) = private_root();
    seed_storage(&root);
    let mut config = oss();
    config.prefix = "vibe-cloud-asr/recordings/".into();
    let view = credentials::save_storage(&root, storage_update(config.clone(), StorageSecrets::default())).unwrap();
    assert!(view.storage.has_credentials);
    assert!(view.storage.has_security_token);
    assert_eq!(view.storage.credential_hints.access_key_id.as_deref(), Some("synt…s-id"));
    assert_eq!(view.storage.credential_hints.access_key_secret.as_deref(), Some("synt…cret"));
    assert_eq!(view.storage.credential_hints.security_token.as_deref(), Some("synt…oken"));
    let mut update = storage_update(config, StorageSecrets::default());
    update.clear_security_token = true;
    let view = credentials::save_storage(&root, update).unwrap();
    assert!(view.storage.has_credentials);
    assert!(!view.storage.has_security_token);
    assert_eq!(view.storage.credential_hints.access_key_id.as_deref(), Some("synt…s-id"));
    assert_eq!(view.storage.credential_hints.access_key_secret.as_deref(), Some("synt…cret"));
    assert!(view.storage.credential_hints.security_token.is_none());
    let secrets = credentials::load(&root).unwrap().storage.unwrap().secrets;
    assert_eq!(secrets.access_key_id, "synthetic-access-id");
    assert_eq!(secrets.access_key_secret, "synthetic-access-secret");
    assert!(secrets.security_token.is_empty());
}

#[test]
fn provider_updates_and_clears_are_isolated_from_other_providers_and_storage() {
    let (_directory, root) = private_root();
    seed_storage(&root);
    credentials::save_provider(
        &root,
        ProviderUpdate {
            config: ProviderConfig::default_for(ProviderId::Aliyun),
            secrets: ProviderSecrets {
                api_key: "synthetic-aliyun-key".into(),
                ..Default::default()
            },
            clear_credentials: false,
        },
    )
    .unwrap();
    credentials::save_provider(
        &root,
        ProviderUpdate {
            config: ProviderConfig::default_for(ProviderId::Tencent),
            secrets: ProviderSecrets {
                secret_id: "synthetic-tencent-id".into(),
                secret_key: "synthetic-tencent-key".into(),
                ..Default::default()
            },
            clear_credentials: false,
        },
    )
    .unwrap();
    let view = credentials::save_provider(
        &root,
        ProviderUpdate {
            config: ProviderConfig::default_for(ProviderId::Aliyun),
            secrets: ProviderSecrets::default(),
            clear_credentials: true,
        },
    )
    .unwrap();
    let present = |provider| {
        view.providers
            .iter()
            .find(|entry| entry.config.provider == provider)
            .unwrap()
            .has_credentials
    };
    assert!(!present(ProviderId::Aliyun));
    assert!(present(ProviderId::Tencent));
    assert!(view.storage.has_credentials);
    let public = serde_json::to_value(&view).unwrap();
    assert_eq!(public["providers"][0]["credentialHints"], serde_json::json!({}));
    assert_eq!(
        public["providers"][2]["credentialHints"],
        serde_json::json!({ "secretId": "synt…t-id", "secretKey": "synt…-key" })
    );
    let loaded = credentials::load(&root).unwrap();
    let tencent = loaded
        .providers
        .iter()
        .find(|entry| entry.config.provider == ProviderId::Tencent)
        .unwrap();
    assert_eq!(tencent.secrets.secret_id, "synthetic-tencent-id");
    assert_eq!(tencent.secrets.secret_key, "synthetic-tencent-key");
    assert!(loaded
        .providers
        .iter()
        .find(|entry| entry.config.provider == ProviderId::Aliyun)
        .unwrap()
        .secrets
        .api_key
        .is_empty());
    assert_eq!(loaded.storage.unwrap().secrets.access_key_secret, "synthetic-access-secret");
}

#[test]
fn public_hints_include_only_applicable_provider_fields_and_never_full_secrets() {
    let configuration = CloudConfiguration {
        providers: ProviderId::ALL
            .into_iter()
            .map(|provider| {
                let mut config = ProviderConfig::default_for(provider);
                config.app_id = if provider == ProviderId::Iflytek {
                    "test-app".into()
                } else {
                    String::new()
                };
                ProviderEntry {
                    config,
                    secrets: ProviderSecrets {
                        api_key: "synthetic-api-key".into(),
                        secret_id: "synthetic-secret-id".into(),
                        secret_key: "synthetic-secret-key".into(),
                        api_secret: "synthetic-api-secret".into(),
                    },
                }
            })
            .collect(),
        storage: Some(StorageEntry {
            config: oss(),
            secrets: StorageSecrets {
                access_key_id: "synthetic-access-id".into(),
                access_key_secret: "synthetic-access-secret".into(),
                security_token: "synthetic-session-token".into(),
            },
        }),
    };
    let public = serde_json::to_value(credentials::view(&configuration)).unwrap();
    assert_eq!(
        public["providers"][0]["credentialHints"],
        serde_json::json!({ "apiKey": "synt…-key" })
    );
    assert_eq!(
        public["providers"][1]["credentialHints"],
        serde_json::json!({ "apiKey": "synt…-key" })
    );
    assert_eq!(
        public["providers"][2]["credentialHints"],
        serde_json::json!({ "secretId": "synt…t-id", "secretKey": "synt…-key" })
    );
    assert_eq!(
        public["providers"][3]["credentialHints"],
        serde_json::json!({ "apiKey": "synt…-key", "apiSecret": "synt…cret" })
    );
    assert_eq!(
        public["storage"]["credentialHints"],
        serde_json::json!({ "accessKeyId": "synt…s-id", "accessKeySecret": "synt…cret", "securityToken": "synt…oken" })
    );
    let encoded = public.to_string();
    assert!(!encoded.contains("synthetic"));
    assert!(!encoded.contains("\"secrets\""));
    let empty = serde_json::to_value(credentials::view(&CloudConfiguration::default())).unwrap();
    for provider in empty["providers"].as_array().unwrap() {
        assert_eq!(provider["credentialHints"], serde_json::json!({}));
    }
    assert_eq!(empty["storage"]["credentialHints"], serde_json::json!({}));
}

#[test]
fn provider_replacement_returns_fresh_hints_and_blank_fields_keep_saved_values() {
    let (_directory, root) = private_root();
    let config = ProviderConfig::default_for(ProviderId::Tencent);
    credentials::save_provider(
        &root,
        ProviderUpdate {
            config: config.clone(),
            secrets: ProviderSecrets {
                secret_id: "synthetic-secret-id".into(),
                secret_key: "old-synthetic-key".into(),
                ..Default::default()
            },
            clear_credentials: false,
        },
    )
    .unwrap();
    let view = credentials::save_provider(
        &root,
        ProviderUpdate {
            config,
            secrets: ProviderSecrets {
                secret_key: "new-synthetic-key".into(),
                ..Default::default()
            },
            clear_credentials: false,
        },
    )
    .unwrap();
    let tencent = view
        .providers
        .iter()
        .find(|entry| entry.config.provider == ProviderId::Tencent)
        .unwrap();
    assert_eq!(tencent.credential_hints.secret_id.as_deref(), Some("synt…t-id"));
    assert_eq!(tencent.credential_hints.secret_key.as_deref(), Some("new-…-key"));
    let loaded = credentials::load(&root).unwrap();
    assert_eq!(loaded.providers[0].secrets.secret_id, "synthetic-secret-id");
    assert_eq!(loaded.providers[0].secrets.secret_key, "new-synthetic-key");
}

#[test]
fn changing_bailian_file_model_preserves_the_existing_api_key_and_storage() {
    let (_directory, root) = private_root();
    seed_storage(&root);
    let mut config = ProviderConfig::default_for(ProviderId::Aliyun);
    assert_eq!(config.model, "paraformer-v2");
    credentials::save_provider(
        &root,
        ProviderUpdate {
            config: config.clone(),
            secrets: ProviderSecrets {
                api_key: "synthetic-bailian-key".into(),
                ..Default::default()
            },
            clear_credentials: false,
        },
    )
    .unwrap();
    for model in ["qwen-audio-3.1-asr-flash-filetrans", "paraformer-v2", "paraformer-v1"] {
        config.model = model.into();
        let view = credentials::save_provider(
            &root,
            ProviderUpdate {
                config: config.clone(),
                secrets: ProviderSecrets::default(),
                clear_credentials: false,
            },
        )
        .unwrap();
        let entry = view
            .providers
            .iter()
            .find(|entry| entry.config.provider == ProviderId::Aliyun)
            .unwrap();
        assert_eq!(entry.config, config);
        assert!(entry.has_credentials);
        assert!(view.storage.has_credentials);
        let saved = credentials::load(&root).unwrap();
        assert_eq!(saved.providers.len(), 1);
        assert_eq!(saved.providers[0].config.model, model);
        assert_eq!(saved.providers[0].secrets.api_key, "synthetic-bailian-key");
        assert_eq!(saved.storage.unwrap().secrets.access_key_secret, "synthetic-access-secret");
    }
}

#[test]
fn bailian_model_support_is_explicit_and_still_limited_to_beijing() {
    let mut config = ProviderConfig::default_for(ProviderId::Aliyun);
    config.model = "qwen-audio-3.1-asr-flash-filetrans".into();
    for region in ["cn-beijing", ""] {
        config.region = region.into();
        assert!(credentials::validate_provider(&config).is_ok());
    }
    for region in ["cn-hangzhou", "ap-southeast-1"] {
        config.region = region.into();
        assert_eq!(
            credentials::validate_provider(&config).unwrap_err().code,
            "cloud_invalid_config"
        );
    }
    config.region = "cn-beijing".into();
    for model in [
        "qwen-audio-3.1-asr-flash",
        "qwen-audio-3.1-asr-flash-filetrans-unknown",
        "qwen3-asr-flash-filetrans",
    ] {
        config.model = model.into();
        assert_eq!(
            credentials::validate_provider(&config).unwrap_err().code,
            "cloud_invalid_config"
        );
    }
}

#[test]
fn clearing_or_removing_storage_erases_every_hint() {
    let (_directory, root) = private_root();
    seed_storage(&root);
    let mut update = storage_update(oss(), StorageSecrets::default());
    update.clear_credentials = true;
    let cleared = credentials::save_storage(&root, update).unwrap();
    assert_eq!(
        serde_json::to_value(cleared.storage.credential_hints).unwrap(),
        serde_json::json!({})
    );
    seed_storage(&root);
    let removed = credentials::save_storage(
        &root,
        StorageUpdate {
            config: None,
            secrets: StorageSecrets::default(),
            clear_credentials: false,
            clear_security_token: false,
        },
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(removed.storage.credential_hints).unwrap(),
        serde_json::json!({})
    );
    assert!(removed.storage.config.is_none());
}

#[test]
fn private_reads_reject_oversized_files_and_directory_targets() {
    let (_directory, root) = private_root();
    credentials::private_directory(&root).unwrap();
    let path = root.join("oversized.json");
    fs::write(&path, b"12345").unwrap();
    assert_eq!(credentials::read_private(&path, 4).unwrap_err().code, "cloud_credentials_io");
    assert_eq!(
        credentials::read_private(&root, 1024).unwrap_err().code,
        "cloud_credentials_io"
    );
    assert!(credentials::read_private(&root.join("missing.json"), 1024).unwrap().is_none());
}

#[cfg(unix)]
#[test]
fn private_storage_uses_owner_only_permissions_and_rejects_symlink_paths() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let (_directory, root) = private_root();
    seed_storage(&root);
    let file = root.join("credentials.json");
    assert_eq!(fs::metadata(&root).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);

    let target = root.parent().unwrap().join("untouched.json");
    fs::write(&target, b"synthetic-do-not-modify").unwrap();
    fs::remove_file(&file).unwrap();
    symlink(&target, &file).unwrap();
    assert_eq!(
        credentials::read_private(&file, 1024).unwrap_err().code,
        "cloud_credentials_io"
    );
    assert!(credentials::save_storage(&root, storage_update(oss(), StorageSecrets::default())).is_err());
    assert_eq!(fs::read(&target).unwrap(), b"synthetic-do-not-modify");

    let directory_link = root.parent().unwrap().join("linked-root");
    symlink(&root, &directory_link).unwrap();
    assert!(credentials::private_directory(&directory_link.join("child")).is_err());
    assert!(!root.join("child").exists());
}
