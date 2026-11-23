use super::*;
use serde_json::json;
use tokio_websockets::{ClientBuilder, WebSocketStream};

fn header(origin: &str, path: &str) -> String {
    format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:19527\r\nOrigin: {origin}\r\n\r\n")
}

#[test]
fn opening_requires_private_path_and_extension_origin() {
    assert!(valid_opening(
        &header("chrome-extension://hchobocdmclopcbnibdnoafilagadion", "/private"),
        "/private"
    ));
    assert!(valid_opening(&header("moz-extension://uuid", "/private"), "/private"));
    assert!(!valid_opening(&header("https://example.com", "/private"), "/private"));
    assert!(!valid_opening(&header("null", "/private"), "/private"));
    assert!(!valid_opening(
        &header("chrome-extension://extensionid", "/other"),
        "/private"
    ));
    assert!(!valid_opening(
        &header("chrome-extension://extensionid/path", "/private"),
        "/private"
    ));
    assert!(!valid_opening(
        &header("chrome-extension://extensionid", "/private").replace("127.0.0.1:19527", "evil.example"),
        "/private"
    ));
    assert!(!valid_opening(
        "GET /private HTTP/1.1\r\nHost: 127.0.0.1:19527\r\n\r\n",
        "/private"
    ));
}

async fn peer() -> (
    Arc<Bridge>,
    WebSocketStream<tokio_websockets::MaybeTlsStream<TcpStream>>,
    tokio::task::JoinHandle<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}/test", listener.local_addr().unwrap());
    let bridge = Arc::new(Bridge {
        read_timeout: Duration::from_millis(80),
        write_timeout: Duration::from_millis(80),
        ..Bridge::new("only-a-local-fixture-token".into())
    });
    let server_bridge = bridge.clone();
    let (ready, initialized) = oneshot::channel();
    let task = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let (_, socket) = ServerBuilder::new().accept(stream).await.unwrap();
        let (sender, requests) = mpsc::channel(4);
        *server_bridge.peer.lock().await = Some(Peer {
            id: Uuid::new_v4(),
            sender,
        });
        ready.send(()).unwrap();
        connection_loop(socket, requests, server_bridge).await;
    });
    let (client, _) = ClientBuilder::new().uri(&endpoint).unwrap().connect().await.unwrap();
    initialized.await.unwrap();
    (bridge, client, task)
}

#[tokio::test]
async fn websocket_envelope_has_token_and_correlated_method() {
    let (bridge, mut client, task) = peer().await;
    let request_bridge = bridge.clone();
    let request = tokio::spawn(async move { request_bridge.request(protocol::auth_request(), false).await });
    let message = client.next().await.unwrap().unwrap();
    let parsed: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
    assert_eq!(parsed["method"], "checkAuth");
    assert_eq!(parsed["params"], json!({"platform":"csdn"}));
    assert_eq!(parsed["token"], "only-a-local-fixture-token");
    client
        .send(Message::text(
            json!({"id":parsed["id"],"result":{"isAuthenticated":true,"username":"test"}}).to_string(),
        ))
        .await
        .unwrap();
    let auth = protocol::auth_result(request.await.unwrap().unwrap()).unwrap();
    assert!(auth.authenticated);
    assert_eq!(auth.username.as_deref(), Some("test"));
    task.abort();
}

#[tokio::test]
async fn all_destinations_use_one_write_and_keep_independent_results() {
    use super::super::{save_drafts, DraftArticle, SharePlatform};
    let (bridge, mut client, task) = peer().await;
    let request = tokio::spawn(async move {
        save_drafts(
            &bridge,
            vec![SharePlatform::Csdn, SharePlatform::Zhihu, SharePlatform::Juejin],
            DraftArticle {
                title: "仅本地测试".into(),
                text: "模拟正文，不会发送给真实平台。".into(),
            },
        )
        .await
    });
    for platform in ["csdn", "zhihu", "juejin"] {
        let message = client.next().await.unwrap().unwrap();
        let parsed: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
        assert_eq!(parsed["method"], "checkAuth");
        assert_eq!(parsed["params"]["platform"], platform);
        client
            .send(Message::text(
                json!({"id":parsed["id"],"result":{"isAuthenticated":true}}).to_string(),
            ))
            .await
            .unwrap();
    }
    let message = client.next().await.unwrap().unwrap();
    let parsed: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
    assert_eq!(parsed["method"], "syncArticle");
    assert_eq!(parsed["params"]["platforms"], json!(["csdn", "zhihu", "juejin"]));
    assert_eq!(parsed["params"]["draftOnly"], true);
    client
        .send(Message::text(
            json!({"id":parsed["id"],"result":{"results":[
                {"platform":"csdn","success":true,"draftOnly":true,"postUrl":"https://editor.csdn.net/md?articleId=1"},
                {"platform":"zhihu","success":false,"error":"failed after draft creation"},
                {"platform":"juejin","success":true,"draftOnly":true,"postUrl":"https://juejin.cn/editor/drafts/3"}
            ]}})
            .to_string(),
        ))
        .await
        .unwrap();
    let result = serde_json::to_value(request.await.unwrap().unwrap()).unwrap();
    assert_eq!(result["results"][0]["status"], "saved");
    assert_eq!(result["results"][1]["status"], "uncertain");
    assert_eq!(result["results"][2]["status"], "saved");
    assert!(timeout(Duration::from_millis(30), client.next()).await.is_err());
    task.abort();
}

#[tokio::test]
async fn signed_out_destination_does_not_block_other_drafts_or_receive_a_write() {
    use super::super::{save_drafts, DraftArticle, SharePlatform};
    let (bridge, mut client, task) = peer().await;
    let request = tokio::spawn(async move {
        save_drafts(
            &bridge,
            vec![SharePlatform::Zhihu, SharePlatform::Csdn, SharePlatform::Juejin],
            DraftArticle {
                title: "仅本地测试".into(),
                text: "模拟正文".into(),
            },
        )
        .await
    });
    for platform in ["zhihu", "csdn", "juejin"] {
        let message = client.next().await.unwrap().unwrap();
        let parsed: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
        assert_eq!(parsed["method"], "checkAuth");
        assert_eq!(parsed["params"]["platform"], platform);
        client
            .send(Message::text(
                json!({"id":parsed["id"],"result":{"isAuthenticated":platform != "zhihu"}}).to_string(),
            ))
            .await
            .unwrap();
    }
    let message = client.next().await.unwrap().unwrap();
    let parsed: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
    assert_eq!(parsed["method"], "syncArticle");
    assert_eq!(parsed["params"]["platforms"], json!(["csdn", "juejin"]));
    client
        .send(Message::text(
            json!({"id":parsed["id"],"result":{"results":[
                {"platform":"juejin","success":true,"draftOnly":true,"postUrl":"https://juejin.cn/editor/drafts/3"},
                {"platform":"csdn","success":true,"draftOnly":true,"postUrl":"https://editor.csdn.net/md?articleId=1"}
            ]}})
            .to_string(),
        ))
        .await
        .unwrap();
    let result = serde_json::to_value(request.await.unwrap().unwrap()).unwrap();
    assert_eq!(result["results"][0]["platform"], "zhihu");
    assert_eq!(result["results"][0]["status"], "failed");
    assert_eq!(result["results"][0]["error"]["code"], "share_not_authenticated");
    assert_eq!(result["results"][1]["status"], "saved");
    assert_eq!(result["results"][2]["status"], "saved");
    assert!(timeout(Duration::from_millis(30), client.next()).await.is_err());
    task.abort();
}

#[tokio::test]
async fn token_rejection_is_safe_and_never_echoes_extension_error() {
    let (bridge, mut client, task) = peer().await;
    let request = tokio::spawn(async move { bridge.request(protocol::auth_request(), false).await });
    let message = client.next().await.unwrap().unwrap();
    let parsed: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
    client
        .send(Message::text(
            json!({"id":parsed["id"],"error":{"code":403,"message":"secret supplied by extension"}}).to_string(),
        ))
        .await
        .unwrap();
    let error = request.await.unwrap().unwrap_err();
    assert_eq!(error.code, "share_token_rejected");
    assert!(!serde_json::to_string(&error).unwrap().contains("secret supplied"));
    task.abort();
}

#[tokio::test]
async fn unknown_response_and_timeout_after_write_do_not_automatically_retry() {
    for wrong_id in [false, true] {
        let (bridge, mut client, task) = peer().await;
        let request_bridge = bridge.clone();
        let request = tokio::spawn(async move {
            request_bridge
                .request(
                    protocol::draft_request(super::super::DraftArticle {
                        title: "测试".into(),
                        text: "正文".into(),
                    })
                    .unwrap(),
                    true,
                )
                .await
        });
        let message = client.next().await.unwrap().unwrap();
        let parsed: Value = serde_json::from_str(message.as_text().unwrap()).unwrap();
        assert_eq!(parsed["method"], "syncArticle");
        assert_eq!(parsed["params"]["platforms"], json!(["csdn"]));
        assert_eq!(parsed["params"]["draftOnly"], true);
        if wrong_id {
            client
                .send(Message::text(json!({"id":"wrong-id","result":{}}).to_string()))
                .await
                .unwrap();
        }
        assert_eq!(request.await.unwrap().unwrap_err().code, "share_result_uncertain");
        let next = timeout(Duration::from_millis(200), client.next()).await;
        assert!(matches!(next, Ok(None) | Ok(Some(Ok(_)))));
        if let Ok(Some(Ok(message))) = next {
            assert!(message.is_close());
        }
        task.abort();
    }
}

#[tokio::test]
async fn disconnect_after_article_send_is_uncertain() {
    let (bridge, mut client, task) = peer().await;
    let request = tokio::spawn(async move {
        bridge
            .request(
                protocol::draft_request(super::super::DraftArticle {
                    title: "测试".into(),
                    text: "正文".into(),
                })
                .unwrap(),
                true,
            )
            .await
    });
    client.next().await.unwrap().unwrap();
    client.close().await.unwrap();
    assert_eq!(request.await.unwrap().unwrap_err().code, "share_result_uncertain");
    task.abort();
}

#[tokio::test]
async fn missing_token_and_missing_extension_do_not_send_anything() {
    let bridge = Bridge::new(String::new());
    assert_eq!(
        bridge.request(protocol::auth_request(), false).await.unwrap_err().code,
        "share_token_missing"
    );
    bridge.set_token("only-local-fixture-token".into()).await;
    assert_eq!(
        bridge.request(protocol::auth_request(), false).await.unwrap_err().code,
        "share_disconnected"
    );
}

#[tokio::test]
async fn production_server_accepts_only_matching_extension_and_clears_closed_peer() {
    // Keep the production HTTP Host contract while opening only ephemeral loopback sockets.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let bridge = Arc::new(Bridge::new("only-local-fixture-token".into()));
    let server = tokio::spawn(serve(listener, bridge.clone(), "/private".into()));
    let browser = ClientBuilder::new()
        .uri("ws://127.0.0.1:19527/private")
        .unwrap()
        .add_header(http::header::ORIGIN, http::HeaderValue::from_static("https://example.com"))
        .unwrap();
    assert!(browser.connect_on(TcpStream::connect(address).await.unwrap()).await.is_err());
    assert!(!bridge.connected().await);
    let extension = ClientBuilder::new()
        .uri("ws://127.0.0.1:19527/private")
        .unwrap()
        .add_header(
            http::header::ORIGIN,
            http::HeaderValue::from_static("chrome-extension://extensionid"),
        )
        .unwrap();
    let (mut client, _) = extension
        .connect_on(TcpStream::connect(address).await.unwrap())
        .await
        .unwrap();
    timeout(Duration::from_secs(1), async {
        while !bridge.connected().await {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    client.close().await.unwrap();
    timeout(Duration::from_secs(1), async {
        while bridge.connected().await {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    server.abort();
    bridge.stop();
}
