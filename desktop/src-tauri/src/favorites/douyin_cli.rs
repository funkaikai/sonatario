//! Official CLI subprocess and app-scoped authorization. Raw CLI output stays native.
use super::{douyin_cli_path, storage, types::AuthStatus, types::Platform};
use base64::{engine::general_purpose::STANDARD, Engine};
use eyre::{bail, eyre, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};
use tauri::AppHandle;
use tokio::{io::AsyncReadExt, process::Command, sync::Mutex};

// The CLI stores one pending login per credential directory. Serialize all access,
// and carry its next allowed confirmation time across separate UI invocations.
pub(super) static ACCESS: Mutex<Option<Instant>> = Mutex::const_new(None);
const BINDING: &str = "douyin-cli-account.json";
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;
const REQUIRED_SCOPE: &str = "user.video.engagement.records";

pub(super) struct Cli {
    executable: PathBuf,
    home: PathBuf,
    config: PathBuf,
    auth: PathBuf,
    temporary: PathBuf,
    proxy: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginChallenge {
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub qr_image_data_url: Option<String>,
}

fn invalid() -> eyre::Report {
    eyre!("抖音官方 CLI 返回格式异常，请检查 CLI 版本后重试。")
}

impl Cli {
    pub fn new(app: &AppHandle) -> Result<Self> {
        Ok(Self {
            executable: douyin_cli_path::executable(app)?,
            home: storage::private_cli_directory(app, "home")?,
            config: storage::private_cli_directory(app, "config")?,
            auth: storage::private_cli_directory(app, "credentials")?,
            temporary: storage::private_cli_directory(app, "temp")?,
            proxy: crate::cmd::media_proxy::load(app)?.proxy_url()?,
        })
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(&self.executable);
        // Keep the official updater, device cache and optional Skill paths in this
        // profile. There is no global installer receipt for this embedded binary.
        for (key, _) in std::env::vars_os() {
            let key_name = key.to_string_lossy().to_ascii_lowercase();
            if key_name.starts_with("douyin_open_cli_") || key_name.ends_with("_proxy") {
                cmd.env_remove(key);
            }
        }
        cmd.args(args)
            .current_dir(&self.home)
            .env("HOME", &self.home)
            .env("USERPROFILE", &self.home)
            .env("APPDATA", self.home.join("roaming"))
            .env("LOCALAPPDATA", self.home.join("local"))
            .env("XDG_CONFIG_HOME", self.home.join(".config"))
            .env("XDG_CACHE_HOME", self.home.join(".cache"))
            .env("XDG_DATA_HOME", self.home.join(".local/share"))
            .env("XDG_STATE_HOME", self.home.join(".local/state"))
            .env("DOUYIN_OPEN_CLI_SKILLS_DIR", self.home.join(".agents/skills"))
            .env("DOUYIN_OPEN_CLI_CONFIG_DIR", &self.config)
            .env("DOUYIN_OPEN_CLI_AUTH_DIR", &self.auth)
            .env("TMPDIR", &self.temporary)
            .env("TMP", &self.temporary)
            .env("TEMP", &self.temporary)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if let Some(proxy) = &self.proxy {
            cmd.env("HTTP_PROXY", proxy).env("HTTPS_PROXY", proxy);
        }
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd
    }

    pub async fn run(&self, args: &[&str]) -> Result<Value> {
        let mut child = self
            .command(args)
            .spawn()
            .map_err(|_| eyre!("无法启动 Sonatario 内置的抖音 CLI，请检查本机执行权限。"))?;
        let mut stdout = child.stdout.take().ok_or_else(invalid)?.take(MAX_OUTPUT + 1);
        let future = async {
            let mut bytes = Vec::new();
            stdout.read_to_end(&mut bytes).await.map_err(|_| invalid())?;
            if bytes.len() as u64 > MAX_OUTPUT {
                bail!("抖音官方 CLI 返回内容超过读取上限。")
            }
            let exit = child.wait().await.map_err(|_| invalid())?;
            let response = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
            decode(response, exit.success())
        };
        tokio::time::timeout(Duration::from_secs(45), future)
            .await
            .map_err(|_| eyre!("抖音官方 CLI 请求超时，请检查网络后重试。"))?
    }

    pub async fn account(&self) -> Result<Option<String>> {
        account(self.run(&["auth", "status"]).await?)
    }

    pub async fn verify(&self, expected: &str) -> Result<()> {
        if self.account().await?.as_deref() != Some(expected) {
            bail!("抖音账号已变更或授权失效，请重新扫码连接。")
        }
        Ok(())
    }
}

fn decode(mut response: Value, success: bool) -> Result<Value> {
    if !success || response["ok"].as_bool() != Some(true) {
        return Err(match response.pointer("/error/code").and_then(Value::as_str) {
            Some("AUTH_REQUIRED") => eyre!("抖音授权失效，请重新扫码连接。"),
            Some("AUTH_DEVICE_UNAVAILABLE") => eyre!("抖音官方 CLI 未能完成这台设备的联网校验（AUTH_DEVICE_UNAVAILABLE）。请稍后重试。"),
            Some("AUTH_REFRESH_FAILED") => eyre!("抖音授权续期失败，请检查网络后重试。"),
            _ => eyre!("抖音官方 CLI 请求失败，请检查授权、网络或 CLI 版本后重试。"),
        });
    }
    let mut data = response.get_mut("data").ok_or_else(invalid)?.take();
    if let Some(code) = data.get("err_no") {
        if code.as_i64() != Some(0) {
            bail!("抖音服务拒绝本次请求，请检查网络或授权后重试。")
        }
        data = data.get_mut("data").ok_or_else(invalid)?.take();
    }
    Ok(data)
}

#[derive(Deserialize)]
struct CredentialStatus {
    logged_in: bool,
    open_id: Option<String>,
    #[serde(default)]
    token_expired: bool,
    reauthorization_reason: Option<String>,
    #[serde(default)]
    reauthorization_required: bool,
    missing_scopes: Option<Vec<String>>,
}

fn account(data: Value) -> Result<Option<String>> {
    let status: CredentialStatus = serde_json::from_value(data).map_err(|_| invalid())?;
    let can_refresh = status.token_expired || status.reauthorization_reason.as_deref() == Some("token_expired");
    if !status.logged_in && !can_refresh {
        return Ok(None);
    }
    let missing_scope = status
        .missing_scopes
        .as_ref()
        .is_some_and(|scopes| scopes.iter().any(|s| s == REQUIRED_SCOPE));
    let unconfirmed_scopes = status.missing_scopes.is_none() && status.reauthorization_required && !can_refresh;
    if status.reauthorization_reason.as_deref() == Some("scope_metadata_missing") || missing_scope || unconfirmed_scopes {
        bail!("当前抖音授权缺少收藏读取权限，请重新扫码连接。")
    }
    let id = status
        .open_id
        .filter(|id| !id.trim().is_empty() && id.len() <= 512 && !id.chars().any(char::is_control))
        .ok_or_else(|| eyre!("当前抖音凭据没有账号标识，请重新扫码连接。"))?;
    let mut digest = Sha256::new();
    digest.update(b"douyin-cli\0");
    digest.update(id.as_bytes());
    Ok(Some(format!("{:x}", digest.finalize())[..32].to_owned()))
}

pub fn binding(app: &AppHandle) -> Result<Option<String>> {
    storage::read_auth(app, BINDING)?
        .map(|bytes| {
            let key: String = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
            if key.len() != 32 || !key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(invalid());
            }
            Ok(key)
        })
        .transpose()
}

fn qr_png(root: &Path, path: &Path) -> Result<String> {
    const MAX: u64 = 256 * 1024;
    let failure = || eyre!("无法读取本次抖音登录二维码，请重新获取。");
    if !path.is_absolute()
        || path.extension().and_then(|ext| ext.to_str()) != Some("png")
        || !path.canonicalize().is_ok_and(|resolved| resolved.starts_with(root))
    {
        return Err(failure());
    }
    let meta = fs::symlink_metadata(path).map_err(|_| failure())?;
    if !meta.is_file() || meta.len() > MAX {
        return Err(failure());
    }
    let file = fs::File::open(path).map_err(|_| failure())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let opened = file.metadata().map_err(|_| failure())?;
        if meta.dev() != opened.dev() || meta.ino() != opened.ino() {
            return Err(failure());
        }
    }
    let mut bytes = Vec::new();
    file.take(MAX + 1).read_to_end(&mut bytes).map_err(|_| failure())?;
    if bytes.len() as u64 > MAX || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(failure());
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

fn confirm_account(app: &AppHandle, key: String) -> Result<AuthStatus> {
    storage::remove_auth(app, "douyin.json")?;
    storage::write_auth(app, BINDING, &serde_json::to_vec(&key)?)?;
    super::catalog::account_changed(app, Platform::Douyin, Some(&key))
        .map_err(|_| eyre!("已连接抖音，但无法更新本机收藏清单，请刷新。"))?;
    Ok(AuthStatus {
        platform: Platform::Douyin,
        connected: true,
        account_key: Some(key),
    })
}

fn next_check(data: &Value) -> Result<Option<Instant>> {
    let Some(seconds) = data.get("retry_after_seconds") else {
        return Ok(None);
    };
    let interval = Duration::from_secs(seconds.as_u64().ok_or_else(invalid)?);
    Instant::now().checked_add(interval).map(Some).ok_or_else(invalid)
}

pub async fn begin(app: &AppHandle) -> Result<LoginChallenge> {
    let mut check_at = ACCESS.lock().await;
    let cli = Cli::new(app)?;
    // A connected user can explicitly reauthorize a different account.
    let args: &[&str] = if binding(app)?.is_some() {
        &["auth", "login", "--begin", "--force"]
    } else {
        &["auth", "login", "--begin"]
    };
    let mut data = cli.run(args).await?;
    if data["status"] == "success" {
        // Only an incomplete credential is a reason to start a fresh authorization.
        let status = cli.run(&["auth", "status"]).await?;
        match account(status) {
            Ok(Some(key)) => {
                confirm_account(app, key)?;
                *check_at = None;
                return Ok(LoginChallenge {
                    connected: true,
                    qr_image_data_url: None,
                });
            }
            // The CLI may have reused a legacy ticket without account or scope metadata.
            _ => data = cli.run(&["auth", "login", "--begin", "--force"]).await?,
        }
    }
    if data["status"] != "pending" {
        return Err(invalid());
    }
    let path = data["qr_image_path"].as_str().ok_or_else(invalid)?;
    *check_at = next_check(&data)?;
    Ok(LoginChallenge {
        connected: false,
        qr_image_data_url: Some(qr_png(&cli.temporary, Path::new(path))?),
    })
}

pub async fn finish(app: &AppHandle) -> Result<AuthStatus> {
    let mut check_at = ACCESS.lock().await;
    if let Some(delay) = check_at.and_then(|at| at.checked_duration_since(Instant::now())) {
        bail!("请等待 {} 秒后再检查抖音授权。", delay.as_secs() + 1);
    }
    let cli = Cli::new(app)?;
    let data = cli.run(&["auth", "login", "--complete"]).await?;
    match data["status"].as_str() {
        Some("success") => {
            *check_at = None;
            confirm_account(app, cli.account().await?.ok_or_else(|| eyre!("抖音授权尚未完成。"))?)
        }
        Some("pending") => {
            *check_at = next_check(&data)?;
            bail!("抖音授权仍待确认，请在手机上确认后稍等片刻，再检查授权。")
        }
        _ => bail!("本次抖音授权未完成，请重新获取二维码。"),
    }
}

pub async fn disconnect(app: &AppHandle) -> Result<()> {
    let mut check_at = ACCESS.lock().await;
    let cli = Cli::new(app)?;
    cli.run(&["auth", "logout"]).await?;
    *check_at = None;
    storage::remove_auth(app, BINDING)?;
    storage::remove_auth(app, "douyin.json")?;
    super::catalog::account_changed(app, Platform::Douyin, None)
        .map_err(|_| eyre!("已断开抖音，但无法更新本机收藏清单，请刷新。"))
}

#[cfg(test)]
#[path = "douyin_cli_tests.rs"]
mod tests;
