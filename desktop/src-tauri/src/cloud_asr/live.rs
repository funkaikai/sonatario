//! A single app-owned streaming session. A failed cloud stream never stops the local recording.
use super::{
    credentials, live_capture,
    live_protocol::{self, Event, TextState},
    types::*,
};
use crate::transcript::Segment;
use futures_util::{SinkExt, StreamExt};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::{mpsc, watch},
    time::timeout,
};
use tokio_rustls::rustls;
use tokio_util::sync::CancellationToken;
use tokio_websockets::{ClientBuilder, Connector, Limits, Message, WebSocketStream};

static ACTIVE: Lazy<Mutex<Option<Arc<Session>>>> = Lazy::new(|| Mutex::new(None));
static PRE_CANCELLED: Lazy<Mutex<HashMap<String, Instant>>> = Lazy::new(|| Mutex::new(HashMap::new()));
#[cfg(test)]
static TEST_SESSION_LOCK: Lazy<tokio::sync::Mutex<()>> = Lazy::new(|| tokio::sync::Mutex::new(()));
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const FINISH_TIMEOUT: Duration = Duration::from_secs(20);
const WRITE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_SESSION: Duration = Duration::from_secs(4 * 3600);
pub(crate) const REALTIME_MODEL: &str = live_protocol::MODEL;
pub(crate) const MAX_PCM_FRAME_BYTES: usize = 6_400;

pub(crate) use Snapshot as ExternalSnapshot;

/// Owns a phone stream independently of the desktop microphone capture tap.
/// Take the sender once and drop it on EOF; keep this guard through the final snapshot.
pub(crate) struct ExternalSession {
    pub updates: watch::Receiver<ExternalSnapshot>,
    pub audio: Option<mpsc::Sender<Vec<u8>>>,
    session: Arc<Session>,
}

impl Drop for ExternalSession {
    fn drop(&mut self) {
        self.session.cancel.cancel();
        consume(&self.session.id);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveOptions {
    session_id: String,
    language: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveResult {
    segments: Vec<Segment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    session_id: String,
    pub stage: &'static str,
    pub segments: Vec<Segment>,
    pub partial: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip)]
    pub failure: Option<CloudError>,
}

impl Snapshot {
    #[cfg(test)]
    pub(crate) fn for_test(stage: &'static str, segments: Vec<Segment>, partial: &str) -> Self {
        Self {
            session_id: "test".into(),
            stage,
            segments,
            partial: partial.into(),
            error: None,
            failure: None,
        }
    }

    fn done(&self) -> bool {
        matches!(self.stage, "completed" | "error")
    }
    fn result(&self) -> LiveResult {
        LiveResult {
            segments: self.segments.clone(),
            error: self.error.clone(),
        }
    }
}

struct Session {
    id: String,
    cancel: CancellationToken,
    finish: CancellationToken,
    updates: watch::Sender<Snapshot>,
    app: Option<AppHandle>,
    capture: bool,
}

impl Session {
    fn publish(&self, stage: &'static str, text: &TextState, error: Option<CloudError>) {
        let snapshot = Snapshot {
            session_id: self.id.clone(),
            stage,
            segments: text.segments(),
            partial: text.partial.clone(),
            error: error.as_ref().map(|error| error.message.clone()),
            failure: error,
        };
        // Keep the final snapshot even after all subscribers leave, until finish consumes it.
        self.updates.send_replace(snapshot.clone());
        if let Some(app) = &self.app {
            let _ = app.emit_to("main", "aliyun_realtime", snapshot);
        }
    }
}

fn validate_id(id: &str) -> CloudResult<()> {
    if !id
        .strip_prefix("live-")
        .is_some_and(|value| uuid::Uuid::parse_str(value).is_ok_and(|uuid| uuid.to_string() == value))
    {
        return Err(CloudError::new("cloud_invalid_request", "实时转录任务标识不正确。"));
    }
    Ok(())
}

fn network_error() -> CloudError {
    CloudError::new(
        "cloud_network",
        "百炼实时连接已中断，请检查网络；本地录音和已确认文字会保留。",
    )
}
fn timeout_error() -> CloudError {
    CloudError::new("cloud_live_timeout", "等待百炼实时转录超时；本地录音和已确认文字会保留。")
}
fn buffer_error() -> CloudError {
    CloudError::new(
        "cloud_live_buffer",
        "实时音频发送跟不上录音，云转录已停止；请保留本地录音，结束后可重新转录。",
    )
}
fn cancelled_error() -> CloudError {
    CloudError::new("cancelled", "实时转录已取消。")
}
fn missing_error() -> CloudError {
    CloudError::new("cloud_live_missing", "未找到这次实时转录会话，请重新开始。")
}

fn consume(id: &str) {
    if let Ok(mut active) = ACTIVE.lock() {
        if active.as_ref().is_some_and(|session| session.id == id) {
            *active = None;
        }
    }
}

fn session(id: &str) -> CloudResult<Arc<Session>> {
    ACTIVE
        .lock()
        .map_err(|_| CloudError::protocol())?
        .as_ref()
        .filter(|session| session.id == id)
        .cloned()
        .ok_or_else(missing_error)
}

pub fn cancel_all() {
    if let Ok(active) = ACTIVE.lock() {
        if let Some(session) = active.as_ref() {
            session.cancel.cancel();
        }
    }
}

#[tauri::command]
pub async fn aliyun_realtime_start(app: AppHandle, options: LiveOptions) -> CloudResult<()> {
    validate_id(&options.session_id)?;
    // Validate the language before creating capture state or authenticating a billable session.
    let task_id = uuid::Uuid::new_v4().to_string();
    let request = live_protocol::run_task(&task_id, options.language.as_deref())?;
    let entry = realtime_credentials(&app)?;
    let endpoint = live_protocol::endpoint(&entry.config)?;
    let (session, audio) = begin(&options.session_id, Some(app))?;
    let mut updates = session.updates.subscribe();
    let worker = session.clone();
    tokio::spawn(async move { run(worker, endpoint, entry.secrets.api_key, task_id, request, audio).await });
    wait_ready(&mut updates).await.inspect_err(|_| consume(&session.id))
}

fn realtime_credentials(app: &AppHandle) -> CloudResult<ProviderEntry> {
    credentials::load(&credentials::root(app)?)?
        .providers
        .into_iter()
        .find(|entry| entry.config.provider == ProviderId::Aliyun)
        .filter(|entry| !entry.secrets.api_key.is_empty())
        .ok_or_else(|| CloudError::new("cloud_not_configured", "请先在设置 → 云端识别引擎 → 阿里云百炼中填写 API Key。"))
}

/// A local configuration check, not a network request or proof of service entitlement.
pub(crate) fn realtime_available(app: &AppHandle) -> bool {
    realtime_credentials(app)
        .and_then(|entry| live_protocol::endpoint(&entry.config))
        .is_ok()
}

pub(crate) fn realtime_languages() -> Vec<String> {
    live_protocol::languages()
}

/// Starts only after the phone is authenticated by handoff. Dropping this future
/// during task startup is safe because the session guard cancels the worker too.
pub(crate) async fn start_external(app: AppHandle, language: Option<String>) -> CloudResult<ExternalSession> {
    let task_id = uuid::Uuid::new_v4().to_string();
    let request = live_protocol::run_task(&task_id, language.as_deref())?;
    let entry = realtime_credentials(&app)?;
    let endpoint = live_protocol::endpoint(&entry.config)?;
    let mut external = spawn_external(endpoint, entry.secrets.api_key, task_id, request)?;
    wait_ready(&mut external.updates).await?;
    Ok(external)
}

fn spawn_external(endpoint: String, key: String, task_id: String, request: String) -> CloudResult<ExternalSession> {
    let (external, audio) = external_input()?;
    let worker = external.session.clone();
    tokio::spawn(async move { run(worker, endpoint, key, task_id, request, audio).await });
    Ok(external)
}

fn external_input() -> CloudResult<(ExternalSession, mpsc::Receiver<Vec<u8>>)> {
    let id = format!("live-{}", uuid::Uuid::new_v4());
    // No AppHandle: external snapshots are returned to the phone, never mistaken
    // for a microphone recording by the desktop's aliyun_realtime subscriber.
    let (session, receiver, audio) = begin_input(&id, None, false)?;
    Ok((
        ExternalSession {
            updates: session.updates.subscribe(),
            audio,
            session,
        },
        receiver,
    ))
}

async fn wait_ready(updates: &mut watch::Receiver<Snapshot>) -> CloudResult<()> {
    loop {
        let snapshot = updates.borrow_and_update().clone();
        if snapshot.stage == "listening" {
            return Ok(());
        }
        if let Some(error) = snapshot.failure {
            return Err(error);
        }
        if matches!(snapshot.stage, "finalizing" | "completed") {
            // A concurrent finish can overtake the ready notification. Never leave this RPC
            // waiting forever, or let the caller start recording into an already closed tap.
            return Err(cancelled_error());
        }
        if updates.changed().await.is_err() {
            return Err(network_error());
        }
    }
}

fn begin(id: &str, app: Option<AppHandle>) -> CloudResult<(Arc<Session>, mpsc::Receiver<Vec<u8>>)> {
    let (session, audio, _) = begin_input(id, app, true)?;
    Ok((session, audio))
}

fn begin_input(
    id: &str,
    app: Option<AppHandle>,
    capture: bool,
) -> CloudResult<(Arc<Session>, mpsc::Receiver<Vec<u8>>, Option<mpsc::Sender<Vec<u8>>>)> {
    let mut active = ACTIVE.lock().map_err(|_| CloudError::protocol())?;
    if active.is_some() {
        return Err(CloudError::new("cloud_live_busy", "已有实时转录会话，请先结束当前录音。"));
    }
    let mut cancelled = PRE_CANCELLED.lock().map_err(|_| CloudError::protocol())?;
    cancelled.retain(|_, time| time.elapsed() < Duration::from_secs(60));
    if cancelled.remove(id).is_some() {
        return Err(cancelled_error());
    }
    let (audio, sender) = if capture {
        (live_capture::create(id)?, None)
    } else {
        let (sender, receiver) = mpsc::channel(32);
        (receiver, Some(sender))
    };
    let initial = Snapshot {
        session_id: id.into(),
        stage: "connecting",
        segments: Vec::new(),
        partial: String::new(),
        error: None,
        failure: None,
    };
    let (updates, _) = watch::channel(initial);
    let session = Arc::new(Session {
        id: id.into(),
        cancel: CancellationToken::new(),
        finish: CancellationToken::new(),
        updates,
        app,
        capture,
    });
    *active = Some(session.clone());
    Ok((session, audio, sender))
}

#[tauri::command]
pub async fn aliyun_realtime_finish(session_id: String) -> CloudResult<LiveResult> {
    validate_id(&session_id)?;
    let session = session(&session_id)?;
    // The recording layer has already stopped its streams. Closing the tap flushes the last PCM
    // frame; the network worker then drains every queued frame before sending finish-task.
    live_capture::stop(&session_id);
    session.finish.cancel();
    let mut updates = session.updates.subscribe();
    let waiting = async {
        loop {
            let snapshot = updates.borrow_and_update().clone();
            if snapshot.done() {
                return snapshot.result();
            }
            if updates.changed().await.is_err() {
                return session.updates.borrow().result();
            }
        }
    };
    let result = match timeout(FINISH_TIMEOUT + WRITE_TIMEOUT, waiting).await {
        Ok(result) => result,
        Err(_) => {
            session.cancel.cancel();
            let mut result = session.updates.borrow().result();
            result.error = Some(timeout_error().message);
            result
        }
    };
    consume(&session_id);
    Ok(result)
}

#[tauri::command]
pub fn aliyun_realtime_abort(session_id: String) -> CloudResult<()> {
    validate_id(&session_id)?;
    // Registering and pre-cancelling share the same lock order. Otherwise a start could slip
    // between an unsuccessful lookup and insertion into PRE_CANCELLED, leaving a live socket.
    let mut active = ACTIVE.lock().map_err(|_| CloudError::protocol())?;
    if let Some(session) = active.as_ref().filter(|session| session.id == session_id) {
        session.cancel.cancel();
        live_capture::stop(&session_id);
        live_capture::release(&session_id);
        // Removing the registry entry immediately is safe: every worker cleanup is keyed by its
        // unique session ID, and cannot tear down a newer recording.
        *active = None;
    } else {
        let mut cancelled = PRE_CANCELLED.lock().map_err(|_| CloudError::protocol())?;
        cancelled.retain(|_, time| time.elapsed() < Duration::from_secs(60));
        if cancelled.len() < 64 {
            cancelled.insert(session_id, Instant::now());
        }
    }
    Ok(())
}

fn tls_connector() -> CloudResult<Connector> {
    // Other clients enable aws-lc-rs alongside ring. Choose per connection so
    // rustls never guesses an ambiguous process-wide provider and panics.
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|_| CloudError::new("cloud_live_tls", "无法初始化实时转录安全连接；本地录音会保留。"))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Connector::Rustls(tokio_rustls::TlsConnector::from(Arc::new(config))))
}

async fn connect(
    endpoint: &str,
    api_key: &str,
) -> CloudResult<WebSocketStream<tokio_websockets::MaybeTlsStream<tokio::net::TcpStream>>> {
    let authorization = http::HeaderValue::from_str(&format!("Bearer {api_key}")).map_err(|_| CloudError::http(401))?;
    let connector = tls_connector()?;
    let builder = ClientBuilder::new()
        .uri(endpoint)
        .map_err(|_| CloudError::protocol())?
        .connector(&connector)
        .limits(Limits::default().max_payload_len(Some(live_protocol::MAX_MESSAGE_BYTES)))
        .add_header(http::header::AUTHORIZATION, authorization)
        .map_err(|_| CloudError::protocol())?;
    let (socket, _) = builder.connect().await.map_err(|error| match error {
        tokio_websockets::Error::Upgrade(tokio_websockets::upgrade::Error::DidNotSwitchProtocols(status)) => {
            CloudError::http(status)
        }
        _ => network_error(),
    })?;
    Ok(socket)
}

async fn send<S: AsyncRead + AsyncWrite + Unpin>(
    socket: &mut WebSocketStream<S>,
    message: Message,
    cancel: &CancellationToken,
) -> CloudResult<()> {
    tokio::select! {
        _ = cancel.cancelled() => Err(cancelled_error()),
        result = timeout(WRITE_TIMEOUT, socket.send(message)) => result.map_err(|_| timeout_error())?.map_err(|_| network_error()),
    }
}

async fn incoming<S: AsyncRead + AsyncWrite + Unpin>(
    socket: &mut WebSocketStream<S>,
    text: &mut TextState,
    task_id: &str,
) -> CloudResult<Event> {
    loop {
        let message = socket.next().await.ok_or_else(network_error)?.map_err(|_| network_error())?;
        if message.is_close() {
            return Err(network_error());
        }
        if let Some(message) = message.as_text() {
            return text.apply(message, task_id);
        }
        // Ping/pong control frames are handled by tokio-websockets. Audio output is not expected.
        if message.is_binary() {
            return Err(CloudError::protocol());
        }
    }
}

async fn run(
    session: Arc<Session>,
    endpoint: String,
    key: String,
    task_id: String,
    request: String,
    audio: mpsc::Receiver<Vec<u8>>,
) {
    let mut text = TextState::default();
    session.publish("connecting", &text, None);
    let operation = async {
        let socket = timeout(CONNECT_TIMEOUT, connect(&endpoint, &key))
            .await
            .map_err(|_| timeout_error())??;
        // The API key is needed only for the HTTP handshake, never put it in a task payload.
        drive(socket, &session, &task_id, &request, audio, &mut text).await
    };
    let result = tokio::select! {
        _ = session.cancel.cancelled() => Err(cancelled_error()),
        result = operation => result,
    };
    // The failed stream releases its tap; WAV capture continues independently until the user stops.
    if session.capture {
        live_capture::stop(&session.id);
        live_capture::release(&session.id);
    }
    session.publish(if result.is_ok() { "completed" } else { "error" }, &text, result.err());
}

async fn drive<S: AsyncRead + AsyncWrite + Unpin>(
    socket: WebSocketStream<S>,
    session: &Session,
    task_id: &str,
    request: &str,
    audio: mpsc::Receiver<Vec<u8>>,
    text: &mut TextState,
) -> CloudResult<()> {
    drive_with_timeouts(
        socket,
        session,
        task_id,
        request,
        audio,
        text,
        [CONNECT_TIMEOUT, FINISH_TIMEOUT, MAX_SESSION],
    )
    .await
}

async fn drive_with_timeouts<S: AsyncRead + AsyncWrite + Unpin>(
    mut socket: WebSocketStream<S>,
    session: &Session,
    task_id: &str,
    request: &str,
    mut audio: mpsc::Receiver<Vec<u8>>,
    text: &mut TextState,
    [startup_timeout, finish_timeout, session_timeout]: [Duration; 3],
) -> CloudResult<()> {
    let started = async {
        send(&mut socket, Message::text(request.to_owned()), &session.cancel).await?;
        match incoming(&mut socket, text, task_id).await? {
            Event::Started => Ok(()),
            _ => Err(CloudError::protocol()),
        }
    };
    tokio::select! {
        _ = session.cancel.cancelled() => return Err(cancelled_error()),
        result = timeout(startup_timeout, started) => result.map_err(|_| timeout_error())??,
    }
    session.publish("listening", text, None);
    let lifetime = tokio::time::sleep(session_timeout);
    tokio::pin!(lifetime);
    let mut finalizing = false;
    let mut finished_sending = false;
    let finish_deadline = tokio::time::sleep(session_timeout);
    tokio::pin!(finish_deadline);
    loop {
        tokio::select! {
            _ = session.cancel.cancelled() => return Err(cancelled_error()),
            _ = &mut lifetime => return Err(CloudError::new("cloud_live_limit", "实时转录达到 4 小时，请结束本次录音并新建任务。")),
            _ = &mut finish_deadline, if finalizing => return Err(timeout_error()),
            _ = session.finish.cancelled(), if !finalizing => {
                finalizing = true;
                finish_deadline.as_mut().reset(tokio::time::Instant::now() + finish_timeout);
                session.publish("finalizing", text, None);
            },
            frame = audio.recv(), if !finished_sending => {
                if session.capture && live_capture::failed(&session.id) { return Err(buffer_error()); }
                match frame {
                    Some(frame) => {
                        if !session.capture && (frame.is_empty() || frame.len() > MAX_PCM_FRAME_BYTES || frame.len() % 2 != 0) {
                            return Err(CloudError::new("cloud_live_audio", "实时音频帧格式不正确。"));
                        }
                        send(&mut socket, Message::binary(frame), &session.cancel).await?;
                    },
                    None => {
                        if !finalizing {
                            finalizing = true;
                            finish_deadline.as_mut().reset(tokio::time::Instant::now() + finish_timeout);
                            session.publish("finalizing", text, None);
                        }
                        send(&mut socket, Message::text(live_protocol::finish_task(task_id)), &session.cancel).await?;
                        finished_sending = true;
                    }
                }
            },
            event = incoming(&mut socket, text, task_id) => match event? {
                Event::Changed => session.publish(if finalizing { "finalizing" } else { "listening" }, text, None),
                Event::Finished if finished_sending => return Ok(()),
                Event::Finished | Event::Started => return Err(CloudError::protocol()),
                Event::Ignored => (),
            },
        }
    }
}

#[cfg(test)]
#[path = "live_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "live_external_tests.rs"]
mod external_tests;
