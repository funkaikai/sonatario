use super::*;
use serde_json::{json, Value};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
use tokio_websockets::ServerBuilder;

const ID: &str = "test-task";

#[tokio::test]
async fn wss_transport_failure_returns_error_without_panicking() {
    // Unlike ws:// protocol mocks, this exercises the production TLS setup.
    // A peer closing during TLS must be an ordinary error, never a process abort.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("wss://{}/stream", listener.local_addr().unwrap());
    let peer = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut record = [0; 5];
        stream.read_exact(&mut record).await.unwrap();
        assert_eq!(record[0], 0x16, "the client must send a TLS handshake, not plaintext");
        assert_eq!(record[1], 0x03);
    });
    let outcome = timeout(Duration::from_secs(3), connect(&endpoint, "test-key")).await;
    let error = match outcome.expect("TLS setup must finish within the timeout") {
        Err(error) => error,
        Ok(_) => panic!("a peer closing during TLS cannot establish a WebSocket"),
    };
    assert_eq!(error.code, "cloud_network");
    peer.await.unwrap();
}

fn result(id: u64, text: &str, final_result: bool) -> String {
    json!({"header": {"task_id": ID, "event": "result-generated"},
        "payload": {"output": {"sentence": {"sentence_id": id, "text": text, "sentence_end": final_result,
            "begin_time": 101, "end_time": if final_result {json!(209)} else {Value::Null} }}}})
    .to_string()
}

fn event(kind: &str) -> String {
    json!({"header": {"task_id": ID, "event": kind}, "payload": {}}).to_string()
}

fn testing_session() -> Session {
    let (updates, _) = watch::channel(Snapshot {
        session_id: "live-00000000-0000-0000-0000-000000000001".into(),
        stage: "connecting",
        segments: Vec::new(),
        partial: String::new(),
        error: None,
        failure: None,
    });
    Session {
        id: "live-00000000-0000-0000-0000-000000000001".into(),
        cancel: CancellationToken::new(),
        finish: CancellationToken::new(),
        updates,
        app: None,
        capture: false,
    }
}

#[test]
fn streaming_model_and_monophonic_pcm_use_the_documented_task_envelope() {
    let message: Value = serde_json::from_str(&live_protocol::run_task(ID, Some("zh")).unwrap()).unwrap();
    assert_eq!(message["header"]["action"], "run-task");
    assert_eq!(message["header"]["streaming"], "duplex");
    assert_eq!(message["payload"]["model"], live_protocol::MODEL);
    assert_eq!(message["payload"]["parameters"]["sample_rate"], 16000);
    assert_eq!(message["payload"]["parameters"]["format"], "pcm");
    assert_eq!(message["payload"]["parameters"]["language_hints"], json!(["zh"]));
    assert!(live_protocol::run_task(ID, Some("zh\r\nsecret")).is_err());
    assert!(message["payload"].get("api_key").is_none());
    for language in ["Chinese", "chinese", "zh", "zh-CN", "cantonese"] {
        let message: Value = serde_json::from_str(&live_protocol::run_task(ID, Some(language)).unwrap()).unwrap();
        assert_eq!(message["payload"]["parameters"]["language_hints"], json!(["zh"]));
    }
    for language in ["", "auto", "unknown", "hebrew", "haitian creole", "unsupported-123"] {
        let message: Value = serde_json::from_str(&live_protocol::run_task(ID, Some(language)).unwrap()).unwrap();
        assert!(message["payload"]["parameters"].get("language_hints").is_none());
    }
}

#[test]
fn endpoint_and_session_ids_cannot_inject_hosts_or_arbitrary_capture_keys() {
    let mut config = ProviderConfig::default_for(ProviderId::Aliyun);
    assert_eq!(
        live_protocol::endpoint(&config).unwrap(),
        "wss://dashscope.aliyuncs.com/api-ws/v1/inference"
    );
    config.workspace_id = "workspace-123".into();
    assert!(live_protocol::endpoint(&config)
        .unwrap()
        .starts_with("wss://workspace-123.cn-beijing.maas.aliyuncs.com/"));
    for workspace in ["evil.com", "a/b", "a@evil", "-abc", "abc-"] {
        config.workspace_id = workspace.into();
        assert!(live_protocol::endpoint(&config).is_err());
    }
    config.region = "singapore".into();
    assert!(live_protocol::endpoint(&config).is_err());
    assert!(validate_id("live-00000000-0000-0000-0000-000000000001").is_ok());
    for id in ["../recording", "live-INVALID", "cloud-00000000-0000-0000-0000-000000000001"] {
        assert!(validate_id(id).is_err());
    }
}

#[tokio::test]
async fn cancellation_before_registration_prevents_start_and_releases_registered_sessions() {
    let _guard = TEST_SESSION_LOCK.lock().await;
    let id = format!("live-{}", uuid::Uuid::new_v4());
    aliyun_realtime_abort(id.clone()).unwrap();
    let error = match begin(&id, None) {
        Err(error) => error,
        Ok(_) => panic!("a pre-cancelled start must not create capture state"),
    };
    assert_eq!(error.code, "cancelled");
    let session = Arc::new(testing_session());
    *ACTIVE.lock().unwrap() = Some(session.clone());
    aliyun_realtime_abort(session.id.clone()).unwrap();
    assert!(session.cancel.is_cancelled());
    assert!(ACTIVE.lock().unwrap().is_none());
    // Repeated abort is safe even after the session was removed.
    aliyun_realtime_abort(session.id.clone()).unwrap();
}

#[test]
fn partials_are_replaced_and_final_duplicates_do_not_append_or_revert_text() {
    let mut text = TextState::default();
    assert_eq!(text.apply(&result(1, "你", false), ID).unwrap(), Event::Changed);
    assert_eq!(text.apply(&result(1, "你好", false), ID).unwrap(), Event::Changed);
    assert_eq!(text.partial, "你好");
    assert!(text.segments().is_empty());
    text.apply(&result(1, "你好。", true), ID).unwrap();
    text.apply(&result(1, "你好。", true), ID).unwrap();
    assert_eq!(text.segments().len(), 1);
    assert_eq!(
        (text.segments()[0].start, text.segments()[0].stop, text.segments()[0].speaker),
        (10, 21, None)
    );
    assert!(text.partial.is_empty());
    assert_eq!(text.apply(&result(1, "过期假设", false), ID).unwrap(), Event::Ignored);
    text.apply(&result(2, "下一句", false), ID).unwrap();
    text.apply(&result(1, "已修正。", true), ID).unwrap();
    assert_eq!(text.partial, "下一句");
    assert_eq!(text.segments()[0].text, "已修正。");
}

#[test]
fn rejects_unrelated_malformed_unbounded_or_credential_echoing_results() {
    let mut text = TextState::default();
    assert!(text.apply(&event("task-started"), "other").is_err());
    assert!(text.apply("{}", ID).is_err());
    let mut malformed: Value = serde_json::from_str(&result(1, "内容", true)).unwrap();
    malformed["payload"]["output"]["sentence"]["begin_time"] = json!(-1);
    assert!(text.apply(&malformed.to_string(), ID).is_err());
    assert!(text.apply(&result(1, &"x".repeat(33 * 1024), true), ID).is_err());
    assert!(text.apply(&result(16_001, "x", true), ID).is_err());
    let denied =
        json!({"header": {"task_id": ID, "event": "task-failed", "error_code": "InvalidApiKey", "error_message": "key-secret"}});
    let error = text.apply(&denied.to_string(), ID).unwrap_err();
    assert_eq!(error.code, "cloud_auth");
    assert!(!error.message.contains("key-secret"));
    let heartbeat = json!({"header": {"task_id": ID, "event": "result-generated"}, "payload": {"output": {"sentence": {"heartbeat": true, "sentence_id": 0}}}});
    assert_eq!(text.apply(&heartbeat.to_string(), ID).unwrap(), Event::Ignored);
}

#[tokio::test]
async fn local_websocket_sends_every_audio_frame_before_finish_and_receives_the_final_tail() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}/stream", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let (connection, _) = listener.accept().await.unwrap();
        let (request, mut socket) = ServerBuilder::new().accept(connection).await.unwrap();
        assert_eq!(request.headers()["authorization"], "Bearer synthetic-key");
        let start: Value = serde_json::from_str(socket.next().await.unwrap().unwrap().as_text().unwrap()).unwrap();
        assert_eq!(start["header"]["action"], "run-task");
        socket.send(Message::text(event("task-started"))).await.unwrap();
        let mut received = Vec::new();
        loop {
            let message = socket.next().await.unwrap().unwrap();
            if message.is_binary() {
                received.extend_from_slice(message.as_payload());
            }
            if let Some(message) = message.as_text() {
                let finish: Value = serde_json::from_str(message).unwrap();
                assert_eq!(finish["header"]["action"], "finish-task");
                break;
            }
        }
        assert_eq!(received, vec![1, 2, 3, 4]);
        socket.send(Message::text(result(1, "你好", false))).await.unwrap();
        socket.send(Message::text(result(1, "你好。", true))).await.unwrap();
        socket.send(Message::text(event("task-finished"))).await.unwrap();
    });
    let socket = connect(&endpoint, "synthetic-key").await.unwrap();
    let session = testing_session();
    let (sender, receiver) = mpsc::channel(2);
    sender.send(vec![1, 2]).await.unwrap();
    sender.send(vec![3, 4]).await.unwrap();
    drop(sender);
    session.finish.cancel();
    let mut text = TextState::default();
    timeout(
        Duration::from_secs(3),
        drive(
            socket,
            &session,
            ID,
            &live_protocol::run_task(ID, None).unwrap(),
            receiver,
            &mut text,
        ),
    )
    .await
    .unwrap()
    .unwrap();
    server.await.unwrap();
    assert_eq!(text.segments().len(), 1);
    assert_eq!(text.segments()[0].text, "你好。");
}

#[tokio::test]
async fn handshake_authentication_failures_are_classified_without_returning_server_data() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}/stream", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let (mut connection, _) = listener.accept().await.unwrap();
        let mut input = [0; 2048];
        connection.read(&mut input).await.unwrap();
        connection
            .write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 10\r\n\r\nsecret-key")
            .await
            .unwrap();
    });
    let error = connect(&endpoint, "synthetic-key").await.unwrap_err();
    assert_eq!(error.code, "cloud_auth");
    assert!(!error.message.contains("secret-key"));
    server.await.unwrap();
}

#[tokio::test]
async fn a_disconnect_retains_only_confirmed_text_and_cancellation_interrupts_a_silent_server() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}/stream", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let (connection, _) = listener.accept().await.unwrap();
        let (_, mut socket) = ServerBuilder::new().accept(connection).await.unwrap();
        socket.next().await.unwrap().unwrap();
        socket.send(Message::text(event("task-started"))).await.unwrap();
        socket.send(Message::text(result(1, "已定稿。", true))).await.unwrap();
        socket.send(Message::text(result(2, "未定稿", false))).await.unwrap();
    });
    let socket = connect(&endpoint, "synthetic-key").await.unwrap();
    let session = testing_session();
    let (_sender, receiver) = mpsc::channel(1);
    let mut text = TextState::default();
    let error = timeout(
        Duration::from_secs(3),
        drive(
            socket,
            &session,
            ID,
            &live_protocol::run_task(ID, None).unwrap(),
            receiver,
            &mut text,
        ),
    )
    .await
    .unwrap()
    .unwrap_err();
    assert_eq!(error.code, "cloud_network");
    assert_eq!(text.segments().len(), 1);
    assert_eq!(text.segments()[0].text, "已定稿。");
    server.await.unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}/stream", listener.local_addr().unwrap());
    let session = testing_session();
    let cancel = session.cancel.clone();
    let server = tokio::spawn(async move {
        let (connection, _) = listener.accept().await.unwrap();
        let (_, mut socket) = ServerBuilder::new().accept(connection).await.unwrap();
        socket.next().await.unwrap().unwrap();
        // Cancel after run-task was sent, while task-started has not arrived.
        cancel.cancel();
        socket.next().await;
    });
    let socket = connect(&endpoint, "synthetic-key").await.unwrap();
    let (_sender, receiver) = mpsc::channel(1);
    let mut text = TextState::default();
    // The task-started phase must also be cancellation-aware.
    let error = timeout(
        Duration::from_secs(1),
        drive(
            socket,
            &session,
            ID,
            &live_protocol::run_task(ID, None).unwrap(),
            receiver,
            &mut text,
        ),
    )
    .await
    .unwrap()
    .unwrap_err();
    assert_eq!(error.code, "cancelled");
    server.abort();
}

#[tokio::test]
async fn an_unacknowledged_start_and_an_unfinished_tail_have_finite_deadlines() {
    for acknowledge_start in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("ws://{}/stream", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (connection, _) = listener.accept().await.unwrap();
            let (_, mut socket) = ServerBuilder::new().accept(connection).await.unwrap();
            socket.next().await.unwrap().unwrap();
            if acknowledge_start {
                socket.send(Message::text(event("task-started"))).await.unwrap();
                socket.send(Message::text(result(1, "已经定稿。", true))).await.unwrap();
            }
            while socket.next().await.is_some() {}
        });
        let socket = connect(&endpoint, "synthetic-key").await.unwrap();
        let session = testing_session();
        let (sender, receiver) = mpsc::channel(1);
        // End the input without a task-finished response to exercise the finalization deadline.
        drop(sender);
        let mut text = TextState::default();
        let error = timeout(
            Duration::from_secs(3),
            drive_with_timeouts(
                socket,
                &session,
                ID,
                &live_protocol::run_task(ID, None).unwrap(),
                receiver,
                &mut text,
                [Duration::from_millis(50), Duration::from_millis(50), Duration::from_secs(1)],
            ),
        )
        .await
        .unwrap()
        .unwrap_err();
        assert_eq!(error.code, "cloud_live_timeout");
        assert_eq!(text.segments().len(), usize::from(acknowledge_start));
        if acknowledge_start {
            assert_eq!(text.segments()[0].text, "已经定稿。");
            assert_eq!(session.updates.borrow().stage, "finalizing");
        }
        server.abort();
    }
}
