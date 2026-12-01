use super::*;
use serde_json::json;

fn manual_bilibili() -> Value {
    json!({"ai_type":0,"ai_status":0,"lan":"zh-CN","lan_doc":"中文（中国）", "subtitle_url":"https://aisubtitle.hdslb.com/manual.bcc?auth_key=synthetic"})
}

#[test]
fn bilibili_requires_explicit_manual_and_original_language_evidence() {
    let track = manual_bilibili();
    let data = |track: Value| json!({"subtitle":{"subtitles":[track]}});
    assert_eq!(bilibili_candidates(&data(track.clone()), "cmn").len(), 1);
    for (key, value) in [
        ("ai_type", json!(1)),
        ("ai_status", json!(1)),
        ("ai_type", Value::Null),
        ("ai_status", Value::Null),
        ("lan", json!("ai-zh")),
        ("lan", json!("en")),
        ("lan_doc", json!("中文 · 自动生成")),
        ("translated", json!(true)),
        ("subtitle_url", json!("http://aisubtitle.hdslb.com/manual.bcc")),
        ("subtitle_url", json!("https://hdslb.com.evil.test/manual.bcc")),
    ] {
        let mut changed = track.clone();
        changed[key] = value;
        assert!(bilibili_candidates(&data(changed), "cmn").is_empty(), "accepted field {key}");
    }
    for original in ["", "unknown", "ai-zh", "en"] {
        assert!(bilibili_candidates(&data(track.clone()), original).is_empty());
    }
}

fn youtube_info() -> Value {
    json!({"duration":60,"formats":[{"language":"en","language_preference":10}],
        "subtitles":{"en":[{"ext":"json3","url":"https://www.youtube.com/api/timedtext?v=test&lang=en&fmt=json3"}]},
        "automatic_captions":{"zh-Hans":[{"ext":"json3","url":"https://www.youtube.com/api/timedtext?lang=en&tlang=zh-Hans&kind=asr"}]}})
}

#[test]
fn youtube_rejects_auto_translated_and_unconfirmed_original_language() {
    let info = youtube_info();
    assert_eq!(youtube_candidates(&info).len(), 1);
    for suffix in ["&tlang=en", "&kind=asr"] {
        let mut bad = info.clone();
        bad["subtitles"]["en"][0]["url"] = json!(format!("https://www.youtube.com/api/timedtext?lang=en{suffix}"));
        assert!(youtube_candidates(&bad).is_empty());
    }
    let mut bad = info.clone();
    bad["formats"] = json!([]);
    bad["language"] = json!("en");
    assert!(youtube_candidates(&bad).is_empty()); // top-level/default language can be a dubbed audio track.
    let mut bad = info.clone();
    bad["formats"][0]["language_preference"] = json!(5);
    assert!(youtube_candidates(&bad).is_empty()); // default audio is not necessarily original.
    let mut bad = info;
    bad["subtitles"] = json!({});
    assert!(youtube_candidates(&bad).is_empty());
}

#[test]
fn youtube_uses_original_asr_only_as_language_evidence_and_normalizes_track_ids() {
    let mut info = youtube_info();
    info["formats"] = json!([]);
    info["subtitles"] =
        json!({"en-eEY6OEpapPo":[{"ext":"json3","url":"https://www.youtube.com/api/timedtext?lang=en&fmt=json3"}]});
    info["automatic_captions"] =
        json!({"en-orig":[{"ext":"json3","url":"https://www.youtube.com/api/timedtext?kind=asr&lang=en&fmt=json3"}]});
    let accepted = youtube_candidates(&info);
    assert_eq!(accepted.len(), 1);
    assert_eq!(accepted[0].language, "en");
    assert!(nontranslation(&accepted[0].url));
    for query in [
        "lang=en",
        "lang=en&kind=asr&tlang=en",
        "lang=fr&kind=asr",
        "lang=en&kind=asr&kind=other",
    ] {
        let mut bad = info.clone();
        bad["automatic_captions"]["en-orig"][0]["url"] = json!(format!("https://www.youtube.com/api/timedtext?{query}"));
        assert!(youtube_candidates(&bad).is_empty());
    }
    let mut bad = info.clone();
    bad["original_language"] = json!("fr");
    assert!(youtube_candidates(&bad).is_empty()); // conflicting original-language evidence.
    let mut bad = info;
    bad["subtitles"] = json!({});
    assert!(youtube_candidates(&bad).is_empty()); // ASR text can never become a candidate.
}

#[test]
fn caption_and_api_urls_have_separate_cookie_scopes() {
    for url in [
        "https://api.bilibili.com/x/player/wbi/v2?bvid=one",
        "https://api.bilibili.com/x/web-interface/view?bvid=one",
    ] {
        assert!(io::allowed_url(&Url::parse(url).unwrap(), "bilibili", true));
    }
    for url in [
        "http://api.bilibili.com/x/player/wbi/v2",
        "https://api.bilibili.com.evil.test/x/player/wbi/v2",
        "https://api.bilibili.com/x/other",
        "https://user:pass@api.bilibili.com/x/player/wbi/v2",
    ] {
        assert!(!io::allowed_url(&Url::parse(url).unwrap(), "bilibili", true));
    }
    for url in [
        "https://aisubtitle.hdslb.com/file.bcc",
        "https://subtitle.bilibili.com/file.bcc",
    ] {
        let target = Url::parse(url).unwrap();
        assert!(io::allowed_url(&target, "bilibili", false));
        assert!(io::cookie_header(b"secret", &target).is_err());
    }
    let jar = b"# Netscape HTTP Cookie File\n.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tsynthetic\napi.bilibili.com\tFALSE\t/x/player\tTRUE\t0\tsid\tplayer-only\n";
    let view = io::cookie_header(jar, &Url::parse("https://api.bilibili.com/x/web-interface/view").unwrap()).unwrap();
    assert_eq!(view.to_str().unwrap(), "SESSDATA=synthetic");
    let player = io::cookie_header(jar, &Url::parse("https://api.bilibili.com/x/player/wbi/v2").unwrap()).unwrap();
    assert!(player.to_str().unwrap().contains("sid=player-only"));
    assert!(player.is_sensitive());
}

#[test]
fn public_output_records_source_without_caption_url_or_credentials() {
    let accepted = SubtitleResult::accepted(
        vec![Segment {
            start: 0,
            stop: 100,
            text: "word".into(),
            speaker: None,
        }],
        "youtube",
        "en".into(),
    );
    let value = serde_json::to_value(accepted).unwrap();
    assert_eq!(value["source"]["validation"], "structural-v1");
    assert_eq!(value["source"]["provider"], "subtitle");
    assert_eq!(value["segments"][0]["stop"], 100);
    let encoded = serde_json::to_string(&value).unwrap();
    for secret in ["http", "cookie", "auth_key", "synthetic"] {
        assert!(!encoded.contains(secret));
    }
    let fallback = serde_json::to_value(SubtitleResult::fallback(NO_MANUAL)).unwrap();
    assert!(fallback.get("segments").is_none() && fallback.get("source").is_none());
}

#[test]
fn parsers_preserve_words_and_convert_seconds_to_centiseconds() {
    let srt = b"1\n00:00:00,000 --> 00:00:02,345\n<b>Hello</b> &amp; world\n\n2\n00:00:02,345 --> 00:00:05,000\nNext words\n";
    let parsed = parse::parse(srt, "srt").unwrap();
    assert_eq!(parsed[0].stop, 235);
    assert_eq!(parsed[0].text, "Hello & world");
    assert_eq!(parsed[1].start, 235);
    let vtt = b"WEBVTT\n\n00:00.000 --> 00:02.500 align:start\nhello\n";
    assert_eq!(parse::parse(vtt, "vtt").unwrap()[0].stop, 250);
    let bcc = br#"{"body":[{"from":0.5,"to":2.5,"content":"word"}]}"#;
    assert_eq!(parse::parse(bcc, "bcc").unwrap()[0].start, 50);
    let json3 = br#"{"events":[{"tStartMs":0,"dDurationMs":1200,"segs":[{"utf8":"Hello "},{"utf8":"world"}]}]}"#;
    assert_eq!(parse::parse(json3, "json3").unwrap()[0].text, "Hello world");
    assert_eq!(parse::parse(json3, "json3").unwrap()[0].stop, 120);
}

#[test]
fn caption_markup_never_swallows_mathematics_or_code() {
    for (input, expected) in [
        ("a < b > c and x < 3", "a < b > c and x < 3"),
        (
            "use <Vec<T>> and <unknown>literal</unknown>",
            "use <Vec<T>> and <unknown>literal</unknown>",
        ),
        (
            "<v Lecturer><c.blue><b>words</b></c></v><00:00:01.000> continue",
            "words continue",
        ),
        ("&lt;b&gt;literal&lt;/b&gt; &amp;lt;", "<b>literal</b> &lt;"),
        ("<lang zh-Hans>你好</lang><br/>世界", "你好 世界"),
    ] {
        let bcc = serde_json::to_vec(&json!({"body":[{"from":0,"to":5,"content":input}]})).unwrap();
        assert_eq!(parse::parse(&bcc, "bcc").unwrap()[0].text, expected);
    }
}

#[test]
fn malformed_text_or_timestamps_never_produce_a_partial_good_transcript() {
    for bad in [
        b"1\n00:01:00,000 --> 00:00:20,000\nbad\n".as_slice(),
        b"1\n00:00:00,000 --> 00:00:20,000\n\xff\n".as_slice(),
        b"1\n00:00:00,000 --> 00:00:20,000\n&#9999999;\n".as_slice(),
    ] {
        assert!(parse::parse(bad, "srt").is_err());
    }
    assert!(parse::parse(&vec![b'x'; parse::MAX_TEXT + 1], "vtt").is_err());
    assert!(parse::parse(
        br#"{"body":[{"from":0,"to":2,"content":"ok"},{"from":3,"to":2,"content":"bad"}]}"#,
        "bcc"
    )
    .is_err());
}

fn complete_segments() -> Vec<Segment> {
    (0..12)
        .map(|i| Segment {
            start: i * 500,
            stop: (i + 1) * 500,
            text: format!("Complete sentence number {i} with words."),
            speaker: None,
        })
        .collect()
}

#[test]
fn structural_validation_rejects_missing_spans_repetition_and_unknown_duration() {
    let valid = complete_segments();
    assert!(parse::validate(&valid, 60.0).is_ok());
    for duration in [0.0, f64::NAN, 16000.0] {
        assert!(parse::validate(&valid, duration).is_err());
    }
    assert!(parse::validate(&[], 60.0).is_err());
    assert!(parse::validate(&valid[3..], 60.0).is_err());
    assert!(parse::validate(&valid[..8], 60.0).is_err());
    let mut bad = valid.clone();
    bad.remove(4);
    bad.remove(4);
    bad.remove(4);
    bad.remove(4);
    bad.remove(4);
    assert!(parse::validate(&bad, 60.0).is_err());
    let mut bad = valid.clone();
    for segment in &mut bad {
        segment.text = "Repeated boilerplate".into();
    }
    assert!(parse::validate(&bad, 60.0).is_err());
    let mut bad = valid.clone();
    bad[1].start = 100;
    assert!(parse::validate(&bad, 60.0).is_err());
    let mut bad = valid;
    bad[0].text = "x".repeat(1000);
    assert!(parse::validate(&bad, 60.0).is_err());
}

#[test]
fn explicit_bilibili_parts_do_not_mix_video_or_page_identity() {
    let url = Url::parse("https://www.bilibili.com/video/BV1ffso6xEyP/?p=3").unwrap();
    assert_eq!(bilibili_video(&url).unwrap(), ("BV1ffso6xEyP".into(), 3));
    for url in [
        "https://evil.test/video/BV1ffso6xEyP",
        "https://www.bilibili.com/video/BV1ffso6xEyP/?p=0",
        "https://www.bilibili.com/video/BV1ffso6xEyP/?p=2&p=3",
    ] {
        assert!(bilibili_video(&Url::parse(url).unwrap()).is_none());
    }
}

#[tokio::test]
async fn already_cancelled_extraction_never_starts() {
    let id = format!("subtitle-cancel-{}", uuid::Uuid::new_v4());
    let request = RequestGuard::begin(id.clone()).unwrap();
    super::super::media_download::cancel_media_download(id).unwrap();
    let network = io::Network {
        proxy: None,
        cookie: None,
    };
    let result = io::youtube_metadata(
        Path::new("/nonexistent"),
        &Url::parse("https://www.youtube.com/watch?v=test").unwrap(),
        &network,
        &request,
    )
    .await;
    assert_eq!(result.unwrap_err().to_string(), "字幕读取已取消");
    assert_eq!(cancelled_error().code, "cancelled");
}

#[cfg(unix)]
#[tokio::test]
async fn running_extractor_is_killed_on_cancellation_and_timeout() {
    use std::os::unix::fs::PermissionsExt;
    for cancel in [true, false] {
        let directory = tempfile::tempdir().unwrap();
        let executable = directory.path().join("metadata-probe");
        std::fs::write(&executable, b"#!/bin/sh\necho $$ > \"$0.started\"\nexec /bin/sleep 30\n").unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let marker = executable.with_extension("started");
        let id = format!("subtitle-process-{}", uuid::Uuid::new_v4());
        let request = RequestGuard::begin(id.clone()).unwrap();
        let network = io::Network {
            proxy: None,
            cookie: None,
        };
        let url = Url::parse("https://www.youtube.com/watch?v=test").unwrap();
        let started = std::time::Instant::now();
        let timeout = if cancel {
            Duration::from_secs(10)
        } else {
            Duration::from_millis(400)
        };
        let extraction = io::youtube_metadata_with_timeout(&executable, &url, &network, &request, timeout);
        let cancellation = async {
            if cancel {
                tokio::time::timeout(Duration::from_secs(2), async {
                    while !marker.exists() {
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                })
                .await
                .unwrap();
                super::super::media_download::cancel_media_download(id).unwrap();
            }
        };
        let (result, ()) = tokio::join!(extraction, cancellation);
        assert_eq!(
            result.unwrap_err().to_string(),
            if cancel {
                "字幕读取已取消"
            } else {
                "字幕读取超时"
            }
        );
        assert!(started.elapsed() < Duration::from_secs(3));
        let pid = std::fs::read_to_string(marker).unwrap();
        let running = std::process::Command::new("/bin/kill")
            .args(["-0", pid.trim()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(!running.success(), "extractor survived cancellation or timeout");
    }
}

#[tokio::test]
#[ignore = "explicit live platform probe; no credentials or subtitle words are printed"]
async fn live_platform_manual_subtitle_probe() {
    let url = std::env::var("VIBE_SUBTITLE_TEST_URL").expect("VIBE_SUBTITLE_TEST_URL");
    let network = io::Network {
        proxy: std::env::var("VIBE_SUBTITLE_TEST_PROXY").ok(),
        cookie: None,
    };
    let parsed = Url::parse(&url).unwrap();
    let request = RequestGuard::begin(format!("subtitle-live-{}", uuid::Uuid::new_v4())).unwrap();
    let result = tokio::time::timeout(TIMEOUT, async {
        if bilibili_video(&parsed).is_some() {
            bilibili(&network, &parsed).await
        } else {
            let executable = std::env::var("VIBE_SUBTITLE_TEST_DOWNLOADER").expect("VIBE_SUBTITLE_TEST_DOWNLOADER");
            youtube(&network, &parsed, Path::new(&executable), &request).await
        }
    })
    .await
    .map(|result| result.unwrap_or_else(|_| SubtitleResult::fallback(UNAVAILABLE)))
    .unwrap_or_else(|_| SubtitleResult::fallback("字幕读取超时，已改用语音识别。"));
    eprintln!(
        "state={} reason={} segments={}",
        result.state,
        result.reason,
        result.segments.as_ref().map_or(0, Vec::len)
    );
    assert!(["accepted", "fallback"].contains(&result.state));
    if let Some(segments) = result.segments {
        assert!(!segments.is_empty());
    }
}
