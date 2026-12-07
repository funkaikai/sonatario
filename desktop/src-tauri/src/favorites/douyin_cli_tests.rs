use super::*;
use serde_json::json;

#[test]
fn pending_authorization_keeps_the_official_confirmation_interval() {
    let before = Instant::now();
    let after = next_check(&json!({"retry_after_seconds": 7})).unwrap().unwrap();
    assert!(after >= before + Duration::from_secs(7));
    assert!(next_check(&json!({})).unwrap().is_none());
    assert!(next_check(&json!({"retry_after_seconds": -1})).is_err());
}

#[test]
fn authorization_uses_stable_identity_and_only_requires_the_favorites_scope() {
    let valid = json!({"logged_in":true, "open_id":"demo", "missing_scopes":[]});
    let key = account(valid).unwrap().unwrap();
    assert_eq!(key.len(), 32);
    assert!(key.bytes().all(|b| b.is_ascii_hexdigit()));
    let omit_empty_scopes = json!({"logged_in":true, "open_id":"demo"});
    assert_eq!(account(omit_empty_scopes).unwrap().unwrap(), key);
    let can_refresh = json!({"logged_in":false, "open_id":"demo", "token_expired":true, "missing_scopes":["user_info"]});
    assert_eq!(account(can_refresh).unwrap().unwrap(), key);
    let other = json!({"logged_in":true, "open_id":"other", "missing_scopes":[]});
    assert_ne!(account(other).unwrap().unwrap(), key);
    assert!(account(json!({"logged_in":false, "credential_status":"missing"}))
        .unwrap()
        .is_none());
    assert!(account(json!({"logged_in":true,"missing_scopes":[]})).is_err());
    assert!(account(json!({"logged_in":true,"open_id":"demo","missing_scopes":[REQUIRED_SCOPE]})).is_err());
    assert!(account(json!({"logged_in":true,"open_id":"demo","reauthorization_reason":"scope_metadata_missing"})).is_err());
}

#[test]
fn credentials_and_business_error_payloads_stay_native() {
    let error = decode(
        json!({"ok":false,"error":{"code":"AUTH_REQUIRED","message":"test-secret"}}),
        false,
    )
    .unwrap_err();
    assert!(error.to_string().contains("授权失效"));
    assert!(!error.to_string().contains("test-secret"));
    let device = decode(json!({"ok":false,"error":{"code":"AUTH_DEVICE_UNAVAILABLE"}}), false).unwrap_err();
    assert!(device.to_string().contains("设备的联网校验（AUTH_DEVICE_UNAVAILABLE）"));
    let business = json!({"ok":true,"data":{"err_no":23,"err_msg":"test-secret","data":{"Items":[]}}});
    assert!(decode(business, true).is_err());
    assert!(decode(json!({"ok":true,"data":{"Items":[]}}), false).is_err());
}

#[test]
fn only_accepts_a_bounded_png_in_the_private_temp_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let qr = root.join("challenge.png");
    fs::write(&qr, b"\x89PNG\r\n\x1a\nfixture").unwrap();
    assert!(qr_png(&root, &qr).unwrap().starts_with("data:image/png;base64,"));
    let other = tempfile::tempdir().unwrap();
    assert!(qr_png(other.path(), &qr).is_err());
    #[cfg(unix)]
    {
        let link = root.join("link.png");
        std::os::unix::fs::symlink(&qr, &link).unwrap();
        assert!(qr_png(&root, &link).is_err());
    }
    fs::write(&qr, b"not a png").unwrap();
    assert!(qr_png(&root, &qr).is_err());
    fs::write(&qr, vec![0; 256 * 1024 + 1]).unwrap();
    assert!(qr_png(&root, &qr).is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn subprocess_uses_isolated_credentials_and_the_exact_microsecond_cursor() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let cli = Cli {
        executable: root.join("cli"),
        home: root.join("home"),
        config: root.join("config"),
        auth: root.join("auth"),
        temporary: root.join("tmp"),
        proxy: None,
    };
    for dir in [&cli.home, &cli.config, &cli.auth, &cli.temporary] {
        fs::create_dir(dir).unwrap();
    }
    let script = r#"#!/bin/sh
set -eu
test -d "$DOUYIN_OPEN_CLI_AUTH_DIR"
test -d "$DOUYIN_OPEN_CLI_CONFIG_DIR"
test -d "$TMPDIR"
test "$TMPDIR" = "$TEMP"
test "$TMPDIR" = "$TMP"
test "$PWD" = "$HOME"
test "$USERPROFILE" = "$HOME"
test "$DOUYIN_OPEN_CLI_SKILLS_DIR" = "$HOME/.agents/skills"
test "$XDG_CONFIG_HOME" = "$HOME/.config"
test -z "${https_proxy:-}${HTTPS_PROXY:-}"
echo "$*" >> "$DOUYIN_OPEN_CLI_CONFIG_DIR/calls"
case "$*" in
    'auth status') echo '{"ok":true,"data":{"logged_in":true,"open_id":"demo","missing_scopes":[]}}' ;;
    'user favorites --count 30') echo '{"ok":true,"data":{"err_no":0,"data":{"Items":[{"ItemInfo":{"BaseInfo":{"Id":"7000000000000000001","ItemTitle":"A"}}}],"HasMore":true,"Cursor":"1760000123456789"}}}' ;;
    'user favorites --count 30 --max-time 1760000123456789') echo '{"ok":true,"data":{"Items":[{"ItemInfo":{"BaseInfo":{"Id":7000000000000000002,"ItemTitle":"B"}}}],"HasMore":false}}' ;;
    *) exit 1 ;;
esac
"#;
    fs::write(&cli.executable, script).unwrap();
    fs::set_permissions(&cli.executable, fs::Permissions::from_mode(0o700)).unwrap();
    let key = account(json!({"logged_in":true, "open_id":"demo","missing_scopes":[]}))
        .unwrap()
        .unwrap();
    let items = super::super::douyin::read_collection(&cli, &key).await.unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].title, "A");
    assert_eq!(items[1].url, "https://www.douyin.com/video/7000000000000000002");
    assert_eq!(
        fs::read_to_string(cli.config.join("calls")).unwrap(),
        "auth status\nuser favorites --count 30\nuser favorites --count 30 --max-time 1760000123456789\nauth status\n"
    );
    assert!(cli.verify("wrong-account").await.is_err());
}

#[test]
fn bundled_install_repairs_an_old_or_modified_copy_and_reuses_matching_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let old = douyin_cli_path::install(dir.path(), b"old binary").unwrap();
    let file = douyin_cli_path::install(dir.path(), b"new binary").unwrap();
    assert_eq!(file, old);
    assert_eq!(fs::read(&file).unwrap(), b"new binary");
    let timestamp = fs::metadata(&file).unwrap().modified().unwrap();
    assert_eq!(file, douyin_cli_path::install(dir.path(), b"new binary").unwrap());
    assert_eq!(timestamp, fs::metadata(&file).unwrap().modified().unwrap());
}

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "Explicit smoke: asks Douyin to generate a QR code in an isolated, unsigned-in profile"]
async fn official_bundled_binary_produces_login_qr_without_a_global_install() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap().join("favorites-auth/douyin-cli");
    let bin = root.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let cli = Cli {
        executable: douyin_cli_path::install_for_smoke(&bin).unwrap(),
        home: root.join("home"),
        config: root.join("config"),
        auth: root.join("credentials"),
        temporary: root.join("temp"),
        proxy: std::env::var("VIBE_MEDIA_TEST_PROXY").ok(),
    };
    for dir in [&cli.home, &cli.config, &cli.auth, &cli.temporary] {
        fs::create_dir(dir).unwrap();
    }
    let version = cli.command(&["--version"]).env("PATH", "").output().await.unwrap();
    assert!(version.status.success());
    assert!(String::from_utf8_lossy(&version.stdout).contains("douyin-open-cli version"));
    assert_eq!(cli.account().await.unwrap(), None);
    let query = cli.run(&["user", "favorites", "--count", "1", "--dry-run"]).await.unwrap();
    assert_eq!(query["submitted"], false);
    let pending = cli.run(&["auth", "login", "--begin"]).await.unwrap();
    assert_eq!(pending["status"], "pending");
    let qr = pending["qr_image_path"].as_str().unwrap();
    assert!(qr_png(&cli.temporary, Path::new(qr))
        .unwrap()
        .starts_with("data:image/png;base64,"));
}
