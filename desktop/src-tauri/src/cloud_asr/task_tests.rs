//! Local HTTP contract tests: no vendor accounts, credentials or paid requests.
use super::{task::TaskContext, types::ProviderId};
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
};
use tokio_util::sync::CancellationToken;

fn context() -> TaskContext {
    let mut ctx = TaskContext::new(
        format!("cloud-{}", uuid::Uuid::new_v4()),
        ProviderId::Tencent,
        None,
        CancellationToken::new(),
    )
    .unwrap();
    // Tests must never depend on the workstation's proxy or system networking settings.
    ctx.client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(1))
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap();
    ctx
}

async fn local_server() -> (TcpListener, String) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    (listener, url)
}

async fn accept_request(listener: TcpListener) -> TcpStream {
    let (mut socket, _) = tokio::time::timeout(Duration::from_secs(3), listener.accept())
        .await
        .unwrap()
        .unwrap();
    let mut bytes = Vec::new();
    loop {
        let mut buffer = [0; 1024];
        let count = socket.read(&mut buffer).await.unwrap();
        assert!(count > 0, "client closed before sending request headers");
        bytes.extend_from_slice(&buffer[..count]);
        assert!(bytes.len() < 16 * 1024, "unexpectedly large local test request");
        if bytes.windows(4).any(|value| value == b"\r\n\r\n") {
            return socket;
        }
    }
}

#[tokio::test]
async fn cancellation_interrupts_an_in_flight_request_before_response_headers() {
    let (listener, url) = local_server().await;
    let (accepted_tx, accepted_rx) = oneshot::channel();
    let server = tokio::spawn(async move {
        let _socket = accept_request(listener).await;
        accepted_tx.send(()).unwrap();
        futures_util::future::pending::<()>().await;
    });
    let ctx = context();
    let cancel = ctx.cancel.clone();
    let trigger = tokio::spawn(async move {
        accepted_rx.await.unwrap();
        cancel.cancel();
    });
    let error = tokio::time::timeout(Duration::from_secs(1), ctx.send(ctx.client.get(url)))
        .await
        .expect("cancellation must not wait for the HTTP timeout")
        .unwrap_err();
    assert_eq!(error.code, "cancelled");
    trigger.await.unwrap();
    server.abort();
}

#[tokio::test]
async fn cancellation_interrupts_a_response_body_that_stalls_mid_json() {
    let (listener, url) = local_server().await;
    let server = tokio::spawn(async move {
        let mut socket = accept_request(listener).await;
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10000\r\nConnection: close\r\n\r\n{\"result\":")
            .await
            .unwrap();
        futures_util::future::pending::<()>().await;
    });
    let ctx = context();
    let response = ctx.send(ctx.client.get(url)).await.unwrap();
    let read = ctx.json(response);
    tokio::pin!(read);
    assert!(tokio::time::timeout(Duration::from_millis(20), &mut read).await.is_err());
    ctx.cancel.cancel();
    let error = tokio::time::timeout(Duration::from_secs(1), read)
        .await
        .expect("body read must stop when its task is cancelled")
        .unwrap_err();
    assert_eq!(error.code, "cancelled");
    server.abort();
}

#[tokio::test]
async fn oversized_json_is_bounded_even_when_the_server_streams_valid_json() {
    let (listener, url) = local_server().await;
    let server = tokio::spawn(async move {
        let mut socket = accept_request(listener).await;
        const LIMIT: usize = 16 * 1024 * 1024;
        let headers = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            LIMIT + 2
        );
        socket.write_all(headers.as_bytes()).await.unwrap();
        socket.write_all(b"\"").await.unwrap();
        let chunk = [b'a'; 64 * 1024];
        for _ in 0..LIMIT / chunk.len() {
            if socket.write_all(&chunk).await.is_err() {
                return;
            }
        }
        let _ = socket.write_all(b"\"").await;
    });
    let ctx = context();
    let response = ctx.send(ctx.client.get(url)).await.unwrap();
    let error = ctx.json(response).await.unwrap_err();
    assert_eq!(error.code, "cloud_invalid_response");
    server.await.unwrap();
}

#[tokio::test]
async fn http_rejection_never_exposes_response_text_or_signed_request_url() {
    let (listener, url) = local_server().await;
    let server = tokio::spawn(async move {
        let mut socket = accept_request(listener).await;
        let raw = "SESSDATA=body-secret api-key=body-api-key https://signed.example/audio?signature=body-signature";
        let response = format!(
            "HTTP/1.1 429 Too Many Requests\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{raw}",
            raw.len()
        );
        socket.write_all(response.as_bytes()).await.unwrap();
    });
    let ctx = context();
    let response = ctx
        .send(ctx.client.get(format!("{url}/audio?signature=request-secret")))
        .await
        .unwrap();
    let error = ctx.json(response).await.unwrap_err();
    assert_eq!(error.code, "cloud_rate_limited");
    let exported = serde_json::to_string(&error).unwrap();
    for value in [
        "body-secret",
        "body-api-key",
        "body-signature",
        "request-secret",
        "signed.example",
    ] {
        assert!(!exported.contains(value));
        assert!(!format!("{error:?}").contains(value));
    }
    server.await.unwrap();
}
