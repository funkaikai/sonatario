//! Bilibili QR sign-in. Adapted from course2md v3.0.0-alpha.10 (MIT),
//! crates/c2m-source/src/auth/mod.rs, commit 5ac608b093d981c1f80798e2916ff6a65cb40bad.
//! Login tickets and cookies stay in this process; IPC carries QR modules and status only.
use super::{
    media_auth::{self, auth_error, now, BilibiliAuthStatus, Cookie},
    CommandError,
};
use once_cell::sync::Lazy;
use reqwest::{header, Client};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    future::Future,
    pin::Pin,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::AppHandle;
use url::Url;

type AuthResult<T> = Result<T, CommandError>;
const GENERATE: &str = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate";
const POLL: &str = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll";
const NAV: &str = "https://api.bilibili.com/x/web-interface/nav";
const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
const QR_LIFETIME: Duration = Duration::from_secs(180);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_RESPONSE: usize = 64 * 1024;
const COOKIE_NAMES: &[&str] = &[
    "SESSDATA",
    "bili_jct",
    "DedeUserID",
    "DedeUserID__ckMd5",
    "sid",
    "buvid3",
    "buvid4",
    "b_nut",
];
static QR: Lazy<Mutex<QrStore>> = Lazy::new(|| Mutex::new(QrStore::default()));

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrCodeView {
    session_id: String,
    modules: Vec<Vec<bool>>,
    expires_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrPollView {
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    auth: Option<BilibiliAuthStatus>,
}

impl QrPollView {
    fn state(state: &'static str) -> Self {
        Self { state, auth: None }
    }
}

// None of the following credential-owning types implement Debug or Serialize.
#[derive(Clone)]
struct LoginCookie {
    value: String,
    expires: u64,
    http_only: bool,
}
#[derive(Default)]
struct LoginCookies(BTreeMap<String, LoginCookie>);

impl LoginCookies {
    fn insert(&mut self, name: &str, value: &str, expires: u64, http_only: bool) {
        if !COOKIE_NAMES.contains(&name) || value.len() > 8192 || value.chars().any(|c| c.is_control() || c == ';') {
            return;
        }
        if value.is_empty() || (expires != 0 && expires <= now()) {
            self.0.remove(name);
        } else {
            self.0.insert(
                name.into(),
                LoginCookie {
                    value: value.into(),
                    expires,
                    http_only,
                },
            );
        }
    }

    fn read_headers(&mut self, headers: &header::HeaderMap) {
        for header in headers.get_all(header::SET_COOKIE) {
            let Ok(raw) = header.to_str() else { continue };
            let mut parts = raw.split(';').map(str::trim);
            let Some((name, value)) = parts.next().and_then(|pair| pair.split_once('=')) else {
                continue;
            };
            let mut expires = 0;
            let mut max_age = None;
            let mut http_only = false;
            let mut allowed = true;
            for attribute in parts {
                let (key, value) = attribute.split_once('=').unwrap_or((attribute, ""));
                match key.to_ascii_lowercase().as_str() {
                    "domain" => allowed &= trusted_domain(value.trim_start_matches('.')),
                    "path" => allowed &= value == "/",
                    "httponly" => http_only = true,
                    "max-age" => max_age = value.parse::<i64>().ok(),
                    "expires" => {
                        expires = chrono::DateTime::parse_from_rfc2822(value)
                            .ok()
                            .map(|date| u64::try_from(date.timestamp()).unwrap_or(1).max(1))
                            .unwrap_or(0);
                    }
                    _ => (),
                }
            }
            if let Some(age) = max_age {
                expires = if age <= 0 { 1 } else { now().saturating_add(age as u64) };
            }
            if allowed {
                self.insert(name, value, expires, http_only);
            }
        }
    }

    fn callback(&mut self, url: &Url) {
        // These are already Cookie wire values. query_pairs() would decode %2C or +,
        // then the downloader would decode them again, invalidating SESSDATA.
        for pair in url.query().unwrap_or_default().split('&') {
            if let Some((name, value)) = pair.split_once('=') {
                if !self.0.contains_key(name) {
                    self.insert(name, value, 0, true);
                }
            }
        }
    }

    fn complete(&self) -> bool {
        ["SESSDATA", "bili_jct", "DedeUserID"]
            .iter()
            .all(|name| self.0.contains_key(*name))
    }

    fn header(&self) -> String {
        self.0
            .iter()
            .filter(|(_, cookie)| cookie.expires == 0 || cookie.expires > now())
            .map(|(name, cookie)| format!("{name}={}", cookie.value))
            .collect::<Vec<_>>()
            .join("; ")
    }

    fn credentials(&self) -> AuthResult<Vec<Cookie>> {
        if !self.complete() {
            return Err(protocol_error());
        }
        let mut jar = String::from("# Netscape HTTP Cookie File\n");
        for (name, cookie) in &self.0 {
            jar.push_str(&format!(
                "{}.bilibili.com\tTRUE\t/\tTRUE\t{}\t{name}\t{}\n",
                if cookie.http_only { "#HttpOnly_" } else { "" },
                cookie.expires,
                cookie.value
            ));
        }
        media_auth::parse_cookies(jar.as_bytes(), now()).map_err(|_| protocol_error())
    }
}

fn trusted_domain(host: &str) -> bool {
    host == "bilibili.com" || host.ends_with(".bilibili.com")
}

fn trusted_url(raw: &str) -> AuthResult<Url> {
    let url = Url::parse(raw).map_err(|_| protocol_error())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(443)
        || !url.host_str().is_some_and(trusted_domain)
    {
        return Err(protocol_error());
    }
    Ok(url)
}

fn protocol_error() -> CommandError {
    auth_error("qr_protocol", "B 站登录响应不完整或暂不支持，请刷新二维码重试。")
}
fn network_error() -> CommandError {
    auth_error("qr_network", "无法连接 B 站登录服务，请检查网络或媒体代理后重试。")
}
fn cancelled() -> CommandError {
    auth_error("qr_cancelled", "本次扫码已取消，请重新获取二维码。")
}

struct Reply {
    status: u16,
    headers: header::HeaderMap,
    body: Vec<u8>,
}
type FetchFuture<'a> = Pin<Box<dyn Future<Output = AuthResult<Reply>> + Send + 'a>>;
trait Transport: Send + Sync {
    fn request<'a>(&'a self, url: Url, cookies: &'a LoginCookies) -> FetchFuture<'a>;
}

struct BilibiliTransport {
    proxy: Option<String>,
}

impl Transport for BilibiliTransport {
    fn request<'a>(&'a self, url: Url, cookies: &'a LoginCookies) -> FetchFuture<'a> {
        Box::pin(async move {
            trusted_url(url.as_str())?;
            let addresses = super::media_dns::public_addresses(&url, self.proxy.as_deref())
                .await
                .map_err(|_| network_error())?;
            let tunnel = match &self.proxy {
                Some(proxy) => Some(
                    super::media_probe_tunnel::open(proxy, *addresses.first().ok_or_else(network_error)?, &url)
                        .await
                        .map_err(|_| network_error())?,
                ),
                None => None,
            };
            let mut builder = Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .http1_only()
                .connect_timeout(Duration::from_secs(5))
                .timeout(REQUEST_TIMEOUT);
            builder = if let Some(tunnel) = &tunnel {
                builder.proxy(reqwest::Proxy::all(format!("http://{}", tunnel.address)).map_err(|_| network_error())?)
            } else {
                builder.resolve_to_addrs(url.host_str().ok_or_else(protocol_error)?, &addresses)
            };
            let mut response = builder
                .user_agent(USER_AGENT)
                .build()
                .map_err(|_| network_error())?
                .get(url)
                .header(header::REFERER, "https://passport.bilibili.com/")
                .header(header::COOKIE, cookies.header())
                .send()
                .await
                .map_err(|_| network_error())?;
            let status = response.status().as_u16();
            if !(200..400).contains(&status) {
                return Err(network_error());
            }
            if response.content_length().is_some_and(|length| length > MAX_RESPONSE as u64) {
                return Err(protocol_error());
            }
            let headers = response.headers().clone();
            let mut body = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| network_error())? {
                if body.len() + chunk.len() > MAX_RESPONSE {
                    return Err(protocol_error());
                }
                body.extend_from_slice(&chunk);
            }
            Ok(Reply { status, headers, body })
        })
    }
}

#[derive(Deserialize)]
struct Envelope<T> {
    code: i64,
    data: Option<T>,
}
#[derive(Deserialize)]
struct Generated {
    url: String,
    qrcode_key: String,
}
#[derive(Deserialize)]
struct PollData {
    code: i64,
    url: Option<String>,
}
#[derive(Deserialize)]
struct Account {
    #[serde(rename = "isLogin")]
    is_login: bool,
    uname: Option<String>,
}

fn data<T: DeserializeOwned>(reply: &Reply) -> AuthResult<T> {
    if reply.status != 200 {
        return Err(protocol_error());
    }
    let envelope: Envelope<T> = serde_json::from_slice(&reply.body).map_err(|_| protocol_error())?;
    if envelope.code != 0 {
        return Err(protocol_error());
    }
    envelope.data.ok_or_else(protocol_error)
}

#[derive(PartialEq, Eq)]
enum PollState {
    Waiting,
    Confirming,
    Expired,
    Authenticated,
}
fn poll_state(code: i64) -> AuthResult<PollState> {
    match code {
        86101 => Ok(PollState::Waiting),
        86090 => Ok(PollState::Confirming),
        86038 => Ok(PollState::Expired),
        0 => Ok(PollState::Authenticated),
        _ => Err(protocol_error()),
    }
}

struct QrSession {
    transport: Box<dyn Transport>,
    cookies: LoginCookies,
    poll_url: Url,
    modules: Vec<Vec<bool>>,
    started: Instant,
    expires_at: u64,
}

impl QrSession {
    async fn generate(transport: Box<dyn Transport>) -> AuthResult<Self> {
        let mut cookies = LoginCookies::default();
        let response = transport.request(trusted_url(GENERATE)?, &cookies).await?;
        cookies.read_headers(&response.headers);
        let generated: Generated = data(&response)?;
        if generated.qrcode_key.is_empty()
            || generated.qrcode_key.len() > 256
            || !generated
                .qrcode_key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
            || generated.url.len() > 4096
        {
            return Err(protocol_error());
        }
        let link = trusted_url(&generated.url)?;
        if !matches!(link.host_str(), Some("passport.bilibili.com" | "account.bilibili.com")) {
            return Err(protocol_error());
        }
        let code = qrcode::QrCode::new(link.as_str().as_bytes()).map_err(|_| protocol_error())?;
        let modules = (0..code.width())
            .map(|y| (0..code.width()).map(|x| code[(x, y)] == qrcode::Color::Dark).collect())
            .collect();
        let mut poll_url = trusted_url(POLL)?;
        poll_url.query_pairs_mut().append_pair("qrcode_key", &generated.qrcode_key);
        Ok(Self {
            transport,
            cookies,
            poll_url,
            modules,
            started: Instant::now(),
            expires_at: now() + QR_LIFETIME.as_secs(),
        })
    }

    fn expired(&self) -> bool {
        self.started.elapsed() >= QR_LIFETIME
    }

    async fn poll(&mut self) -> AuthResult<(PollState, Option<String>)> {
        if self.expired() {
            return Ok((PollState::Expired, None));
        }
        let response = self.transport.request(self.poll_url.clone(), &self.cookies).await?;
        if self.expired() {
            return Ok((PollState::Expired, None));
        }
        self.cookies.read_headers(&response.headers);
        let login: PollData = data(&response)?;
        let state = poll_state(login.code)?;
        if state != PollState::Authenticated {
            return Ok((state, None));
        }
        if let Some(raw) = login.url.filter(|url| !url.is_empty()) {
            // Historical replies put Cookie wire values in a biligame callback.
            // Read that exact legacy URL locally, but never send credentials there.
            let legacy = Url::parse(&raw).map_err(|_| protocol_error())?;
            if legacy.scheme() == "https"
                && legacy.host_str() == Some("passport.biligame.com")
                && legacy.port_or_known_default() == Some(443)
                && legacy.username().is_empty()
                && legacy.password().is_none()
            {
                self.cookies.callback(&legacy);
            } else {
                self.cookies.callback(&trusted_url(&raw)?);
            }
            if !self.cookies.complete() {
                let mut next = trusted_url(&raw)?;
                for _ in 0..5 {
                    if self.cookies.complete() {
                        break;
                    }
                    let response = self.transport.request(next.clone(), &self.cookies).await?;
                    self.cookies.read_headers(&response.headers);
                    if self.cookies.complete() || !(300..400).contains(&response.status) {
                        break;
                    }
                    let location = response
                        .headers
                        .get(header::LOCATION)
                        .and_then(|value| value.to_str().ok())
                        .ok_or_else(protocol_error)?;
                    next = trusted_url(next.join(location).map_err(|_| protocol_error())?.as_str())?;
                }
            }
        }
        if !self.cookies.complete() {
            return Err(protocol_error());
        }
        let response = self.transport.request(trusted_url(NAV)?, &self.cookies).await?;
        if self.expired() {
            return Ok((PollState::Expired, None));
        }
        let account: Account = data(&response)?;
        if !account.is_login {
            return Err(auth_error("qr_unverified", "B 站未确认本次登录，请重新扫码。"));
        }
        let mut name = String::new();
        for character in account.uname.unwrap_or_default().chars().filter(|c| !c.is_control()) {
            if name.len() + character.len_utf8() > 256 {
                break;
            }
            name.push(character);
        }
        Ok((state, Some(if name.trim().is_empty() { "B 站用户".into() } else { name })))
    }
}

struct Attempt {
    id: String,
    version: u64,
    session: Option<QrSession>,
    polling: bool,
    last_poll: Option<Instant>,
}
#[derive(Default)]
struct QrStore {
    active: Option<Attempt>,
    cancelled: VecDeque<(String, Instant)>,
}

impl QrStore {
    fn was_cancelled(&mut self, id: &str) -> bool {
        self.cancelled.retain(|(_, when)| when.elapsed() < Duration::from_secs(300));
        self.cancelled.iter().any(|(cancelled, _)| cancelled == id)
    }
    fn cancel(&mut self, id: String) -> Option<u64> {
        // Retain a bounded tombstone even if cancel overtakes the start command.
        if !self.was_cancelled(&id) {
            self.cancelled.push_back((id.clone(), Instant::now()));
        }
        while self.cancelled.len() > 128 {
            self.cancelled.pop_front();
        }
        if self.active.as_ref().is_some_and(|attempt| attempt.id == id) {
            self.active.take().map(|attempt| attempt.version)
        } else {
            None
        }
    }
    fn current(&mut self, id: &str, version: u64) -> AuthResult<&mut Attempt> {
        self.active
            .as_mut()
            .filter(|attempt| attempt.id == id && attempt.version == version)
            .ok_or_else(cancelled)
    }
}

fn validate_id(id: &str) -> AuthResult<()> {
    if uuid::Uuid::parse_str(id).is_ok_and(|id| id.get_version_num() == 4) {
        Ok(())
    } else {
        Err(cancelled())
    }
}

fn lock() -> AuthResult<std::sync::MutexGuard<'static, QrStore>> {
    QR.lock()
        .map_err(|_| auth_error("qr_unavailable", "扫码登录暂不可用，请重新打开应用。"))
}

#[tauri::command]
pub async fn start_bilibili_qr_login(app: AppHandle, request_id: String) -> AuthResult<QrCodeView> {
    validate_id(&request_id)?;
    media_auth::prepare_login(&app)?;
    let version = {
        let mut store = lock()?;
        if store.was_cancelled(&request_id) {
            return Err(cancelled());
        }
        let version = media_auth::begin_login()?;
        store.active = Some(Attempt {
            id: request_id.clone(),
            version,
            session: None,
            polling: false,
            last_poll: None,
        });
        version
    };
    let result = async {
        let proxy = super::media_proxy::load(&app)
            .and_then(|config| config.proxy_url())
            .map_err(|_| network_error())?;
        tokio::time::timeout(REQUEST_TIMEOUT, QrSession::generate(Box::new(BilibiliTransport { proxy })))
            .await
            .map_err(|_| network_error())?
    }
    .await;
    let mut store = lock()?;
    store.current(&request_id, version)?;
    media_auth::check_login(version)?;
    match result {
        Ok(session) => {
            let view = QrCodeView {
                session_id: request_id.clone(),
                modules: session.modules.clone(),
                expires_at: session.expires_at,
            };
            store.current(&request_id, version)?.session = Some(session);
            Ok(view)
        }
        Err(error) => {
            store.cancel(request_id);
            media_auth::cancel_login(version)?;
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn poll_bilibili_qr_login(app: AppHandle, session_id: String) -> AuthResult<QrPollView> {
    validate_id(&session_id)?;
    let (version, mut session) = {
        let mut store = lock()?;
        let attempt = store
            .active
            .as_mut()
            .filter(|attempt| attempt.id == session_id)
            .ok_or_else(cancelled)?;
        media_auth::check_login(attempt.version)?;
        if attempt.polling || attempt.last_poll.is_some_and(|when| when.elapsed() < Duration::from_secs(1)) {
            return Err(auth_error("qr_busy", "正在检查扫码状态，请稍候。"));
        }
        let session = attempt.session.take().ok_or_else(cancelled)?;
        attempt.polling = true;
        attempt.last_poll = Some(Instant::now());
        (attempt.version, session)
    };
    let result = tokio::time::timeout(REQUEST_TIMEOUT, session.poll())
        .await
        .map_err(|_| network_error())
        .and_then(|result| result);
    let mut store = lock()?;
    store.current(&session_id, version)?;
    media_auth::check_login(version)?;
    // The QR lock stays held through commit: a simultaneous cancel cannot pass its
    // final current-session check and then leave a late authenticated result saved.
    match result {
        Ok((PollState::Expired, _)) => {
            store.cancel(session_id);
            media_auth::cancel_login(version)?;
            Ok(QrPollView::state("expired"))
        }
        Ok((PollState::Authenticated, Some(name))) => {
            let result = session
                .cookies
                .credentials()
                .and_then(|cookies| media_auth::commit_login(&app, version, cookies, name));
            if result.is_ok() {
                store.cancel(session_id);
            } else {
                let attempt = store.current(&session_id, version)?;
                attempt.session = Some(session);
                attempt.polling = false;
            }
            result.map(|auth| QrPollView {
                state: "authenticated",
                auth: Some(auth),
            })
        }
        other => {
            let attempt = store.current(&session_id, version)?;
            attempt.session = Some(session);
            attempt.polling = false;
            match other {
                Ok((PollState::Waiting, _)) => Ok(QrPollView::state("waiting")),
                Ok((PollState::Confirming, _)) => Ok(QrPollView::state("confirming")),
                Err(error) => Err(error),
                _ => Err(protocol_error()),
            }
        }
    }
}

#[tauri::command]
pub fn cancel_bilibili_qr_login(session_id: String) -> AuthResult<()> {
    validate_id(&session_id)?;
    if let Some(version) = lock()?.cancel(session_id) {
        media_auth::cancel_login(version)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "media_auth_qr_tests.rs"]
mod tests;
