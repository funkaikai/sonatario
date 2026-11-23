use super::*;
use serde_json::Value;
use tokio::io::AsyncReadExt;

fn recording() -> (tempfile::TempDir, Recording) {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("phone.wav");
    let file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).unwrap();
    let recording = Recording::new(path, file, None, Some("zh".into())).unwrap();
    (folder, recording)
}

fn segment(text: &str) -> Segment {
    Segment {
        start: 0,
        stop: 1000,
        text: text.into(),
        speaker: None,
    }
}

fn header() -> HandoffHeader {
    serde_json::from_value(serde_json::json!({
        "op": "realtime", "token": "device-credential", "mime": "audio/pcm", "sampleRate": 16000, "channels": 1
    }))
    .unwrap()
}

#[test]
fn realtime_header_requires_the_exact_pcm_contract() {
    let valid = header();
    assert_eq!(valid.op.as_deref(), Some(super::super::protocol::OP_REALTIME));
    validate_header(&valid).unwrap();
    for (mime, sample_rate, channels, translate) in [
        (Some("audio/wav"), Some(16000), Some(1), None),
        (Some("audio/pcm"), Some(48000), Some(1), None),
        (Some("audio/pcm"), Some(16000), Some(2), None),
        (Some("audio/pcm"), None, Some(1), None),
        (Some("audio/pcm"), Some(16000), Some(1), Some(true)),
    ] {
        let mut invalid = header();
        invalid.mime = mime.map(str::to_string);
        invalid.sample_rate = sample_rate;
        invalid.channels = channels;
        invalid.translate = translate;
        assert_eq!(validate_header(&invalid).unwrap_err().code, "invalid_request");
    }
}

#[test]
fn cloud_capabilities_are_independent_of_a_local_model() {
    let caps: Value = serde_json::from_str(capabilities().to_line().trim()).unwrap();
    assert_eq!(caps["realtime"], true);
    assert_eq!(caps["modelLoaded"], true);
    assert_eq!(caps["modelName"], live::REALTIME_MODEL);
    assert_eq!(caps["maxAudioBytes"], MAX_PCM_BYTES);
    assert_eq!(caps["translation"], false);
    assert!(caps["languages"].as_array().unwrap().iter().any(|code| code == "zh"));
    let no_cloud: Value = serde_json::from_str(HandoffEvent::no_capabilities().to_line().trim()).unwrap();
    assert_eq!(no_cloud["realtime"], false);
}

#[test]
fn arbitrary_transport_boundaries_preserve_little_endian_samples() {
    let (_folder, mut recording) = recording();
    assert!(recording.append(&[1]).unwrap().is_empty());
    assert_eq!(recording.append(&[0, 255]).unwrap(), [1, 0]);
    assert_eq!(recording.append(&[127, 0, 128]).unwrap(), [255, 127, 0, 128]);
    recording.eof().unwrap();
    recording.finalize().unwrap();
    let mut wav = hound::WavReader::open(&recording.path).unwrap();
    assert_eq!(wav.spec().sample_rate, 16000);
    assert_eq!(wav.spec().channels, 1);
    assert_eq!(
        wav.samples::<i16>().map(Result::unwrap).collect::<Vec<_>>(),
        [1, 32767, -32768]
    );
}

#[test]
fn empty_odd_or_oversized_audio_is_rejected_without_unbounded_buffering() {
    let (_folder, mut recording) = recording();
    assert_eq!(recording.eof().unwrap_err().code, "invalid_request");
    recording.append(&[1]).unwrap();
    assert_eq!(recording.eof().unwrap_err().code, "invalid_request");
    recording.total = MAX_PCM_BYTES - 1;
    assert_eq!(recording.append(&[0, 0]).unwrap_err().code, "payload_too_large");
}

#[tokio::test]
async fn dropping_an_interrupted_recording_seals_the_wav() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("interrupted.wav");
    let saving = async {
        let file = std::fs::File::create(&path).unwrap();
        let mut recording = Recording::new(path.clone(), file, None, None).unwrap();
        recording.append(&[7, 0, 9, 0]).unwrap();
        std::future::pending::<()>().await;
    };
    assert!(timeout(Duration::from_millis(10), saving).await.is_err());
    let wav = hound::WavReader::open(path).unwrap();
    assert_eq!(wav.into_samples::<i16>().map(Result::unwrap).collect::<Vec<_>>(), [7, 9]);
}

#[test]
fn persisted_cloud_source_does_not_claim_a_local_model() {
    let (_folder, mut recording) = recording();
    recording.segments = vec![segment("定稿")];
    let activity = super::super::protocol::HandoffActivity::done(recording.completion(true));
    let value = serde_json::to_value(activity).unwrap();
    assert_eq!(value["name"], "手机录音（未完成）");
    assert_eq!(value["transcriptionSource"]["provider"], "aliyun");
    assert_eq!(value["transcriptionSource"]["model"], live::REALTIME_MODEL);
    assert!(value.get("modelPath").is_none());
    assert_eq!(value["segments"][0]["text"], "定稿");
}

#[tokio::test]
async fn partial_text_is_replaceable_and_never_persisted_as_a_segment() {
    let (_folder, mut recording) = recording();
    let (mut writer, mut reader) = tokio::io::duplex(4096);
    let snapshot = ExternalSnapshot::for_test("listening", vec![segment("定稿")], "正在识别");
    assert!(!publish_snapshot(&mut writer, snapshot, &mut recording).await.unwrap());
    let snapshot = ExternalSnapshot::for_test("completed", vec![segment("最终定稿")], "不应保留");
    assert!(publish_snapshot(&mut writer, snapshot, &mut recording).await.unwrap());
    drop(writer);
    let mut lines = String::new();
    reader.read_to_string(&mut lines).await.unwrap();
    let events: Vec<Value> = lines.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(events[0]["partial"], "正在识别");
    assert_eq!(events[1]["partial"], "");
    assert_eq!(events[1]["segments"][0]["text"], "最终定稿");
    assert_eq!(recording.segments.len(), 1);
    assert_eq!(recording.segments[0].text, "最终定稿");
}

#[tokio::test]
async fn cloud_failure_preserves_only_confirmed_segments() {
    let (_folder, mut recording) = recording();
    let mut snapshot = ExternalSnapshot::for_test("error", vec![segment("已确认")], "待修改");
    snapshot.error = Some("云连接中断".into());
    let failure = publish_snapshot(&mut tokio::io::sink(), snapshot, &mut recording)
        .await
        .unwrap_err();
    assert_eq!(failure.code, "cloud_network");
    assert_eq!(recording.segments.len(), 1);
    assert_eq!(recording.segments[0].text, "已确认");
}

#[tokio::test]
async fn eof_drains_the_cloud_sender_and_waits_for_final_text() {
    let (_folder, mut recording) = recording();
    let (audio, mut cloud_audio) = mpsc::channel(32);
    let (updates, mut receiver) = watch::channel(ExternalSnapshot::for_test("listening", Vec::new(), ""));
    let (mut phone, mut incoming) = tokio::io::duplex(32);
    let (mut outgoing, mut results) = tokio::io::duplex(16384);
    let serving = async {
        let result = relay(
            &mut outgoing,
            &mut incoming,
            audio,
            &mut receiver,
            &mut recording,
            Duration::from_secs(1),
        )
        .await;
        drop(outgoing);
        result
    };
    let uploading = async {
        for bytes in [&[1][..], &[0, 255][..], &[127, 0, 128][..]] {
            phone.write_all(bytes).await.unwrap();
        }
        phone.shutdown().await.unwrap();
    };
    let cloud = async {
        let mut received = Vec::new();
        while let Some(frame) = cloud_audio.recv().await {
            assert!(!frame.is_empty() && frame.len() % 2 == 0 && frame.len() <= MAX_PCM_FRAME_BYTES);
            received.extend(frame);
        }
        updates.send_replace(ExternalSnapshot::for_test("completed", vec![segment("尾音已收到")], ""));
        received
    };
    let collecting = async {
        let mut text = String::new();
        results.read_to_string(&mut text).await.unwrap();
        text
    };
    let (served, (), received, events) = timeout(Duration::from_secs(2), async {
        tokio::join!(serving, uploading, cloud, collecting)
    })
    .await
    .unwrap();
    served.unwrap();
    assert_eq!(received, [1, 0, 255, 127, 0, 128]);
    assert_eq!(recording.segments[0].text, "尾音已收到");
    let events: Vec<Value> = events.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(events[0]["type"], "accepted");
    assert!(events.iter().any(|event| event["phase"] == "finalizing"));
    assert_eq!(events.last().unwrap()["segments"][0]["text"], "尾音已收到");
}

#[tokio::test]
async fn idle_phone_does_not_hold_a_cloud_session_forever() {
    let (_folder, mut recording) = recording();
    let (audio, _cloud_audio) = mpsc::channel(32);
    let (_updates, mut receiver) = watch::channel(ExternalSnapshot::for_test("listening", Vec::new(), ""));
    let (_phone, mut incoming) = tokio::io::duplex(32);
    let error = relay(
        &mut tokio::io::sink(),
        &mut incoming,
        audio,
        &mut receiver,
        &mut recording,
        Duration::from_millis(10),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "transport_timeout");
}

#[tokio::test]
async fn closed_cloud_audio_queue_fails_instead_of_losing_audio() {
    let (_folder, mut recording) = recording();
    let (audio, cloud_audio) = mpsc::channel(1);
    drop(cloud_audio);
    let (_updates, mut receiver) = watch::channel(ExternalSnapshot::for_test("listening", Vec::new(), ""));
    let (mut phone, mut incoming) = tokio::io::duplex(32);
    phone.write_all(&[1, 0]).await.unwrap();
    let error = relay(
        &mut tokio::io::sink(),
        &mut incoming,
        audio,
        &mut receiver,
        &mut recording,
        Duration::from_secs(1),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "cloud_network");
    assert_eq!(recording.total, 2);
}
