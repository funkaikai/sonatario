//! App-owned Bilibili authorization. Cookie contents never cross IPC.
use super::CommandError;
use eyre::{eyre, Result};
use once_cell::sync::Lazy;
use serde::Serialize;
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;
use tokio::sync::oneshot;
use url::Url;

pub(super) const BILIBILI_AUTH_EXPIRED_MESSAGE: &str = "B 站登录态已过期，请在「设置 → B 站收藏」重新扫码登录或导入 Cookie 文件后重试。";

const MAX_IMPORT_BYTES: usize = 1024 * 1024;
const MAX_COOKIES: usize = 512;
static AUTH: Lazy<Mutex<AuthStore>> = Lazy::new(|| Mutex::new(AuthStore::default()));

#[derive(Clone, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BilibiliAuthStatus {
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    account_name: Option<String>,
}

// Intentionally no Debug/Serialize: neither errors nor IPC should include credentials.
pub(super) struct Cookie {
    pub(super) domain: String,
    pub(super) subdomains: bool,
    pub(super) path: String,
    pub(super) secure: bool,
    pub(super) expires: u64,
    pub(super) name: String,
    pub(super) value: String,
    pub(super) http_only: bool,
}

impl Cookie {
    pub(super) fn active(&self, now: u64) -> bool {
        self.expires == 0 || self.expires > now
    }

    fn login_cookie(&self) -> bool {
        self.name == "SESSDATA"
            && !self.value.is_empty()
            && self.path == "/"
            && (self.domain == "api.bilibili.com" || (self.domain == "bilibili.com" && self.subdomains))
    }

    pub(super) fn write_to(&self, target: &mut impl Write) -> std::io::Result<()> {
        writeln!(
            target,
            "{}{}{}\t{}\t{}\t{}\t{}\t{}\t{}",
            if self.http_only { "#HttpOnly_" } else { "" },
            if self.subdomains { "." } else { "" },
            self.domain,
            if self.subdomains { "TRUE" } else { "FALSE" },
            self.path,
            if self.secure { "TRUE" } else { "FALSE" },
            self.expires,
            self.name,
            self.value,
        )
    }
}

struct Credentials {
    version: u64,
    cookies: Vec<Cookie>,
    rejected: bool,
    account_name: Option<String>,
}

impl Credentials {
    fn status(&self, now: u64) -> BilibiliAuthStatus {
        let mut sessions = self
            .cookies
            .iter()
            .filter(|cookie| cookie.login_cookie() && cookie.active(now));
        let Some(first) = sessions.next() else {
            return BilibiliAuthStatus {
                state: "expired",
                expires_at: None,
                account_name: self.account_name.clone(),
            };
        };
        let expires = sessions.fold(first.expires, |expiry, cookie| expiry.min(cookie.expires));
        BilibiliAuthStatus {
            state: if self.rejected { "expired" } else { "ready" },
            expires_at: (expires != 0).then_some(expires),
            account_name: self.account_name.clone(),
        }
    }
}

#[derive(Default)]
struct AuthStore {
    revision: u64,
    credentials: Option<Credentials>,
    loaded: bool,
}

impl AuthStore {
    fn status(&self, now: u64) -> BilibiliAuthStatus {
        self.credentials
            .as_ref()
            .map(|credentials| credentials.status(now))
            .unwrap_or(BilibiliAuthStatus {
                state: "missing",
                expires_at: None,
                account_name: None,
            })
    }

    fn begin_import(&mut self) -> u64 {
        self.revision = self.revision.wrapping_add(1);
        self.revision
    }

    fn finish_import(
        &mut self,
        version: u64,
        cookies: Vec<Cookie>,
        now: u64,
    ) -> std::result::Result<BilibiliAuthStatus, CommandError> {
        if self.revision != version {
            return Err(auth_error("auth_changed", "登录态已发生变化，请重新导入。"));
        }
        self.credentials = Some(Credentials {
            version,
            cookies,
            rejected: false,
            account_name: None,
        });
        Ok(self.status(now))
    }

    fn clear(&mut self) -> BilibiliAuthStatus {
        self.begin_import();
        self.credentials = None;
        self.status(now())
    }

    fn commit_saved(
        &mut self,
        path: &Path,
        version: u64,
        cookies: Vec<Cookie>,
        account_name: Option<String>,
    ) -> std::result::Result<BilibiliAuthStatus, CommandError> {
        if self.revision != version {
            return Err(auth_error("auth_changed", "登录请求已取消或登录态已变化，请重新登录。"));
        }
        super::media_auth_storage::save(path, &cookies, account_name.as_deref())?;
        self.finish_import(version, cookies, now())?;
        if let Some(credentials) = self.credentials.as_mut() {
            credentials.account_name = account_name;
        }
        self.loaded = true;
        Ok(self.status(now()))
    }

    fn reject(&mut self, version: u64) {
        if let Some(credentials) = self.credentials.as_mut().filter(|credentials| credentials.version == version) {
            credentials.rejected = true;
        }
    }
}

pub(super) fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

pub(super) fn auth_error(code: &str, message: &str) -> CommandError {
    CommandError {
        code: code.into(),
        message: message.into(),
    }
}

fn unavailable() -> CommandError {
    auth_error("auth_unavailable", "B 站登录态暂不可用，请重新打开应用。")
}

fn invalid_file() -> CommandError {
    auth_error("invalid_cookie_file", "请选择有效的 Netscape Cookie 文件。")
}

fn bilibili_domain(domain: &str) -> bool {
    domain.len() <= 253
        && (domain == "bilibili.com" || domain.ends_with(".bilibili.com"))
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

pub(super) fn parse_cookies(bytes: &[u8], current_time: u64) -> std::result::Result<Vec<Cookie>, CommandError> {
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(auth_error(
            "cookie_file_too_large",
            "Cookie 文件超过 1 MB，请只导出 B 站的 Cookie。",
        ));
    }
    let text = std::str::from_utf8(bytes).map_err(|_| invalid_file())?;
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if !matches!(lines.next(), Some("# Netscape HTTP Cookie File" | "# HTTP Cookie File")) {
        return Err(invalid_file());
    }
    let mut cookies = Vec::new();
    let mut expired_login = false;
    for line in lines {
        let (http_only, line) = line.strip_prefix("#HttpOnly_").map_or((false, line), |line| (true, line));
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let fields: Vec<_> = line.split('\t').collect();
        let domain = fields[0].strip_prefix('.').unwrap_or(fields[0]).to_ascii_lowercase();
        // Never retain cookies for other sites, even if the user exported an entire browser.
        if !bilibili_domain(&domain) {
            continue;
        }
        if fields.len() != 7 || line.chars().any(|character| character.is_control() && character != '\t') {
            return Err(invalid_file());
        }
        let boolean = |value: &str| match value {
            "TRUE" => Ok(true),
            "FALSE" => Ok(false),
            _ => Err(invalid_file()),
        };
        let subdomains = boolean(fields[1])?;
        boolean(fields[3])?;
        let expires = fields[4].parse::<u64>().map_err(|_| invalid_file())?;
        if !fields[2].starts_with('/')
            || fields[5].is_empty()
            || !fields[5]
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte))
        {
            return Err(invalid_file());
        }
        let cookie = Cookie {
            domain,
            subdomains,
            path: fields[2].into(),
            // Never send imported credentials over plaintext, including downloader redirects.
            secure: true,
            expires,
            name: fields[5].into(),
            value: fields[6].into(),
            http_only,
        };
        if !cookie.active(current_time) {
            expired_login |= cookie.login_cookie();
            continue;
        }
        cookies.push(cookie);
        if cookies.len() > MAX_COOKIES {
            return Err(auth_error("too_many_cookies", "B 站 Cookie 数量过多，请重新导出。"));
        }
    }
    if !cookies.iter().any(Cookie::login_cookie) {
        return Err(if expired_login {
            auth_error("auth_expired", "B 站登录态已过期，请重新登录后导出 Cookie。")
        } else {
            auth_error(
                "auth_missing",
                "文件中未找到有效的 B 站 SESSDATA，请先登录 B 站再导出 Cookie。",
            )
        });
    }
    Ok(cookies)
}

fn read_cookies(path: &Path, current_time: u64) -> std::result::Result<Vec<Cookie>, CommandError> {
    let metadata = fs::symlink_metadata(path).map_err(|_| invalid_file())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(invalid_file());
    }
    let file = File::open(path).map_err(|_| invalid_file())?;
    let opened = file.metadata().map_err(|_| invalid_file())?;
    if !opened.is_file() {
        return Err(invalid_file());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.dev() != opened.dev() || metadata.ino() != opened.ino() {
            return Err(invalid_file());
        }
    }
    // A file may grow after metadata was read; always bound the actual read as well.
    let mut bytes = Vec::new();
    file.take((MAX_IMPORT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| invalid_file())?;
    parse_cookies(&bytes, current_time)
}

pub fn restore_saved_login(app: &AppHandle) -> std::result::Result<(), CommandError> {
    let mut auth = AUTH.lock().map_err(|_| unavailable())?;
    if !auth.loaded {
        if let Some((cookies, account_name)) = super::media_auth_storage::load(&super::media_auth_storage::path(app)?)? {
            let version = auth.begin_import();
            auth.credentials = Some(Credentials {
                version,
                cookies,
                rejected: false,
                account_name,
            });
        }
        auth.loaded = true;
    }
    Ok(())
}

pub(super) fn prepare_login(app: &AppHandle) -> std::result::Result<(), CommandError> {
    if restore_saved_login(app).is_err() {
        // An explicit new login may replace corrupt storage, while an automatic
        // restore must never silently treat unreadable credentials as logged out.
        AUTH.lock().map_err(|_| unavailable())?.loaded = true;
    }
    Ok(())
}

pub(super) fn begin_login() -> std::result::Result<u64, CommandError> {
    Ok(AUTH.lock().map_err(|_| unavailable())?.begin_import())
}

pub(super) fn check_login(version: u64) -> std::result::Result<(), CommandError> {
    if AUTH.lock().map_err(|_| unavailable())?.revision == version {
        Ok(())
    } else {
        Err(auth_error("auth_changed", "登录请求已取消或登录态已变化，请重新扫码。"))
    }
}

pub(super) fn cancel_login(version: u64) -> std::result::Result<(), CommandError> {
    let mut auth = AUTH.lock().map_err(|_| unavailable())?;
    if auth.revision == version {
        auth.begin_import();
    }
    Ok(())
}

pub(super) fn commit_login(
    app: &AppHandle,
    version: u64,
    cookies: Vec<Cookie>,
    account_name: String,
) -> std::result::Result<BilibiliAuthStatus, CommandError> {
    let mut auth = AUTH.lock().map_err(|_| unavailable())?;
    auth.commit_saved(&super::media_auth_storage::path(app)?, version, cookies, Some(account_name))
}

#[tauri::command]
pub fn bilibili_auth_status(app: AppHandle) -> std::result::Result<BilibiliAuthStatus, CommandError> {
    restore_saved_login(&app)?;
    Ok(AUTH.lock().map_err(|_| unavailable())?.status(now()))
}

#[tauri::command]
pub async fn import_bilibili_cookies(app: AppHandle) -> std::result::Result<Option<BilibiliAuthStatus>, CommandError> {
    prepare_login(&app)?;
    let version = AUTH.lock().map_err(|_| unavailable())?.begin_import();
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("导入 B 站登录态（Netscape Cookie 文件）")
        .add_filter("Cookie 文件", &["txt"])
        .pick_file(move |selected| {
            let _ = tx.send(selected);
        });
    let Some(selected) = rx
        .await
        .map_err(|_| auth_error("picker_failed", "无法读取文件选择结果，请重试。"))?
    else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|_| invalid_file())?;
    let cookies = tokio::task::spawn_blocking(move || read_cookies(&path, now()))
        .await
        .map_err(|_| invalid_file())??;
    let mut auth = AUTH.lock().map_err(|_| unavailable())?;
    let status = auth.commit_saved(&super::media_auth_storage::path(&app)?, version, cookies, None)?;
    Ok(Some(status))
}

#[tauri::command]
pub fn clear_bilibili_auth(app: AppHandle) -> std::result::Result<BilibiliAuthStatus, CommandError> {
    let mut auth = AUTH.lock().map_err(|_| unavailable())?;
    auth.begin_import();
    super::media_auth_storage::clear(&super::media_auth_storage::path(&app)?)?;
    auth.loaded = true;
    Ok(auth.clear())
}

/// Owns a short-lived cookie jar. It is never shared with CLI Agents or the webview.
pub(crate) struct DownloadCookies {
    file: NamedTempFile,
    version: u64,
}

impl DownloadCookies {
    pub(crate) fn path(&self) -> &Path {
        self.file.path()
    }

    pub(crate) fn mark_expired(&self) {
        if let Ok(mut auth) = AUTH.lock() {
            auth.reject(self.version);
        }
    }
}

fn cookie_file(credentials: &Credentials, directory: &Path, current_time: u64) -> Result<DownloadCookies> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("bilibili-auth-").suffix(".txt");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o600));
    }
    let mut file = builder
        .tempfile_in(directory)
        .map_err(|_| eyre!("无法准备 B 站登录态临时文件"))?;
    writeln!(file, "# Netscape HTTP Cookie File").map_err(|_| eyre!("无法准备 B 站登录态临时文件"))?;
    for cookie in credentials.cookies.iter().filter(|cookie| cookie.active(current_time)) {
        cookie.write_to(&mut file).map_err(|_| eyre!("无法准备 B 站登录态临时文件"))?;
    }
    file.flush().map_err(|_| eyre!("无法准备 B 站登录态临时文件"))?;
    Ok(DownloadCookies {
        file,
        version: credentials.version,
    })
}

pub(crate) fn download_cookies(url: &str, directory: &Path) -> Result<Option<DownloadCookies>> {
    let parsed = Url::parse(url).map_err(|_| eyre!("媒体链接格式无效"))?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.host_str().is_some_and(bilibili_domain) {
        return Ok(None);
    }
    let auth = AUTH.lock().map_err(|_| eyre!("B 站登录态暂不可用"))?;
    let current_time = now();
    let Some(credentials) = auth.credentials.as_ref() else {
        return Ok(None);
    };
    if parsed.scheme() != "https" {
        return Err(eyre!("使用 B 站登录态时请提供 HTTPS 链接"));
    }
    if credentials.status(current_time).state != "ready" {
        return Err(eyre!(BILIBILI_AUTH_EXPIRED_MESSAGE));
    }
    cookie_file(credentials, directory, current_time).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jar(rows: &str) -> Vec<u8> {
        format!("# Netscape HTTP Cookie File\n{rows}\n").into_bytes()
    }

    fn session(expiry: u64) -> Vec<u8> {
        jar(&format!(
            "#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t{expiry}\tSESSDATA\ttest-session"
        ))
    }

    fn credentials(version: u64) -> Credentials {
        Credentials {
            version,
            cookies: parse_cookies(&session(0), 100).unwrap(),
            rejected: false,
            account_name: None,
        }
    }

    #[test]
    fn only_bilibili_cookies_are_retained_with_exact_domain_boundaries() {
        let input = jar(concat!(
            ".evilbilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tnot-kept\n",
            ".bilibili.com.evil.test\tTRUE\t/\tTRUE\t0\tSESSDATA\tnot-kept\n",
            ".other.test\tTRUE\t/\tTRUE\t0\tpassword\tnot-kept\n",
            "#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t200\tSESSDATA\tkept\n",
            "api.bilibili.com\tFALSE\t/\tTRUE\t0\tbuvid3\talso-kept",
        ));
        let cookies = parse_cookies(&input, 100).unwrap();
        assert_eq!(cookies.len(), 2);
        assert!(cookies[0].http_only);
        assert!(cookies[0].subdomains);
        assert_eq!(cookies[1].domain, "api.bilibili.com");
    }

    #[test]
    fn invalid_expired_and_wrongly_scoped_sessions_are_rejected_without_echoing_data() {
        assert!(parse_cookies(b"not a Netscape file secret", 100).is_err());
        assert_eq!(parse_cookies(&session(100), 100).err().unwrap().code, "auth_expired");
        assert_eq!(parse_cookies(&session(101), 100).unwrap().len(), 1);
        for input in [
            ".bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\t",
            "www.bilibili.com\tFALSE\t/\tTRUE\t0\tSESSDATA\tsecret",
            ".bilibili.com\tTRUE\t/video\tTRUE\t0\tSESSDATA\tsecret",
            ".bilibili.com\tTRUE\t/\tTRUE\tno-expiry\tSESSDATA\tsecret",
            ".bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tsecret\textra",
            ".bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tsecret\0",
        ] {
            let error = parse_cookies(&jar(input), 100).err().expect("invalid cookies");
            assert!(!error.message.contains("secret"));
        }
        assert_eq!(
            parse_cookies(&vec![b'x'; MAX_IMPORT_BYTES + 1], 100).err().unwrap().code,
            "cookie_file_too_large"
        );
    }

    #[test]
    fn status_and_versioning_protect_replaced_credentials_from_old_downloads_or_pickers() {
        let mut store = AuthStore::default();
        assert_eq!(store.status(100).state, "missing");
        let first = store.begin_import();
        store
            .finish_import(first, parse_cookies(&session(200), 100).unwrap(), 100)
            .unwrap();
        assert_eq!(
            store.status(100),
            BilibiliAuthStatus {
                state: "ready",
                expires_at: Some(200),
                account_name: None
            }
        );
        assert_eq!(store.status(200).state, "expired");
        let second = store.begin_import();
        store
            .finish_import(second, parse_cookies(&session(0), 100).unwrap(), 100)
            .unwrap();
        store.reject(first);
        assert_eq!(store.status(100).state, "ready");
        store.reject(second);
        assert_eq!(store.status(100).state, "expired");
        let pending = store.begin_import();
        assert_eq!(store.clear().state, "missing");
        assert_eq!(
            store.finish_import(pending, credentials(1).cookies, 100).err().unwrap().code,
            "auth_changed"
        );
        assert_eq!(store.status(100).state, "missing");
    }

    #[test]
    fn cookie_files_are_private_filtered_and_deleted_when_the_download_scope_ends() {
        let directory = tempfile::tempdir().unwrap();
        let mut auth = credentials(12);
        auth.cookies.extend(parse_cookies(&session(200), 100).unwrap());
        let file = cookie_file(&auth, directory.path(), 201).unwrap();
        let path = file.path().to_owned();
        let contents = fs::read_to_string(&path).unwrap();
        assert!(contents.starts_with("# Netscape HTTP Cookie File\n#HttpOnly_.bilibili.com\tTRUE"));
        assert_eq!(contents.matches("SESSDATA").count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        drop(file);
        assert!(!path.exists());
    }

    #[test]
    fn reads_only_regular_bounded_files_and_never_modifies_the_user_export() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("cookies.txt");
        let input = session(0);
        fs::write(&source, &input).unwrap();
        assert_eq!(read_cookies(&source, 100).unwrap().len(), 1);
        assert_eq!(fs::read(&source).unwrap(), input);
        assert!(read_cookies(directory.path(), 100).is_err());
        #[cfg(unix)]
        {
            let link = directory.path().join("cookies-link.txt");
            std::os::unix::fs::symlink(&source, &link).unwrap();
            assert!(read_cookies(&link, 100).is_err());
        }
        fs::write(&source, vec![b'x'; MAX_IMPORT_BYTES + 1]).unwrap();
        assert_eq!(read_cookies(&source, 100).err().unwrap().code, "cookie_file_too_large");
    }

    #[test]
    fn non_bilibili_downloads_do_not_receive_the_cookie_jar() {
        let directory = tempfile::tempdir().unwrap();
        for url in [
            "https://example.com/audio",
            "https://bilibili.com.evil.test/audio",
            "file:///bilibili.com",
        ] {
            assert!(download_cookies(url, directory.path()).unwrap().is_none());
        }
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
    }

    #[test]
    fn status_serialization_contains_only_state_and_expiry() {
        let status = credentials(5).status(100);
        assert_eq!(serde_json::to_value(status).unwrap(), serde_json::json!({ "state": "ready" }));
        let mut store = AuthStore::default();
        let version = store.begin_import();
        store
            .finish_import(version, parse_cookies(&session(200), 100).unwrap(), 100)
            .unwrap();
        assert_eq!(
            serde_json::to_value(store.status(100)).unwrap(),
            serde_json::json!({ "state": "ready", "expiresAt": 200 })
        );
    }

    #[test]
    fn accepts_netscape_crlf_bom_and_api_session_cookies() {
        let input = concat!(
            "\u{feff}# HTTP Cookie File\r\n",
            "api.bilibili.com\tFALSE\t/\tTRUE\t0\tSESSDATA\ttest-api-session\r\n",
        );
        let cookies = parse_cookies(input.as_bytes(), 100).unwrap();
        assert_eq!(cookies.len(), 1);
        assert_eq!(cookies[0].domain, "api.bilibili.com");
        assert!(cookies[0].login_cookie());
        assert!(!cookies[0].subdomains);
    }

    #[test]
    fn imported_non_secure_cookies_are_only_sent_over_https() {
        let input = jar(".bilibili.com\tTRUE\t/\tFALSE\t0\tSESSDATA\ttest-session");
        let cookies = parse_cookies(&input, 100).unwrap();
        let mut serialized = Vec::new();
        cookies[0].write_to(&mut serialized).unwrap();
        assert!(String::from_utf8(serialized).unwrap().contains("\t/\tTRUE\t"));
    }

    #[test]
    fn saved_commit_preserves_old_login_on_failure_and_rejects_cancelled_attempts() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().canonicalize().unwrap().join("auth/bilibili.json");
        let mut store = AuthStore::default();
        let first = store.begin_import();
        store
            .commit_saved(&path, first, credentials(first).cookies, Some("原账号".into()))
            .unwrap();
        let second = store.begin_import();
        // A failed replacement must leave the old disk and memory credentials usable.
        assert!(store
            .commit_saved(root.path(), second, credentials(second).cookies, Some("新账号".into()))
            .is_err());
        assert_eq!(store.status(100).account_name.as_deref(), Some("原账号"));
        assert_eq!(
            super::super::media_auth_storage::load(&path).unwrap().unwrap().1.as_deref(),
            Some("原账号")
        );
        store.clear();
        assert_eq!(
            store
                .commit_saved(&path, second, credentials(second).cookies, None)
                .err()
                .unwrap()
                .code,
            "auth_changed"
        );
        let third = store.begin_import();
        store.commit_saved(&path, third, credentials(third).cookies, None).unwrap();
        assert!(store.status(100).account_name.is_none());
        assert!(super::super::media_auth_storage::load(&path).unwrap().unwrap().1.is_none());
    }
}
