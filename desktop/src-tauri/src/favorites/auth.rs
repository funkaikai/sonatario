//! App-owned platform login. Raw cookies stay in native memory and private local files.
use super::{
    douyin_cli, storage,
    types::{AuthStatus, Platform, Session},
};
use crate::cmd::media_auth;
use eyre::{eyre, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;
use tokio::sync::oneshot;
use url::Url;

const LIMIT: usize = 1024 * 1024;
const COOKIE_LIMIT: usize = 1024;
static REVISIONS: [AtomicU64; 3] = [AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0)];
static SAVING: Mutex<()> = Mutex::new(());
static LOGIN_REVISIONS: Mutex<[Option<u64>; 3]> = Mutex::new([None; 3]);

// No Debug: these types contain authentication secrets.
struct Cookie {
    domain: String,
    subdomains: bool,
    path: String,
    secure: bool,
    expires: u64,
    name: String,
    value: String,
    http_only: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedLogin {
    jar: String,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}
fn invalid() -> eyre::Error {
    eyre!("登录态无效或已过期，请完成平台登录，或导入本人授权的 Netscape Cookie 文件。")
}
fn unavailable() -> eyre::Error {
    eyre!("平台登录暂不可用，请重试或使用 Cookie 文件导入。")
}
fn index(platform: Platform) -> usize {
    match platform {
        Platform::Bilibili => 0,
        Platform::Youtube => 1,
        Platform::Douyin => 2,
    }
}
fn revision(platform: Platform) -> &'static AtomicU64 {
    &REVISIONS[index(platform)]
}
fn begin_change(platform: Platform) -> Result<u64> {
    let _saving = SAVING.lock().map_err(|_| unavailable())?;
    Ok(revision(platform).fetch_add(1, Ordering::SeqCst) + 1)
}
fn filename(platform: Platform) -> String {
    format!("{}.json", platform.key())
}
fn label(platform: Platform) -> String {
    format!("favorites-{}-login", platform.key())
}
fn base_domain(platform: Platform) -> &'static str {
    match platform {
        Platform::Bilibili => "bilibili.com",
        Platform::Youtube => "youtube.com",
        Platform::Douyin => "douyin.com",
    }
}
fn scoped_domain(platform: Platform, domain: &str) -> bool {
    let base = base_domain(platform);
    domain == base || domain.strip_suffix(base).is_some_and(|prefix| prefix.ends_with('.'))
}
fn allowed_navigation(platform: Platform, url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|domain| {
            scoped_domain(platform, domain)
                || (platform == Platform::Youtube
                    && matches!(domain, "accounts.google.com" | "accounts.google.cn" | "consent.google.com"))
        })
}

fn normalized_browser_domain(platform: Platform, domain: &str) -> bool {
    domain.starts_with('.') || domain.eq_ignore_ascii_case(base_domain(platform))
}

fn parse_jar(platform: Platform, bytes: &[u8], current_time: u64) -> Result<Vec<Cookie>> {
    if bytes.len() > LIMIT {
        return Err(invalid());
    }
    let input = std::str::from_utf8(bytes).map_err(|_| invalid())?;
    if !input
        .lines()
        .take(5)
        .any(|line| line.contains("Netscape HTTP Cookie File") || line.contains("HTTP Cookie File"))
    {
        return Err(invalid());
    }
    let mut cookies = Vec::new();
    let mut rows = 0;
    for line in input.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() || (line.starts_with('#') && !line.starts_with("#HttpOnly_")) {
            continue;
        }
        rows += 1;
        if rows > COOKIE_LIMIT {
            return Err(invalid());
        }
        let (http_only, line) = match line.strip_prefix("#HttpOnly_") {
            Some(row) => (true, row),
            None => (false, line),
        };
        let fields: Vec<_> = line.split('\t').collect();
        if fields.len() != 7 {
            return Err(invalid());
        }
        let domain = fields[0].trim_start_matches('.').to_ascii_lowercase();
        if !scoped_domain(platform, &domain) {
            continue;
        }
        if domain.len() > 253
            || domain
                .split('.')
                .any(|label| label.is_empty() || !label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        {
            return Err(invalid());
        }
        let boolean = |text| match text {
            "TRUE" => Ok(true),
            "FALSE" => Ok(false),
            _ => Err(invalid()),
        };
        let expires = fields[4].parse::<u64>().map_err(|_| invalid())?;
        if expires != 0 && expires <= current_time {
            continue;
        }
        if !fields[2].starts_with('/')
            || fields[2].len() > 2048
            || fields[5].is_empty()
            || fields[5].len() > 256
            || fields[2..].iter().any(|field| field.chars().any(char::is_control))
            || fields[5]
                .bytes()
                .any(|b| !b.is_ascii() || b"()<>@,;:\\\"/[]?={} ".contains(&b))
            || fields[6].bytes().any(|b| b <= 0x20 || b == 0x7f || b == b';')
        {
            return Err(invalid());
        }
        cookies.push(Cookie {
            domain,
            subdomains: boolean(fields[1])?,
            path: fields[2].to_owned(),
            secure: boolean(fields[3])?,
            expires,
            name: fields[5].to_owned(),
            value: fields[6].to_owned(),
            http_only,
        });
    }
    if cookies.is_empty() {
        return Err(invalid());
    }
    Ok(cookies)
}

fn auth_cookie<'a>(cookies: &'a [Cookie], names: &[&str]) -> Option<&'a Cookie> {
    names.iter().find_map(|name| {
        cookies.iter().find(|cookie| {
            cookie.name == *name
                && !cookie.value.is_empty()
                && cookie.path == "/"
                && (cookie.domain == "www.youtube.com"
                    || cookie.domain == "www.douyin.com"
                    || cookie.domain == "api.bilibili.com"
                    || (cookie.subdomains && matches!(cookie.domain.as_str(), "youtube.com" | "douyin.com" | "bilibili.com")))
        })
    })
}

fn principal<'a>(platform: Platform, cookies: &'a [Cookie]) -> Result<&'a Cookie> {
    match platform {
        Platform::Bilibili => {
            auth_cookie(cookies, &["SESSDATA"]).ok_or_else(invalid)?;
            auth_cookie(cookies, &["DedeUserID", "SESSDATA"]).ok_or_else(invalid)
        }
        Platform::Youtube => {
            auth_cookie(cookies, &["SID", "__Secure-1PSID", "__Secure-3PSID"]).ok_or_else(invalid)?;
            auth_cookie(cookies, &["SAPISID", "__Secure-1PAPISID", "__Secure-3PAPISID"]).ok_or_else(invalid)
        }
        Platform::Douyin => Err(eyre!("请使用抖音官方 CLI 扫码授权。")),
    }
}

fn serialize_jar(cookies: &[Cookie]) -> String {
    let mut jar = String::from("# Netscape HTTP Cookie File\n");
    for cookie in cookies {
        jar.push_str(&format!(
            "{}{}{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
            if cookie.http_only { "#HttpOnly_" } else { "" },
            if cookie.subdomains { "." } else { "" },
            cookie.domain,
            if cookie.subdomains { "TRUE" } else { "FALSE" },
            cookie.path,
            if cookie.secure { "TRUE" } else { "FALSE" },
            cookie.expires,
            cookie.name,
            cookie.value
        ));
    }
    jar
}

fn make_session(platform: Platform, cookies: &[Cookie]) -> Result<Session> {
    let principal = principal(platform, cookies)?;
    let mut digest = Sha256::new();
    digest.update(platform.key().as_bytes());
    digest.update([0]);
    digest.update(principal.name.as_bytes());
    digest.update([0]);
    digest.update(principal.value.as_bytes());
    Ok(Session {
        jar: serialize_jar(cookies),
        account_key: format!("{:x}", digest.finalize())[..32].to_owned(),
    })
}

fn bilibili_session(app: &AppHandle) -> Result<Option<Session>> {
    media_auth::restore_saved_login(app).map_err(|_| unavailable())?;
    let directory = tempfile::tempdir().map_err(|_| unavailable())?;
    let Some(jar) = media_auth::download_cookies("https://api.bilibili.com/", directory.path()).unwrap_or(None) else {
        return Ok(None);
    };
    let bytes = read_import(jar.path())?;
    make_session(Platform::Bilibili, &parse_jar(Platform::Bilibili, &bytes, now())?).map(Some)
}

pub fn status(app: &AppHandle, platform: Platform) -> Result<AuthStatus> {
    let account = if platform == Platform::Bilibili {
        bilibili_session(app)?.map(|session| session.account_key)
    } else if platform == Platform::Douyin {
        douyin_cli::binding(app)?
    } else {
        read_saved(app, platform)?
            .and_then(|jar| parse_jar(platform, jar.as_bytes(), now()).ok())
            .and_then(|cookies| make_session(platform, &cookies).ok())
            .map(|session| session.account_key)
    };
    Ok(AuthStatus {
        platform,
        connected: account.is_some(),
        account_key: account,
    })
}

fn read_saved(app: &AppHandle, platform: Platform) -> Result<Option<String>> {
    let Some(bytes) = storage::read_auth(app, &filename(platform))? else {
        return Ok(None);
    };
    if bytes.len() > LIMIT * 2 {
        return Err(invalid());
    }
    let saved: SavedLogin = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    Ok(Some(saved.jar))
}

pub fn session(app: &AppHandle, platform: Platform) -> Result<Session> {
    if platform == Platform::Douyin {
        return Ok(Session {
            jar: String::new(),
            account_key: douyin_cli::binding(app)?.ok_or_else(|| eyre!("请先扫码连接抖音官方 CLI。"))?,
        });
    }
    if platform == Platform::Bilibili {
        return bilibili_session(app)?.ok_or_else(invalid);
    }
    let jar = read_saved(app, platform)?.ok_or_else(invalid)?;
    make_session(platform, &parse_jar(platform, jar.as_bytes(), now())?)
}

/// Call from an async command / worker thread (window creation can block Windows).
pub fn start_login(app: &AppHandle, platform: Platform) -> Result<()> {
    if platform == Platform::Bilibili {
        return Err(eyre!("请使用现有的 B 站扫码登录，或导入 B 站 Cookie 文件。"));
    }
    let window_label = label(platform);
    if let Some(window) = app.get_webview_window(&window_label) {
        window.show().and_then(|_| window.set_focus()).map_err(|_| unavailable())?;
        return Ok(());
    }
    let expected = begin_change(platform)?;
    LOGIN_REVISIONS.lock().map_err(|_| unavailable())?[index(platform)] = Some(expected);
    let (url, title) = match platform {
        Platform::Youtube => ("https://www.youtube.com/", "连接 YouTube · 登录后返回 Sonatario 完成连接"),
        Platform::Douyin => return Err(eyre!("请使用抖音官方 CLI 扫码授权。")),
        Platform::Bilibili => unreachable!(),
    };
    // Incognito avoids sharing a platform login with the main application webview.
    // Login labels have no IPC capabilities and navigation never grants main-window access.
    WebviewWindowBuilder::new(
        app,
        window_label,
        WebviewUrl::External(Url::parse(url).map_err(|_| unavailable())?),
    )
    .title(title)
    .inner_size(1000.0, 760.0)
    .min_inner_size(720.0, 560.0)
    .center()
    .incognito(true)
    .on_navigation(move |url| allowed_navigation(platform, url))
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .build()
    .map_err(|_| unavailable())?;
    Ok(())
}

fn browser_cookies(app: &AppHandle, platform: Platform) -> Result<Vec<Cookie>> {
    let window = app.get_webview_window(&label(platform)).ok_or_else(unavailable)?;
    let urls: &[&str] = match platform {
        Platform::Youtube => &["https://www.youtube.com/", "https://youtube.com/"],
        Platform::Douyin | Platform::Bilibili => return Err(unavailable()),
    };
    let mut cookies = Vec::new();
    for address in urls {
        for cookie in window
            .cookies_for_url(Url::parse(address).map_err(|_| unavailable())?)
            .map_err(|_| unavailable())?
        {
            let Some(domain) = cookie.domain() else {
                continue;
            };
            let normalized = domain.trim_start_matches('.').to_ascii_lowercase();
            if !scoped_domain(platform, &normalized) {
                continue;
            }
            let expires = cookie
                .expires_datetime()
                .map(|expiry| expiry.unix_timestamp().max(1) as u64)
                .unwrap_or(0);
            if expires != 0 && expires <= now() {
                continue;
            }
            let value = Cookie {
                domain: normalized,
                // Tauri's Cookie::domain normalizes away the native leading dot.
                // Platform root login cookies must apply to www/API subdomains;
                // other hosts remain exact to avoid expanding their scope.
                subdomains: normalized_browser_domain(platform, domain),
                path: cookie.path().unwrap_or("/").to_owned(),
                secure: cookie.secure().unwrap_or(false),
                expires,
                name: cookie.name().to_owned(),
                value: cookie.value().to_owned(),
                http_only: cookie.http_only().unwrap_or(false),
            };
            if !cookies.iter().any(|existing: &Cookie| {
                existing.domain == value.domain && existing.path == value.path && existing.name == value.name
            }) {
                cookies.push(value);
            }
            if cookies.len() > COOKIE_LIMIT {
                return Err(invalid());
            }
        }
    }
    // Validate the generated jar with the same boundaries as imported files.
    parse_jar(platform, serialize_jar(&cookies).as_bytes(), now())
}

fn save(app: &AppHandle, platform: Platform, cookies: &[Cookie], expected: u64) -> Result<AuthStatus> {
    let session = make_session(platform, cookies)?;
    let bytes = serde_json::to_vec(&SavedLogin { jar: session.jar }).map_err(|_| invalid())?;
    let _saving = SAVING.lock().map_err(|_| unavailable())?;
    if revision(platform).load(Ordering::SeqCst) != expected {
        return Err(eyre!("登录态已发生变化，请重新连接。"));
    }
    storage::write_auth(app, &filename(platform), &bytes)?;
    revision(platform).fetch_add(1, Ordering::SeqCst);
    Ok(AuthStatus {
        platform,
        connected: true,
        account_key: Some(session.account_key),
    })
}

/// Call from an async command / worker thread (cookie reads can block Windows webviews).
pub fn finish_login(app: &AppHandle, platform: Platform) -> Result<AuthStatus> {
    if platform == Platform::Bilibili {
        return status(app, platform);
    }
    let expected = LOGIN_REVISIONS.lock().map_err(|_| unavailable())?[index(platform)].ok_or_else(unavailable)?;
    let result = save(app, platform, &browser_cookies(app, platform)?, expected)?;
    if let Some(window) = app.get_webview_window(&label(platform)) {
        let _ = window.close();
    }
    Ok(result)
}

fn read_import(path: &Path) -> Result<Vec<u8>> {
    let metadata = fs::symlink_metadata(path).map_err(|_| invalid())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > LIMIT as u64 {
        return Err(invalid());
    }
    let file = fs::File::open(path).map_err(|_| invalid())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let opened = file.metadata().map_err(|_| invalid())?;
        if opened.ino() != metadata.ino() || opened.dev() != metadata.dev() {
            return Err(invalid());
        }
    }
    let mut bytes = Vec::new();
    file.take(LIMIT as u64 + 1).read_to_end(&mut bytes).map_err(|_| invalid())?;
    if bytes.len() > LIMIT {
        return Err(invalid());
    }
    Ok(bytes)
}

pub async fn import_cookies(app: &AppHandle, platform: Platform) -> Result<Option<AuthStatus>> {
    if platform == Platform::Douyin {
        return Err(eyre!("抖音收藏使用官方 CLI，请扫码连接。"));
    }
    if platform == Platform::Bilibili {
        return match media_auth::import_bilibili_cookies(app.clone())
            .await
            .map_err(|_| invalid())?
        {
            Some(_) => status(app, platform).map(Some),
            None => Ok(None),
        };
    }
    let expected = begin_change(platform)?;
    let (sender, receiver) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("导入本人授权的平台登录态（Netscape Cookie 文件）")
        .add_filter("Cookie 文件", &["txt"])
        .pick_file(move |selected| {
            let _ = sender.send(selected);
        });
    let Some(selected) = receiver.await.map_err(|_| unavailable())? else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|_| invalid())?;
    let cookies = tokio::task::spawn_blocking(move || parse_jar(platform, &read_import(&path)?, now()))
        .await
        .map_err(|_| invalid())??;
    save(app, platform, &cookies, expected).map(Some)
}

pub fn clear(app: &AppHandle, platform: Platform) -> Result<()> {
    if platform == Platform::Bilibili {
        media_auth::clear_bilibili_auth(app.clone()).map_err(|_| unavailable())?;
        return Ok(());
    }
    let _saving = SAVING.lock().map_err(|_| unavailable())?;
    revision(platform).fetch_add(1, Ordering::SeqCst);
    storage::remove_auth(app, &filename(platform))?;
    if let Some(window) = app.get_webview_window(&label(platform)) {
        let _ = window.close();
    }
    Ok(())
}

pub fn download_jar(app: &AppHandle, url: &str, directory: &Path) -> Result<Option<NamedTempFile>> {
    let parsed = Url::parse(url).map_err(|_| eyre!("媒体链接格式无效"))?;
    let platform = match parsed.host_str() {
        Some(host) if scoped_domain(Platform::Youtube, host) || host == "youtu.be" => Platform::Youtube,
        _ => return Ok(None),
    };
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port_or_known_default() != Some(443)
    {
        return Err(eyre!("使用平台登录态时请提供标准 HTTPS 视频链接"));
    }
    if !status(app, platform)?.connected {
        return Ok(None);
    }
    let session = session(app, platform)?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory).map_err(|_| unavailable())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| unavailable())?;
    }
    temporary
        .write_all(session.jar.as_bytes())
        .and_then(|_| temporary.flush())
        .map_err(|_| unavailable())?;
    Ok(Some(temporary))
}

#[cfg(test)]
#[path = "auth_tests.rs"]
mod tests;
