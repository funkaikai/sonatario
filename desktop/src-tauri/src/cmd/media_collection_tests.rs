use super::*;

fn source() -> CollectionSource {
    collection_source("https://space.bilibili.com/123/lists/456?type=season&tracking=ignored").unwrap()
}

#[test]
fn stable_identity_separates_platform_list_types_and_discards_tracking() {
    let season = source();
    assert_eq!(season.id, "season:123:456");
    assert_eq!(season.url, "https://space.bilibili.com/123/lists/456?type=season");
    for url in [
        "https://space.bilibili.com/123/lists/456",
        "https://space.bilibili.com/123/channel/collectiondetail?sid=456",
    ] {
        assert_eq!(collection_source(url).unwrap().id, season.id);
    }
    for url in [
        "https://space.bilibili.com/123/lists/456/?type=series",
        "https://space.bilibili.com/123/channel/seriesdetail?sid=456",
    ] {
        assert_eq!(collection_source(url).unwrap().id, "series:123:456");
    }
}

#[test]
fn only_explicit_public_bilibili_collection_urls_are_allowed() {
    for url in [
        "http://space.bilibili.com/123/lists/456",
        "https://space.bilibili.com.evil.test/123/lists/456",
        "https://user:secret@space.bilibili.com/123/lists/456",
        "https://space.bilibili.com:8443/123/lists/456",
        "https://space.bilibili.com/123/video",
        "https://space.bilibili.com/123/channel/collectiondetail",
        "https://space.bilibili.com/123/channel/collectiondetail?sid=1&sid=2",
        "https://space.bilibili.com/123/lists/not-a-number",
        "https://space.bilibili.com/123/lists/456?type=video",
        "https://space.bilibili.com/123/lists/456?type=series&type=season",
    ] {
        assert!(collection_source(url).is_err(), "{url}");
    }
}

#[test]
fn parser_retains_titles_duration_and_original_sequence_without_sensitive_query() {
    let input = serde_json::json!({
        "_type": "playlist", "title": "组织管理\n", "entries": [
            {"url": "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=2&token=private", "title": " 第一次演讲 ", "duration": 123.4},
            {"webpage_url": "https://www.bilibili.com/video/BV1bRnb6DEfQ", "duration": -1.0},
        ],
    });
    let page = parse_playlist(&serde_json::to_vec(&input).unwrap(), source(), 50).unwrap();
    assert_eq!(page.title, "组织管理");
    assert_eq!(page.entries[0].title, "第一次演讲");
    assert_eq!(page.entries[0].index, 51);
    assert_eq!(page.entries[0].duration, Some(123.4));
    assert_eq!(page.entries[0].url, "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=2");
    assert_eq!(page.entries[1].index, 52);
    assert_eq!(page.entries[1].duration, None);
    assert!(page.entries[1].title.contains("BV1bRnb6DEfQ"));
    assert!(!serde_json::to_string(&page).unwrap().contains("private"));
    assert!(!page.has_more);
}

#[test]
fn invalid_extractor_destinations_are_never_sent_to_the_downloader() {
    let input = serde_json::json!({"_type":"playlist", "entries": [
        null,
        {"url":"https://www.bilibili.com.evil.test/video/BV16Mtt6UE1K/"},
        {"url":"https://localhost/video/BV16Mtt6UE1K/"},
        {"url":"https://www.bilibili.com/redirect?url=http://127.0.0.1/"},
        {"url":"https://secret@www.bilibili.com/video/BV16Mtt6UE1K/"},
        {"url":"https://www.bilibili.com/video/BV16Mtt6UE1K/?p=0"},
        {"url":"https://www.bilibili.com/video/BV16Mtt6UE1K/?p=1&p=2"},
        {"url":"https://www.bilibili.com/video/BV16Mtt6UE1K/"},
        {"url":"https://www.bilibili.com/video/BV16Mtt6UE1K/?spm_id=duplicate"},
    ]});
    let page = parse_playlist(&serde_json::to_vec(&input).unwrap(), source(), 0).unwrap();
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].index, 8);
}

#[test]
fn bounded_pages_use_lookahead_and_stop_at_the_preview_limit() {
    let entries: Vec<_> = (0..51)
        .map(|index| {
            serde_json::json!({
                "url": format!("https://www.bilibili.com/video/BV16Mtt6UE1K/?p={}", index+1),
            })
        })
        .collect();
    let input = serde_json::to_vec(&serde_json::json!({"_type":"playlist", "entries":entries})).unwrap();
    let first = parse_playlist(&input, source(), 0).unwrap();
    assert_eq!(first.entries.len(), 50);
    assert!(first.has_more);
    let last = parse_playlist(&input, source(), 150).unwrap();
    assert_eq!(last.entries.last().unwrap().index, 200);
    assert!(last.has_more);
}

#[test]
fn invalid_empty_and_oversized_playlist_results_fail_safely() {
    for input in [
        b"not json private-key".as_slice(),
        br#"{"_type":"video","entries":[]}"#,
        br#"{"_type":"playlist","entries":[]}"#,
    ] {
        let error = parse_playlist(input, source(), 0).unwrap_err().to_string();
        assert!(!error.contains("private-key"));
    }
    let input = serde_json::to_vec(&serde_json::json!({"_type":"playlist", "entries":vec![serde_json::Value::Null;52]})).unwrap();
    assert!(parse_playlist(&input, source(), 0).is_err());
    let empty = parse_playlist(br#"{"_type":"playlist","entries":[]}"#, source(), 50).unwrap();
    assert!(empty.entries.is_empty());
    assert!(!empty.has_more);
}

#[tokio::test]
async fn bounded_reader_stops_excess_output() {
    assert_eq!(bounded_output(&b"exact"[..], 5).await.unwrap(), b"exact");
    assert!(bounded_output(&b"overflow"[..], 5).await.is_err());
}

#[cfg(unix)]
fn fake_downloader(directory: &Path, body: &str) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = directory.join("fake-collection-downloader");
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

#[cfg(unix)]
#[tokio::test]
async fn extraction_never_downloads_and_explicitly_uses_selected_proxy_or_direct() {
    for (index, proxy) in [None, Some("http://127.0.0.1:7890"), Some("socks5://127.0.0.1:7891")]
        .into_iter()
        .enumerate()
    {
        let directory = tempfile::tempdir().unwrap();
        let executable = fake_downloader(
            directory.path(),
            r#"
cd "$(dirname "$0")"
printf '%s\n' "$@" > arguments
printf '%s\n' '{"_type":"playlist","entries":[]}'
"#,
        );
        let request = RequestGuard::begin(format!("collection-proxy-test-{index}")).unwrap();
        run_extractor(&executable, &source(), 50, None, proxy, &request, TIMEOUT)
            .await
            .unwrap();
        let arguments = std::fs::read_to_string(directory.path().join("arguments")).unwrap();
        let args: Vec<_> = arguments.lines().collect();
        assert!(args.contains(&"--ignore-config"));
        assert!(args.contains(&"--flat-playlist"));
        assert!(args.contains(&"--yes-playlist"));
        assert!(args.contains(&"--skip-download"));
        assert!(args.contains(&"--dump-single-json"));
        assert!(!args.contains(&"--no-simulate"));
        assert_eq!(
            args.windows(2).find(|pair| pair[0] == "--playlist-items").unwrap()[1],
            "51:101"
        );
        assert_eq!(
            args.windows(2).find(|pair| pair[0] == "--proxy").unwrap()[1],
            proxy.unwrap_or("")
        );
        assert_eq!(&args[args.len() - 2..], &["--", source().url.as_str()]);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn cancellation_and_timeout_terminate_the_extractor() {
    let directory = tempfile::tempdir().unwrap();
    let executable = fake_downloader(directory.path(), "sleep 30");
    let cancelled_request = RequestGuard::begin("collection-cancel-test".to_owned()).unwrap();
    cancelled_request.flag.store(true, Ordering::SeqCst);
    let error = run_extractor(&executable, &source(), 0, None, None, &cancelled_request, TIMEOUT)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("取消"));
    let request = RequestGuard::begin("collection-timeout-test".to_owned()).unwrap();
    let error = run_extractor(&executable, &source(), 0, None, None, &request, Duration::from_millis(20))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("超时"));
}

#[cfg(unix)]
#[tokio::test]
async fn failure_messages_are_classified_without_echoing_extractor_credentials() {
    let directory = tempfile::tempdir().unwrap();
    let executable = fake_downloader(
        directory.path(),
        "printf '%s\\n' 'ERROR: HTTP Error 412 cookie=private-secret' >&2\nexit 1",
    );
    let request = RequestGuard::begin("collection-failure-test".to_owned()).unwrap();
    let error = run_extractor(&executable, &source(), 0, None, None, &request, TIMEOUT)
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("412"));
    assert!(!error.contains("private-secret"));
}

#[cfg(unix)]
#[tokio::test]
async fn excessive_extractor_output_is_stopped_and_reported_without_retaining_it() {
    let directory = tempfile::tempdir().unwrap();
    let executable = fake_downloader(
        directory.path(),
        "while :; do printf '%s' '012345678901234567890123456789012345678901234567890123456789012345'; done",
    );
    let request = RequestGuard::begin("collection-output-limit-test".to_owned()).unwrap();
    let error = run_extractor(&executable, &source(), 0, None, None, &request, TIMEOUT)
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("上限"));
}

#[test]
fn metadata_queries_use_fixed_bilibili_apis_and_bounded_page_size() {
    for (id, path, id_name, page_name) in [
        (
            "season:123:456",
            "/x/polymer/web-space/seasons_archives_list",
            "season_id",
            "page_num",
        ),
        ("series:123:456", "/x/series/archives", "series_id", "pn"),
    ] {
        let url = metadata_url(id, 3).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("api.bilibili.com"));
        assert_eq!(url.path(), path);
        let pairs: Vec<_> = url.query_pairs().collect();
        assert!(pairs.iter().any(|(key, value)| key == "mid" && value == "123"));
        assert!(pairs.iter().any(|(key, value)| key == id_name && value == "456"));
        assert!(pairs.iter().any(|(key, value)| key == page_name && value == "3"));
        assert!(pairs
            .iter()
            .any(|(key, value)| (key == "ps" || key == "page_size") && value == "30"));
    }
    assert!(metadata_url("series:123:https://evil.test", 1).is_err());
}

#[test]
fn typed_api_metadata_enriches_only_matching_videos_and_preserves_positions() {
    let input = br#"{"_type":"playlist","title":"Collection","entries":[{"url":"https://www.bilibili.com/video/BV16Mtt6UE1K/"},{"url":"https://www.bilibili.com/video/BV1bRnb6DEfQ/"}]}"#;
    let mut page = parse_playlist(input, source(), 50).unwrap();
    let response = serde_json::to_vec(&serde_json::json!({"code":0,"data":{"archives":[
        {"bvid":"BV16Mtt6UE1K", "title":"真实标题", "duration":99},
        {"bvid":"not-bvid", "title":"should not be accepted", "duration":20},
    ]}}))
    .unwrap();
    let rows = parse_metadata(&response).unwrap();
    assert_eq!(rows.len(), 1);
    apply_metadata(&mut page, &rows);
    assert_eq!(page.entries[0].title, "真实标题");
    assert_eq!(page.entries[0].duration, Some(99.0));
    assert_eq!(page.entries[0].index, 51);
    assert!(page.entries[1].title.contains("BV1bRnb6DEfQ"));
    assert!(parse_metadata(br#"{"code":-412,"data":null}"#).is_err());
    let too_large = serde_json::to_vec(&serde_json::json!({"code":0,"data":{"archives":
        (0..31).map(|_| serde_json::json!({"bvid":"BV16Mtt6UE1K"})).collect::<Vec<_>>()
    }}))
    .unwrap();
    assert!(parse_metadata(&too_large).is_err());
}

#[test]
fn api_cookies_are_scoped_to_the_fixed_https_domain_and_request_path() {
    let jar = concat!(
        "# Netscape HTTP Cookie File\n",
        "#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tapp-session\n",
        "api.bilibili.com\tFALSE\t/x\tTRUE\t0\tapi-cookie\tallowed\n",
        "www.bilibili.com\tFALSE\t/\tTRUE\t0\tweb-only\tprivate\n",
        ".evilbilibili.com\tTRUE\t/\tTRUE\t0\tevil\tprivate\n",
        "bilibili.com\tFALSE\t/\tTRUE\t0\thost-only\tprivate\n",
        "api.bilibili.com\tFALSE\t/x/series/arch\tTRUE\t0\tpath-mismatch\tprivate\n",
    );
    let target = metadata_url("series:123:456", 1).unwrap();
    let cookie = cookie_header(jar, &target).unwrap().unwrap();
    assert_eq!(cookie.to_str().unwrap(), "SESSDATA=app-session; api-cookie=allowed");
    assert!(cookie.is_sensitive());
    for url in [
        "http://api.bilibili.com/x/series/archives",
        "https://evil.test/x/series/archives",
    ] {
        assert!(cookie_header(jar, &Url::parse(url).unwrap()).is_err());
    }
    assert!(cookie_header("api.bilibili.com\tFALSE\t/\tTRUE\t0\tsession\tbad\rvalue\n", &target).is_err());
}

#[test]
fn explicit_multipart_expansion_uses_a_stable_bv_identity_without_selecting_one_part() {
    for url in [
        "https://www.bilibili.com/video/BV16Mtt6UE1K/",
        "https://bilibili.com/video/BV16Mtt6UE1K?p=2&spm_id=tracking",
    ] {
        let source = collection_source(url).unwrap();
        assert_eq!(source.id, "parts:BV16Mtt6UE1K");
        assert_eq!(source.url, "https://www.bilibili.com/video/BV16Mtt6UE1K/");
    }
    for url in [
        "https://www.bilibili.com/video/BV16Mtt6UE1K?p=0",
        "https://www.bilibili.com/video/BV16Mtt6UE1K?p=-1",
        "https://www.bilibili.com/video/BV16Mtt6UE1K?p=1&p=2",
        "https://www.bilibili.com/video/BV16Mtt6UE1K?p=4294967296",
        "https://www.bilibili.com/video/invalid/",
        "https://www.bilibili.com/video/BV16Mtt6UE1K/extra",
    ] {
        assert!(collection_source(url).is_err(), "{url}");
    }
}

#[test]
fn multipart_entries_preserve_distinct_pages_and_original_positions() {
    let input = serde_json::json!({"_type":"playlist", "title":"分 P 课程", "entries":[
        {"url":"https://www.bilibili.com/video/BV16Mtt6UE1K?p=51"},
        {"url":"https://www.bilibili.com/video/BV16Mtt6UE1K?p=052&spm_id=tracking", "title":"第二节"},
    ]});
    let source = collection_source("https://www.bilibili.com/video/BV16Mtt6UE1K/").unwrap();
    let page = parse_playlist(&serde_json::to_vec(&input).unwrap(), source, 50).unwrap();
    assert_eq!(page.id, "parts:BV16Mtt6UE1K");
    assert_eq!(page.entries.len(), 2);
    assert_eq!(page.entries[0].index, 51);
    assert_eq!(page.entries[0].url, "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=51");
    assert_eq!(page.entries[1].index, 52);
    assert_eq!(page.entries[1].url, "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=52");
    assert_eq!(page.entries[1].title, "第二节");
}

#[test]
fn multipart_parser_rejects_other_videos_and_invalid_or_repeated_part_positions() {
    for second in [
        "https://www.bilibili.com/video/BV1bRnb6DEfQ/?p=2",
        "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=0",
        "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=1",
        "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=4",
        "https://www.bilibili.com/video/BV16Mtt6UE1K/?p=2&p=3",
        "https://www.bilibili.com/video/BV16Mtt6UE1K/",
    ] {
        let input = serde_json::json!({"_type":"playlist", "entries":[
            {"url":"https://www.bilibili.com/video/BV16Mtt6UE1K/?p=1"}, {"url":second},
        ]});
        let source = collection_source("https://www.bilibili.com/video/BV16Mtt6UE1K/").unwrap();
        assert!(
            parse_playlist(&serde_json::to_vec(&input).unwrap(), source, 0).is_err(),
            "{second}"
        );
    }
}

#[test]
fn a_single_video_expanded_explicitly_is_a_one_entry_directory() {
    let input = serde_json::json!({"_type":"video", "title":"单集内容", "duration":20.5,
        "webpage_url":"https://www.bilibili.com/video/BV16Mtt6UE1K/"});
    let source = collection_source("https://www.bilibili.com/video/BV16Mtt6UE1K/").unwrap();
    let page = parse_playlist(&serde_json::to_vec(&input).unwrap(), source, 0).unwrap();
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].index, 1);
    assert_eq!(page.entries[0].title, "单集内容");
    assert_eq!(page.entries[0].duration, Some(20.5));
    assert!(!page.has_more);
}
