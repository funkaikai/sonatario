use super::*;
use serde_json::{json, Value};
use tokio::{net::TcpListener, sync::oneshot};
use tokio_websockets::ServerBuilder;

fn event(task_id: &str, kind: &str) -> String {
    json!({"header": {"task_id": task_id, "event": kind}, "payload": {}}).to_string()
}

fn sentence(task_id: &str, final_result: bool) -> String {
    json!({"header": {"task_id": task_id, "event": "result-generated"},
        "payload": {"output": {"sentence": {"sentence_id": 1,
            "text": if final_result {"你好。"} else {"你好"}, "sentence_end": final_result,
            "begin_time": 0, "end_time": if final_result {json!(1000)} else {Value::Null}}}}})
    .to_string()
}

async fn listen() -> (TcpListener, String) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}/stream", listener.local_addr().unwrap());
    (listener, endpoint)
}

async fn until(updates: &mut watch::Receiver<Snapshot>, predicate: impl Fn(&Snapshot) -> bool) -> Snapshot {
    timeout(Duration::from_secs(3), async {
        loop {
            let snapshot = updates.borrow_and_update().clone();
            if predicate(&snapshot) {
                return snapshot;
            }
            updates.changed().await.unwrap();
        }
    })
    .await
    .expect("the cloud worker must publish the expected state")
}

#[tokio::test]
async fn phone_input_is_bounded_and_exclusive_without_allocating_a_desktop_capture_tap() {
    let _guard = TEST_SESSION_LOCK.lock().await;
    let (mut external, receiver) = external_input().unwrap();
    let id = external.session.id.clone();
    validate_id(&id).unwrap();
    assert!(!external.session.capture);
    assert!(external.session.app.is_none());
    assert!(live_capture::tap(&id, 16_000, 1).is_err());
    let desktop_id = format!("live-{}", uuid::Uuid::new_v4());
    assert_eq!(begin(&desktop_id, None).err().unwrap().code, "cloud_live_busy");
    assert_eq!(external_input().err().unwrap().code, "cloud_live_busy");
    let audio = external.audio.take().unwrap();
    for _ in 0..32 {
        audio.try_send(vec![0; MAX_PCM_FRAME_BYTES]).unwrap();
    }
    assert!(matches!(audio.try_send(vec![0; 2]), Err(mpsc::error::TrySendError::Full(_))));
    let cancel = external.session.cancel.clone();
    drop(external);
    assert!(cancel.is_cancelled());
    assert!(ACTIVE.lock().unwrap().is_none());
    drop(receiver);
    assert!(audio.is_closed());
    // The same registry also prevents a phone session from overtaking desktop capture.
    let (desktop, _) = begin(&desktop_id, None).unwrap();
    assert_eq!(external_input().err().unwrap().code, "cloud_live_busy");
    aliyun_realtime_abort(desktop.id.clone()).unwrap();
    assert!(ACTIVE.lock().unwrap().is_none());
}

#[tokio::test]
async fn phone_eof_flushes_all_pcm_and_final_tail_while_retaining_the_guard() {
    let _guard = TEST_SESSION_LOCK.lock().await;
    let (listener, endpoint) = listen().await;
    let task_id = uuid::Uuid::new_v4().to_string();
    let server_task_id = task_id.clone();
    let server = tokio::spawn(async move {
        let (connection, _) = listener.accept().await.unwrap();
        let (request, mut socket) = ServerBuilder::new().accept(connection).await.unwrap();
        assert_eq!(request.headers()["authorization"], "Bearer synthetic-phone-key");
        let start: Value = serde_json::from_str(socket.next().await.unwrap().unwrap().as_text().unwrap()).unwrap();
        assert_eq!(start["header"]["task_id"], server_task_id);
        assert_eq!(start["payload"]["model"], REALTIME_MODEL);
        socket
            .send(Message::text(event(&server_task_id, "task-started")))
            .await
            .unwrap();
        let mut received = Vec::new();
        loop {
            let message = socket.next().await.unwrap().unwrap();
            if message.is_binary() {
                received.extend_from_slice(message.as_payload());
                if received.len() == 2 {
                    socket.send(Message::text(sentence(&server_task_id, false))).await.unwrap();
                }
            } else if let Some(message) = message.as_text() {
                let finish: Value = serde_json::from_str(message).unwrap();
                assert_eq!(finish["header"]["action"], "finish-task");
                assert_eq!(finish["header"]["task_id"], server_task_id);
                break;
            }
        }
        assert_eq!(received, [1, 2, 3, 4]);
        socket.send(Message::text(sentence(&server_task_id, true))).await.unwrap();
        socket
            .send(Message::text(event(&server_task_id, "task-finished")))
            .await
            .unwrap();
    });
    let request = live_protocol::run_task(&task_id, Some("zh")).unwrap();
    let mut external = spawn_external(endpoint, "synthetic-phone-key".into(), task_id, request).unwrap();
    timeout(Duration::from_secs(3), wait_ready(&mut external.updates))
        .await
        .unwrap()
        .unwrap();
    let audio = external.audio.take().unwrap();
    audio.send(vec![1, 2]).await.unwrap();
    let provisional = until(&mut external.updates, |snapshot| !snapshot.partial.is_empty()).await;
    assert_eq!(provisional.partial, "你好");
    assert!(provisional.segments.is_empty());
    audio.send(vec![3, 4]).await.unwrap();
    drop(audio);
    let final_result = until(&mut external.updates, Snapshot::done).await;
    assert_eq!(final_result.stage, "completed");
    assert_eq!(final_result.segments.len(), 1);
    assert_eq!(final_result.segments[0].text, "你好。");
    assert!(final_result.partial.is_empty());
    assert!(final_result.error.is_none());
    // EOF closes only the input; final snapshots remain owned until the handoff finishes.
    assert!(ACTIVE.lock().unwrap().is_some());
    drop(external);
    assert!(ACTIVE.lock().unwrap().is_none());
    server.await.unwrap();
}

#[tokio::test]
async fn dropping_a_phone_start_future_cancels_the_socket_and_releases_the_session() {
    let _guard = TEST_SESSION_LOCK.lock().await;
    let (listener, endpoint) = listen().await;
    let (started, startup) = oneshot::channel();
    let server = tokio::spawn(async move {
        let (connection, _) = listener.accept().await.unwrap();
        let (_, mut socket) = ServerBuilder::new().accept(connection).await.unwrap();
        socket.next().await.unwrap().unwrap();
        // Deliberately withhold task-started to simulate cancellation during cloud startup.
        started.send(()).unwrap();
        let closed = socket.next().await;
        assert!(closed.is_none() || closed.is_some_and(|message| message.is_err() || message.unwrap().is_close()));
    });
    let starting = tokio::spawn(async move {
        let task_id = uuid::Uuid::new_v4().to_string();
        let request = live_protocol::run_task(&task_id, None).unwrap();
        let mut external = spawn_external(endpoint, "synthetic-phone-key".into(), task_id, request)?;
        wait_ready(&mut external.updates).await?;
        Ok::<_, CloudError>(external)
    });
    timeout(Duration::from_secs(3), startup).await.unwrap().unwrap();
    let cancel = ACTIVE.lock().unwrap().as_ref().unwrap().cancel.clone();
    starting.abort();
    match starting.await {
        Err(error) => assert!(error.is_cancelled()),
        Ok(_) => panic!("the pending phone startup must be cancelled"),
    }
    assert!(cancel.is_cancelled());
    assert!(ACTIVE.lock().unwrap().is_none());
    timeout(Duration::from_secs(3), server).await.unwrap().unwrap();
}

#[tokio::test]
async fn invalid_phone_pcm_is_rejected_without_sending_it_to_the_provider() {
    let _guard = TEST_SESSION_LOCK.lock().await;
    for invalid in [Vec::new(), vec![1], vec![0; MAX_PCM_FRAME_BYTES + 2]] {
        let (listener, endpoint) = listen().await;
        let task_id = uuid::Uuid::new_v4().to_string();
        let server_task_id = task_id.clone();
        let server = tokio::spawn(async move {
            let (connection, _) = listener.accept().await.unwrap();
            let (_, mut socket) = ServerBuilder::new().accept(connection).await.unwrap();
            socket.next().await.unwrap().unwrap();
            socket
                .send(Message::text(event(&server_task_id, "task-started")))
                .await
                .unwrap();
            if let Some(Ok(message)) = socket.next().await {
                assert!(!message.is_binary(), "invalid PCM must never reach the cloud");
            }
        });
        let request = live_protocol::run_task(&task_id, None).unwrap();
        let mut external = spawn_external(endpoint, "synthetic-phone-key".into(), task_id, request).unwrap();
        timeout(Duration::from_secs(3), wait_ready(&mut external.updates))
            .await
            .unwrap()
            .unwrap();
        external.audio.as_ref().unwrap().send(invalid).await.unwrap();
        let failure = until(&mut external.updates, Snapshot::done).await;
        assert_eq!(failure.stage, "error");
        assert_eq!(failure.failure.unwrap().code, "cloud_live_audio");
        drop(external);
        timeout(Duration::from_secs(3), server).await.unwrap().unwrap();
    }
}

#[test]
fn advertised_phone_languages_are_the_languages_accepted_by_the_existing_realtime_model() {
    let languages = realtime_languages();
    assert_eq!(languages.len(), 30);
    for language in languages {
        let request: Value = serde_json::from_str(&live_protocol::run_task("test-task", Some(&language)).unwrap()).unwrap();
        assert_eq!(request["payload"]["parameters"]["language_hints"], json!([language]));
    }
}
