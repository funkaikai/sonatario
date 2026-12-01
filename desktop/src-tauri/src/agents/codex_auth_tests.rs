use super::*;

fn installation() -> (tempfile::TempDir, PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    // macOS temp roots may be reported through /var -> /private/var.
    let root = directory.path().canonicalize().unwrap().join("agents/codex");
    fs::create_dir_all(root.join("bin")).unwrap();
    fs::write(root.join("bin/codex"), "test installation").unwrap();
    (directory, root)
}

#[test]
fn url_validation_limits_credentials_and_insecure_endpoints() {
    for input in [
        "https://provider.example/v1?key=private",
        "https://user:password@provider.example/v1",
        "https://provider.example/v1#private",
        "http://provider.example/v1",
        "file:///tmp/provider",
        "https://provider.example/\nsecret",
        "",
    ] {
        let failure = normalize_base_url(input).unwrap_err();
        assert_eq!(failure.code, "invalid_base_url");
        assert!(!failure.message.contains("password"));
        assert!(!failure.message.contains("private"));
    }
    assert!(normalize_base_url(&format!("https://example.com/{}", "a".repeat(2048))).is_err());
    assert_eq!(
        normalize_base_url(" https://provider.example/v1/ ").unwrap(),
        "https://provider.example/v1"
    );
    for input in ["http://localhost:8080/v1", "http://127.0.0.1:8080/v1", "http://[::1]:8080/v1"] {
        assert_eq!(normalize_base_url(input).unwrap(), input);
    }
}

#[test]
fn saved_api_key_is_private_and_never_returned() {
    let (_directory, root) = installation();
    let settings = save_at(&root, "https://provider.example/v1", Some("synthetic-test-secret")).unwrap();
    let response = serde_json::to_string(&settings).unwrap();
    assert!(settings.available);
    assert!(settings.has_api_key);
    assert!(!response.contains("synthetic-test-secret"));
    assert!(!response.contains("OPENAI_API_KEY"));
    let auth: Value = serde_json::from_str(&fs::read_to_string(root.join("home/auth.json")).unwrap()).unwrap();
    assert_eq!(auth, json!({"auth_mode":"apikey", "OPENAI_API_KEY":"synthetic-test-secret"}));
    let config = config_document(&root).unwrap();
    assert_eq!(config["forced_login_method"].as_str(), Some("api"));
    assert_eq!(config["cli_auth_credentials_store"].as_str(), Some("file"));
    assert_eq!(config["model_provider"].as_str(), Some("vibe_api"));
    assert_eq!(config["model_providers"]["vibe_api"]["wire_api"].as_str(), Some("responses"));
    assert_eq!(
        config["model_providers"]["vibe_api"]["requires_openai_auth"].as_bool(),
        Some(true)
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for (path, expected) in [
            (root.clone(), 0o700),
            (root.join("home"), 0o700),
            (root.join("home/auth.json"), 0o600),
            (root.join("home/config.toml"), 0o600),
        ] {
            assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o777, expected);
        }
    }
}

#[test]
fn editing_url_retains_key_and_unrelated_codex_configuration() {
    let (_directory, root) = installation();
    fs::create_dir(root.join("home")).unwrap();
    fs::write(root.join("home/config.toml"), "# custom preference\nmodel = 'my-model'\n[mcp_servers.local]\ncommand = 'test-command'\n[model_providers.other]\nbase_url = 'https://other.example/v1'\n").unwrap();
    save_at(&root, DEFAULT_BASE_URL, Some("synthetic-test-key")).unwrap();
    let original_auth = fs::read(root.join("home/auth.json")).unwrap();
    save_at(&root, "http://127.0.0.1:8080/v1", None).unwrap();
    assert_eq!(fs::read(root.join("home/auth.json")).unwrap(), original_auth);
    let config = config_document(&root).unwrap();
    assert_eq!(config["model"].as_str(), Some("my-model"));
    assert_eq!(config["mcp_servers"]["local"]["command"].as_str(), Some("test-command"));
    assert_eq!(
        config["model_providers"]["other"]["base_url"].as_str(),
        Some("https://other.example/v1")
    );
    assert!(config.to_string().contains("# custom preference"));
}

#[test]
fn missing_key_or_account_credentials_require_explicit_api_key() {
    let (_directory, root) = installation();
    assert_eq!(save_at(&root, DEFAULT_BASE_URL, None).err().unwrap().code, "api_key_required");
    fs::create_dir(root.join("home")).unwrap();
    fs::write(
        root.join("home/auth.json"),
        r#"{"auth_mode":"chatgpt","tokens":{"access_token":"test-account-secret"}}"#,
    )
    .unwrap();
    let status = settings_at(&root).unwrap();
    assert!(!status.has_api_key);
    assert_eq!(
        save_at(&root, DEFAULT_BASE_URL, Some("")).err().unwrap().code,
        "api_key_required"
    );
    save_at(&root, DEFAULT_BASE_URL, Some("new-api-test-key")).unwrap();
    assert!(!fs::read_to_string(root.join("home/auth.json"))
        .unwrap()
        .contains("test-account-secret"));
}

#[test]
fn inline_provider_tables_remain_valid_when_adding_vibe_provider() {
    let (_directory, root) = installation();
    fs::create_dir(root.join("home")).unwrap();
    fs::write(
        root.join("home/config.toml"),
        "model_providers = { other = { base_url = 'https://other.example/v1' } }\n",
    )
    .unwrap();
    save_at(&root, DEFAULT_BASE_URL, Some("test-inline-key")).unwrap();
    let config = config_document(&root).unwrap();
    assert_eq!(
        config["model_providers"]["other"]["base_url"].as_str(),
        Some("https://other.example/v1")
    );
    assert_eq!(
        config["model_providers"]["vibe_api"]["base_url"].as_str(),
        Some(DEFAULT_BASE_URL)
    );
}

#[test]
fn invalid_input_does_not_replace_existing_key_or_config() {
    let (_directory, root) = installation();
    save_at(&root, DEFAULT_BASE_URL, Some("original-test-key")).unwrap();
    let original_auth = fs::read(root.join("home/auth.json")).unwrap();
    let original_config = fs::read(root.join("home/config.toml")).unwrap();
    for key in ["test key", "test\nkey", "test\0key"] {
        let failure = save_at(&root, DEFAULT_BASE_URL, Some(key)).err().unwrap();
        assert_eq!(failure.code, "invalid_api_key");
        assert!(!failure.message.contains(key));
    }
    assert!(save_at(&root, "https://example.com/?key=secret", Some("new-test-key")).is_err());
    assert_eq!(fs::read(root.join("home/auth.json")).unwrap(), original_auth);
    assert_eq!(fs::read(root.join("home/config.toml")).unwrap(), original_config);
}

#[test]
fn missing_installation_reports_status_without_creating_any_files() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap().join("missing");
    let settings = settings_at(&root).unwrap();
    assert!(!settings.available);
    assert!(!settings.has_api_key);
    assert_eq!(settings.base_url, DEFAULT_BASE_URL);
    assert!(!root.exists());
    assert_eq!(
        save_at(&root, DEFAULT_BASE_URL, Some("test-key")).err().unwrap().code,
        "private_codex_missing"
    );
    assert!(!root.exists());
}

#[test]
fn malformed_config_and_oversized_credentials_fail_without_disclosing_contents() {
    let (_directory, root) = installation();
    fs::create_dir(root.join("home")).unwrap();
    fs::write(root.join("home/config.toml"), "secret parse failure [").unwrap();
    let failure = save_at(&root, DEFAULT_BASE_URL, Some("new-test-key")).err().unwrap();
    assert!(!failure.message.contains("secret parse failure"));
    assert!(!root.join("home/auth.json").exists());
    fs::write(root.join("home/config.toml"), "").unwrap();
    fs::write(root.join("home/auth.json"), "a".repeat(MAX_AUTH_BYTES as usize + 1)).unwrap();
    assert!(settings_at(&root).is_err());
    assert!(save_at(&root, DEFAULT_BASE_URL, Some("new-test-key")).is_err());
}

#[cfg(unix)]
#[test]
fn links_and_directory_substitutions_cannot_escape_private_installation() {
    use std::os::unix::fs::symlink;
    let (_directory, root) = installation();
    let outside = tempfile::tempdir().unwrap();
    symlink(outside.path(), root.join("home")).unwrap();
    assert!(settings_at(&root).is_err());
    assert!(save_at(&root, DEFAULT_BASE_URL, Some("test-key")).is_err());
    assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
    fs::remove_file(root.join("home")).unwrap();
    fs::create_dir(root.join("home")).unwrap();
    fs::write(outside.path().join("auth.json"), "original outside content").unwrap();
    symlink(outside.path().join("auth.json"), root.join("home/auth.json")).unwrap();
    assert!(settings_at(&root).is_err());
    assert!(save_at(&root, DEFAULT_BASE_URL, Some("test-key")).is_err());
    assert_eq!(
        fs::read_to_string(outside.path().join("auth.json")).unwrap(),
        "original outside content"
    );
}
