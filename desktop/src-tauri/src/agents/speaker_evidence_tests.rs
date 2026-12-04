use super::*;

#[test]
fn public_source_canonicalization_removes_tracking_and_rejects_other_inputs() {
    let source = canonical_source("https://youtu.be/abcdefghijk?si=secret#fragment").unwrap();
    assert_eq!(source.url.as_str(), "https://www.youtube.com/watch?v=abcdefghijk");
    assert_eq!(
        canonical_source("https://www.bilibili.com/video/BV16Mtt6UE1K/?p=02&token=secret")
            .unwrap()
            .url
            .as_str(),
        "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=2"
    );
    for invalid in [
        "http://youtu.be/abcdefghijk",
        "https://youtube.com.evil.test/watch?v=abcdefghijk",
        "https://secret@youtube.com/watch?v=abcdefghijk",
        "https://www.youtube.com/watch?v=abcdefghijk&v=other",
        "https://127.0.0.1/video/BV16Mtt6UE1K/",
        "https://b23.tv/secret",
        "file:///private/audio.mp3",
    ] {
        assert!(canonical_source(invalid).is_err(), "{invalid}");
    }
}

#[test]
fn frontend_cannot_supply_transcript_title_or_arbitrary_search() {
    for field in ["transcript", "title", "channel", "query", "public"] {
        let mut request = json!({"sourceUrl":"https://youtu.be/abcdefghijk"});
        request[field] = json!("private text");
        assert!(serde_json::from_value::<PublicSourceRequest>(request).is_err());
    }
}

fn youtube(availability: Option<&str>) -> PublicMediaMetadata {
    let source = canonical_source("https://youtu.be/abcdefghijk").unwrap();
    let mut value = json!({"id":"abcdefghijk", "title":"Public talk", "channel":"Public channel", "description":"Never send this description"});
    if let Some(availability) = availability {
        value["availability"] = json!(availability);
    }
    parse_metadata(&serde_json::to_vec(&value).unwrap(), &source).unwrap()
}

#[test]
fn metadata_requires_positive_public_visibility_before_search() {
    for availability in [None, Some("unlisted"), Some("private"), Some("needs_auth"), Some("unknown")] {
        let metadata = youtube(availability);
        assert!(!metadata.public);
        assert_eq!(search_body(&metadata).unwrap_err().code, "source_not_public");
    }
    assert!(youtube(Some("public")).public);
    let source = canonical_source("https://youtu.be/abcdefghijk").unwrap();
    assert!(parse_metadata(
        br#"{"id":"different","title":"Wrong video","availability":"public"}"#,
        &source
    )
    .is_err());
}

#[test]
fn chapters_are_bounded_and_bilibili_parts_do_not_fabricate_merged_timestamps() {
    let source = canonical_source("https://youtu.be/abcdefghijk").unwrap();
    let value = json!({"id":"abcdefghijk","title":"Talk","availability":"public","chapters":[
        {"title":"Opening","start_time":0,"end_time":12},
        {"title":"Invalid","start_time":-1,"end_time":20},
        {"title":"Interview","start_time":12,"end_time":30}]});
    let metadata = parse_metadata(&serde_json::to_vec(&value).unwrap(), &source).unwrap();
    assert_eq!(metadata.chapters.len(), 2);
    assert_eq!(metadata.chapters[1].start_time, 12.0);
    let source = canonical_source("https://www.bilibili.com/video/BV16Mtt6UE1K/?p=2").unwrap();
    let value = json!({"code":0,"data":{"bvid":"BV16Mtt6UE1K","aid":123,"state":0,"title":"Talk",
        "pages":[{"page":1,"part":"First","duration":100},{"page":2,"part":"Second","duration":70}]}});
    let (metadata, _, _) = bilibili_metadata(&serde_json::to_vec(&value).unwrap(), &source).unwrap();
    assert_eq!(metadata.chapters.len(), 1);
    assert_eq!(metadata.chapters[0].start_time, 0.0);
    assert_eq!(metadata.chapters[0].end_time, Some(70.0));
    assert_eq!(metadata.title, "Talk · P2 Second");
    assert!(!search_body(&youtube(Some("public")))
        .unwrap()
        .to_string()
        .contains("chapters"));
}

#[test]
fn request_matches_pinned_native_search_without_description_or_transcript() {
    let body = search_body(&youtube(Some("public"))).unwrap();
    assert_eq!(SEARCH_ENDPOINT, "https://api.deepseek.com/anthropic/v1/messages");
    assert_eq!(body["model"], "deepseek-v4-flash");
    assert_eq!(
        body["tools"][0],
        json!({"type":"web_search_20250305","name":"web_search","max_uses":1})
    );
    let serialized = body.to_string();
    assert!(serialized.contains("Public talk"));
    assert!(!serialized.contains("Never send this description"));
    assert!(!serialized.contains("DEEPSEEK_API_KEY"));
}

#[test]
fn search_response_reports_only_provider_usage() {
    let raw = br#"{"content":[{"type":"web_search_tool_result","content":[]}],"usage":{"input_tokens":21,"output_tokens":9,"cache_read_input_tokens":10}}"#;
    let (sources, usage) = parse_search_result(raw).unwrap();
    assert!(sources.is_empty());
    assert_eq!(usage.model.as_deref(), Some(SEARCH_MODEL));
    assert_eq!(usage.counts.unwrap().total_tokens, Some(40));
}

#[test]
fn search_uses_only_native_sources_and_matching_citation_excerpts() {
    let fixture = json!({"content":[
        {"type":"text","text":"Unverified invented speaker: Someone", "citations":[
            {"url":"https://example.com/talk", "cited_text":"The published program names Speaker A."},
            {"url":"https://unrelated.example/source", "cited_text":"Unrelated person"}]},
        {"type":"web_search_tool_result","content":[
            {"type":"web_search_result","url":"https://example.com/talk","title":"Program","page_age":"2026-12-01"},
            {"type":"web_search_result","url":"https://example.com/talk","title":"Duplicate"},
            {"type":"web_search_result","url":"http://127.0.0.1/private"},
            {"type":"web_search_result","url":"https://example.com/other"}]}]});
    let sources = parse_search(&serde_json::to_vec(&fixture).unwrap()).unwrap();
    assert_eq!(sources.len(), 2);
    assert_eq!(sources[0].snippet.as_deref(), Some("The published program names Speaker A."));
    assert!(sources[1].snippet.is_none());
    assert!(!serde_json::to_string(&sources).unwrap().contains("invented"));
}

#[test]
fn absent_native_results_provider_errors_and_oversize_fail_closed() {
    assert!(parse_search(br#"{"content":[{"type":"text","text":"I found a person"}]}"#).is_err());
    assert!(parse_search(
        br#"{"content":[{"type":"web_search_tool_result","content":{"type":"web_search_tool_result_error"}}]}"#
    )
    .is_err());
    assert!(parse_search(&vec![b' '; MAX_RESPONSE + 1]).is_err());
    assert!(
        parse_search(br#"{"content":[{"type":"web_search_tool_result","content":[]}]}"#)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn bilibili_public_proof_requires_exact_id_in_public_platform_index() {
    let source = canonical_source("https://www.bilibili.com/video/BV16Mtt6UE1K/").unwrap();
    let view = json!({"code":0,"data":{"bvid":"BV16Mtt6UE1K","aid":123,"state":0,"title":"Public talk", "rights":{"no_reprint":1},"owner":{"name":"Uploader"}}});
    let (metadata, aid, eligible) = bilibili_metadata(&serde_json::to_vec(&view).unwrap(), &source).unwrap();
    assert!(eligible);
    assert!(!metadata.public);
    assert!(bilibili_indexed(
        br#"{"code":0,"data":{"result":[{"type":"video","bvid":"BV16Mtt6UE1K"}]}}"#,
        &source,
        aid
    ));
    assert!(bilibili_indexed(
        br#"{"code":0,"data":{"result":[{"type":"video","arcurl":"http://www.bilibili.com/video/av123"}]}}"#,
        &source,
        aid
    ));
    for invalid in [
        br#"{"code":-412,"data":{"result":[]}}"#.as_slice(),
        br#"{"code":0,"data":{"result":[{"type":"video","bvid":"BV1bRnb6DEfQ"}]}}"#,
        br#"{"code":0,"data":{"result":[{"type":"video","arcurl":"https://evil.test/video/av123"}]}}"#,
    ] {
        assert!(!bilibili_indexed(invalid, &source, aid));
    }
}

#[test]
fn bilibili_nonzero_state_or_payment_flags_veto_public_search() {
    let source = canonical_source("https://www.bilibili.com/video/BV16Mtt6UE1K/").unwrap();
    for change in [
        json!({"state":-1}),
        json!({"is_upower_exclusive":true}),
        json!({"rights":{"pay":1}}),
    ] {
        let mut data = json!({"bvid":"BV16Mtt6UE1K","aid":123,"state":0,"title":"Talk"});
        for (key, value) in change.as_object().unwrap() {
            data[key] = value.clone();
        }
        let (_, _, eligible) = bilibili_metadata(&serde_json::to_vec(&json!({"code":0,"data":data})).unwrap(), &source).unwrap();
        assert!(!eligible);
    }
}

#[test]
fn bilibili_downloader_fallback_never_proves_public_visibility() {
    let source = canonical_source("https://www.bilibili.com/video/BV16Mtt6UE1K/?p=2").unwrap();
    let metadata = parse_metadata(
        br#"{"id":"BV16Mtt6UE1K_p2","title":"Part 2","availability":"public"}"#,
        &source,
    )
    .unwrap();
    assert!(!metadata.public);
    assert_eq!(metadata.visibility, "unknown");
    assert!(search_body(&metadata).is_err());
}
