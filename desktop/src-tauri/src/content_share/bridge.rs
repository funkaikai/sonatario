//! Bounded, loopback-only transport. It never retries article writes.
use super::{protocol, ShareError, ShareResult};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::{
    sync::{Arc, Mutex as StdMutex},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{mpsc, oneshot, Mutex},
    task::AbortHandle,
    time::timeout,
};
use tokio_websockets::{Limits, Message, ServerBuilder, WebSocketStream};
use uuid::Uuid;

const MAX_HEADER: usize = 8192;
const READ_TIMEOUT: Duration = Duration::from_secs(35);
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
const IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);

struct Pending {
    params: protocol::Params,
    writing: bool,
    reply: oneshot::Sender<ShareResult<Value>>,
}

#[derive(Clone)]
struct Peer {
    id: Uuid,
    sender: mpsc::Sender<Pending>,
}

pub struct Bridge {
    token: Mutex<String>,
    peer: Mutex<Option<Peer>>,
    connection: StdMutex<Option<AbortHandle>>,
    read_timeout: Duration,
    write_timeout: Duration,
}

impl Bridge {
    pub fn new(token: String) -> Self {
        Self {
            token: Mutex::new(token),
            peer: Mutex::new(None),
            connection: StdMutex::new(None),
            read_timeout: READ_TIMEOUT,
            write_timeout: WRITE_TIMEOUT,
        }
    }

    pub fn stop(&self) {
        if let Ok(mut connection) = self.connection.lock() {
            if let Some(connection) = connection.take() {
                connection.abort();
            }
        }
    }

    pub async fn set_token(&self, token: String) {
        *self.token.lock().await = token;
    }

    pub async fn connected(&self) -> bool {
        self.peer.lock().await.as_ref().is_some_and(|peer| !peer.sender.is_closed())
    }

    pub async fn request(&self, params: protocol::Params, writing: bool) -> ShareResult<Value> {
        if self.token.lock().await.is_empty() {
            return Err(ShareError::new(
                "share_token_missing",
                "请先填写 Wechatsync 扩展设置中的 Token 并保存连接配置。",
            ));
        }
        let peer = self
            .peer
            .lock()
            .await
            .as_ref()
            .cloned()
            .ok_or_else(ShareError::disconnected)?;
        let (reply, result) = oneshot::channel();
        peer.sender
            .try_send(Pending { params, writing, reply })
            .map_err(|_| ShareError::new("share_connection_busy", "扩展连接忙碌或已断开，请稍后重新检查连接。"))?;
        result.await.unwrap_or_else(|_| {
            Err(if writing {
                ShareError::uncertain()
            } else {
                ShareError::disconnected()
            })
        })
    }
}

/// Read only a bounded HTTP opening handshake; never allocate an unbounded header buffer.
async fn opening(stream: &TcpStream, path: &str) -> bool {
    let mut bytes = [0; MAX_HEADER + 1];
    loop {
        let Ok(size) = stream.peek(&mut bytes).await else {
            return false;
        };
        if size == 0 || size > MAX_HEADER {
            return false;
        }
        let Ok(header) = std::str::from_utf8(&bytes[..size]) else {
            return false;
        };
        if header.contains("\r\n\r\n") {
            return valid_opening(header, path);
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn valid_opening(header: &str, path: &str) -> bool {
    let Some((header, _)) = header.split_once("\r\n\r\n") else {
        return false;
    };
    let mut lines = header.split("\r\n");
    if lines.next() != Some(format!("GET {path} HTTP/1.1").as_str()) {
        return false;
    }
    let mut origin = None;
    let mut host = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            return false;
        };
        if name.eq_ignore_ascii_case("origin") {
            if origin.replace(value.trim()).is_some() {
                return false;
            }
        }
        if name.eq_ignore_ascii_case("host") {
            if host.replace(value.trim()).is_some() {
                return false;
            }
        }
    }
    let Some(origin) = origin.and_then(|value| url::Url::parse(value).ok()) else {
        return false;
    };
    host == Some("127.0.0.1:19527")
        && matches!(origin.scheme(), "chrome-extension" | "moz-extension")
        && origin.host_str().is_some_and(|host| !host.is_empty())
        && origin.port().is_none()
        && origin.username().is_empty()
        && origin.password().is_none()
        && origin.query().is_none()
        && origin.fragment().is_none()
        && matches!(origin.path(), "" | "/")
}

pub async fn serve(listener: TcpListener, bridge: Arc<Bridge>, path: String) {
    while let Ok((stream, address)) = listener.accept().await {
        if !address.ip().is_loopback() || bridge.connected().await {
            continue;
        }
        if !timeout(Duration::from_secs(5), opening(&stream, &path))
            .await
            .unwrap_or(false)
        {
            continue;
        }
        let builder = ServerBuilder::new().limits(Limits::default().max_payload_len(Some(128 * 1024)));
        let Ok(Ok((_, socket))) = timeout(Duration::from_secs(5), builder.accept(stream)).await else {
            continue;
        };
        let (sender, requests) = mpsc::channel(4);
        let id = Uuid::new_v4();
        *bridge.peer.lock().await = Some(Peer { id, sender });
        let connection_bridge = bridge.clone();
        let task = tokio::spawn(async move {
            connection_loop(socket, requests, connection_bridge.clone()).await;
            let mut peer = connection_bridge.peer.lock().await;
            if peer.as_ref().is_some_and(|peer| peer.id == id) {
                peer.take();
            }
        });
        if let Ok(mut connection) = bridge.connection.lock() {
            *connection = Some(task.abort_handle());
        }
    }
}

async fn connection_loop(mut socket: WebSocketStream<TcpStream>, mut requests: mpsc::Receiver<Pending>, bridge: Arc<Bridge>) {
    loop {
        tokio::select! {
            request = requests.recv() => {
                let Some(request) = request else { break; };
                if request.reply.is_closed() { continue; }
                let response = exchange(&mut socket, &bridge, request.params, request.writing).await;
                let close = response.as_ref().is_err_and(|error| matches!(error.code, "share_result_uncertain" | "share_disconnected" | "share_timeout"));
                let _ = request.reply.send(response);
                if close { break; }
            }
            incoming = timeout(IDLE_TIMEOUT, socket.next()) => {
                match incoming {
                    Ok(Some(Ok(message))) if !message.is_close() => {
                        // Any unexpected idle text/binary payload indicates an incompatible peer.
                        if message.is_text() || message.is_binary() { break; }
                    }
                    _ => break,
                }
            }
        }
    }
    let _ = timeout(Duration::from_secs(1), socket.close()).await;
}

async fn exchange(
    socket: &mut WebSocketStream<TcpStream>,
    bridge: &Bridge,
    params: protocol::Params,
    writing: bool,
) -> ShareResult<Value> {
    let id = Uuid::new_v4().to_string();
    let request = protocol::Request {
        id: id.clone(),
        method: protocol::method(&params),
        token: bridge.token.lock().await.clone(),
        params,
    };
    let bytes = serde_json::to_string(&request)
        .map_err(|_| ShareError::new("share_invalid_request", "无法准备草稿请求，请重新打开转发窗口。"))?;
    let duration = if writing { bridge.write_timeout } else { bridge.read_timeout };
    let result = timeout(duration, async {
        socket.send(Message::text(bytes)).await.map_err(|_| ())?;
        loop {
            let Some(Ok(message)) = socket.next().await else {
                return Err(());
            };
            if message.is_close() || message.is_binary() {
                return Err(());
            }
            let Some(text) = message.as_text() else {
                continue;
            };
            let response: protocol::Response = serde_json::from_str(text).map_err(|_| ())?;
            if response.id != id {
                return Err(());
            }
            return Ok(match response.error {
                Some(error) => Err(protocol::response_error(error, writing)),
                None => response.result.ok_or_else(|| {
                    if writing {
                        ShareError::uncertain()
                    } else {
                        ShareError::new("share_invalid_response", "浏览器扩展返回的数据无法识别，请更新扩展后重试。")
                    }
                }),
            });
        }
    })
    .await;
    match result {
        Ok(Ok(response)) => response,
        _ if writing => Err(ShareError::uncertain()),
        Err(_) => Err(ShareError::new(
            "share_timeout",
            "检查账号超时，请确认扩展已连接并在浏览器中登录对应平台。",
        )),
        _ => Err(ShareError::disconnected()),
    }
}

#[cfg(test)]
#[path = "bridge_tests.rs"]
mod tests;
