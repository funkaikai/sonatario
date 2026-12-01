use super::*;

#[test]
fn douyin_logging_respects_domain_boundaries() {
    for url in ["https://www.douyin.com/video/123", "https://v.douyin.com/example/", "https://www.iesdouyin.com/share/video/123/"] {
        assert_eq!(media_platform(url), "douyin");
    }
    for url in ["https://douyin.com.evil.test/video/123", "https://evildouyin.com/video/123"] {
        assert_eq!(media_platform(url), "other");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn douyin_cookie_error_does_not_assume_the_browser_session_is_invalid() {
    let directory = tempfile::tempdir().unwrap();
    let executable = fake_downloader(directory.path(), "printf '%s\\n' 'ERROR: [Douyin] 123: Fresh cookies (not necessarily logged in) are needed' >&2\nexit 1");
    let request = RequestGuard::begin("test-douyin-session".into()).unwrap();
    let error = run_download(&|_, _| {}, &request, "https://www.douyin.com/video/123", &executable,
        "/unused", directory.path(), Instant::now(), None, DownloadKind::Audio, None).await.unwrap_err();
    assert!(error.to_string().contains("会话校验或平台兼容问题"));
    assert!(error.to_string().contains("本次未携带登录态"));
    assert!(error.to_string().contains("设置 → 收藏来源 → 抖音"));
    assert!(error.to_string().contains("本地文件"));
    assert!(!error.to_string().contains("需要有效的抖音浏览器会话"));
    assert!(!error.to_string().contains("B 站"));
    assert!(!error.to_string().contains("扫码"));
    assert!(!error.to_string().contains("Fresh cookies"));
}

#[cfg(unix)]
#[tokio::test]
async fn douyin_detail_forbidden_keeps_the_http_status_and_reports_the_supplied_login() {
    let directory = tempfile::tempdir().unwrap();
    let executable = fake_downloader(directory.path(), r#"
for arg in "$@"; do
    if [ "$arg" = '--no-warnings' ]; then exit 2; fi
done
printf '%s\n' 'WARNING: [Douyin] 123: Failed to download web detail JSON: HTTP Error 403: Forbidden' >&2
printf '%s\n' 'ERROR: [Douyin] 123: Fresh cookies (not necessarily logged in) are needed' >&2
exit 1
"#);
    let request = RequestGuard::begin("test-douyin-forbidden".into()).unwrap();
    let cookies = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
    let error = run_download(&|_, _| {}, &request, "https://www.douyin.com/video/123", &executable,
        "/unused", directory.path(), Instant::now(), None, DownloadKind::Audio, Some(cookies.path())).await.unwrap_err().to_string();
    assert!(error.contains("视频详情请求（HTTP 403）"));
    assert!(error.contains("本次已携带登录态"));
    assert!(!error.contains("Fresh cookies"));
}

#[cfg(unix)]
fn fake_downloader(directory: &Path, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = directory.join("fake-downloader");
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

#[cfg(unix)]
#[tokio::test]
async fn every_platform_explicitly_uses_the_selected_proxy_or_direct_access() {
    for (index, url) in [
        "https://www.bilibili.com/video/BV16Mtt6UE1K/",
        "https://bilibili.com/video/BV16Mtt6UE1K/",
        "https://www.youtube.com/watch?v=Vs_MXCT5yQM",
        "https://youtu.be/Vs_MXCT5yQM",
        "https://www.youtube-nocookie.com/embed/Vs_MXCT5yQM",
        "https://www.douyin.com/video/test",
        "https://www.xiaohongshu.com/explore/test",
        "https://weibo.com/test",
        "https://example.com/audio",
    ]
    .into_iter()
    .enumerate()
    {
        for (mode, proxy) in [None, Some("http://127.0.0.1:8800"), Some("socks5://[::1]:1080")]
            .into_iter()
            .enumerate()
        {
            let directory = tempfile::tempdir().unwrap();
            let executable = fake_downloader(
                directory.path(),
                r#"
cd "$(dirname "$0")"
printf '%s\n' "$@" > arguments
printf '%s\n' 'VIBE_TITLE:"Proxy test"'
"#,
            );
            let request = RequestGuard::begin(format!("test-explicit-proxy-{index}-{mode}")).unwrap();
            let result = run_attempt(
                &|_, _| {},
                &request,
                url,
                &executable,
                "/unused",
                directory.path(),
                Instant::now(),
                None,
                proxy,
                DownloadKind::Audio,
            )
            .await
            .unwrap();
            assert!(result.is_ok());
            let arguments = std::fs::read_to_string(directory.path().join("arguments")).unwrap();
            let arguments: Vec<_> = arguments.lines().collect();
            let actual_proxy = arguments.windows(2).find(|pair| pair[0] == "--proxy").map(|pair| pair[1]);
            assert_eq!(actual_proxy, Some(proxy.unwrap_or("")), "{url}");
            assert_eq!(arguments.iter().filter(|arg| **arg == "--proxy").count(), 1);
            assert!(arguments.contains(&"--ignore-config"));
            assert_eq!(&arguments[arguments.len() - 2..], &["--", url]);
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn proxy_environment_is_removed_from_the_child_without_mutating_the_test_process() {
    let variables = [
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "HtTp_PrOxY",
        "ftp_proxy",
        "rsync_proxy",
    ];
    let original: Vec<_> = variables.iter().map(std::env::var_os).collect();
    for proxy in [None, Some("http://127.0.0.1:8800")] {
        let mut command = Command::new("/usr/bin/env");
        for name in variables {
            command.env(name, "private-child-only");
        }
        command.env("VIBE_PROXY_TEST_PRESERVED", "preserved");
        configure_download_proxy(&mut command, proxy);
        let overrides: Vec<_> = command
            .as_std()
            .get_envs()
            .map(|(name, value)| (name.to_owned(), value.map(|v| v.to_owned())))
            .collect();
        for name in variables {
            assert!(overrides.iter().any(|(key, value)| key == name && value.is_none()));
        }
        // env itself cannot consume yt-dlp flags; inspect the exact configured overrides,
        // then execute env with those same overrides to verify the child environment.
        let mut child = Command::new("/usr/bin/env");
        for (name, value) in overrides {
            match value {
                Some(value) => {
                    child.env(name, value);
                }
                None => {
                    child.env_remove(name);
                }
            }
        }
        let output = child.output().await.unwrap();
        assert!(output.status.success());
        let environment = String::from_utf8(output.stdout).unwrap();
        assert!(!environment.contains("private-child-only"));
        assert!(environment.lines().any(|line| line == "VIBE_PROXY_TEST_PRESERVED=preserved"));
    }
    assert_eq!(variables.iter().map(std::env::var_os).collect::<Vec<_>>(), original);
}

#[cfg(unix)]
#[tokio::test]
async fn retries_transient_failures_twice_then_accepts_success() {
    let directory = tempfile::tempdir().unwrap();
    let executable = fake_downloader(
        directory.path(),
        r#"
cd "$(dirname "$0")"
count=0
if [ -f attempts ]; then read -r count < attempts; fi
count=$((count + 1))
printf '%s\n' "$count" > attempts
while [ "$#" -gt 0 ]; do
    if [ "$1" = --proxy ]; then shift; printf '%s\n' "$1" >> proxies; fi
    shift
done
if [ "$count" -lt 3 ]; then
    printf '%s\n' 'ERROR: Connection reset by peer' >&2
    exit 1
fi
printf '%s\n' 'VIBE_TITLE:"Recovered audio"'
"#,
    );
    let request = RequestGuard::begin("test-retry-recovery".to_string()).unwrap();
    let started = Instant::now();
    let result = run_download(
        &|_, _| {},
        &request,
        "https://example.com/audio",
        &executable,
        "/unused",
        directory.path(),
        Instant::now(),
        Some("socks5://127.0.0.1:1080"),
        DownloadKind::Audio,
        None,
    )
    .await
    .unwrap();
    assert_eq!(result, "Recovered audio");
    assert_eq!(
        std::fs::read_to_string(directory.path().join("attempts")).unwrap().trim(),
        "3"
    );
    assert!(started.elapsed() >= Duration::from_secs(7));
    assert_eq!(
        std::fs::read_to_string(directory.path().join("proxies")).unwrap(),
        "socks5://127.0.0.1:1080\n".repeat(3)
    );
}

#[cfg(unix)]
#[tokio::test]
async fn never_retries_a_platform_rejection() {
    let directory = tempfile::tempdir().unwrap();
    let executable = fake_downloader(
        directory.path(),
        r#"
cd "$(dirname "$0")"
printf 'attempt\n' >> attempts
printf '%s\n' 'ERROR: Unable to download webpage: HTTP Error 412: Precondition Failed' >&2
exit 1
"#,
    );
    let request = RequestGuard::begin("test-412-single-attempt".to_string()).unwrap();
    let error = run_download(
        &|_, _| {},
        &request,
        "https://example.com/audio",
        &executable,
        "/unused",
        directory.path(),
        Instant::now(),
        None,
        DownloadKind::Audio,
        None,
    )
    .await
    .unwrap_err();
    assert!(error.to_string().contains("412"));
    assert_eq!(
        std::fs::read_to_string(directory.path().join("attempts")).unwrap(),
        "attempt\n"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn failed_attempts_keep_the_exit_code_and_last_completed_stage() {
    for (marker, expected_phase) in [
        ("", "extracting"),
        ("VIBE_TITLE:\"Video title\"", "downloading"),
        ("VIBE_PROGRESS: 15.0%", "downloading"),
        ("VIBE_PREPARING", "postprocessing"),
        ("VIBE_PREPARING m4a", "postprocessing"),
        ("VIBE_PREPARING\nVIBE_PROGRESS: 100%", "postprocessing"),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let executable = fake_downloader(
            directory.path(),
            &format!("printf '%s\\n' '{marker}'\nprintf '%s\\n' 'ERROR: diagnostic secret' >&2\nexit 7"),
        );
        let request = RequestGuard::begin(format!("test-failure-stage-{}", crate::ffmpeg::random_string(8))).unwrap();
        let failure = run_attempt(
            &|_, _| {},
            &request,
            "https://example.com/media",
            &executable,
            "/unused",
            directory.path(),
            Instant::now(),
            None,
            None,
            DownloadKind::Audio,
        )
        .await
        .unwrap()
        .err()
        .expect("the fake process exits unsuccessfully");
        assert_eq!(failure.exit_code, Some(7));
        assert_eq!(failure.phase, expected_phase);
        assert_eq!(failure.reason.code, "download_failed");
        assert!(!failure.reason.message.contains("secret"));
    }
}

#[cfg(unix)]
#[tokio::test]
async fn cancelling_during_backoff_does_not_start_another_attempt() {
    let directory = tempfile::tempdir().unwrap();
    let executable = fake_downloader(
        directory.path(),
        r#"
cd "$(dirname "$0")"
printf 'attempt\n' >> attempts
printf '%s\n' 'ERROR: Connection reset by peer' >&2
exit 1
"#,
    );
    let request = RequestGuard::begin("test-cancel-backoff".to_string()).unwrap();
    let flag = request.flag.clone();
    // The callback fires when the failed attempt enters its retry backoff.
    let cancel_at_backoff = |_, _| {
        flag.store(true, Ordering::SeqCst);
    };
    let error = tokio::time::timeout(
        Duration::from_secs(2),
        run_download(
            &cancel_at_backoff,
            &request,
            "https://example.com/audio",
            &executable,
            "/unused",
            directory.path(),
            Instant::now(),
            None,
            DownloadKind::Audio,
        None,
        ),
    )
    .await
    .expect("backoff cancellation must be prompt")
    .unwrap_err();
    assert!(error.to_string().contains("取消"));
    assert_eq!(
        std::fs::read_to_string(directory.path().join("attempts")).unwrap(),
        "attempt\n"
    );
}

#[test]
fn task_ids_cannot_be_paths_and_duplicate_active_tasks_are_rejected() {
    assert!(RequestGuard::begin("../escape".to_string()).is_err());
    let guard = RequestGuard::begin("test-unique-task".to_string()).unwrap();
    assert!(RequestGuard::begin(guard.id.clone()).is_err());
}

#[test]
fn cancellation_before_registration_is_not_lost() {
    let id = "test-pre-cancelled".to_string();
    cancel_media_download(id.clone()).unwrap();
    let guard = RequestGuard::begin(id).unwrap();
    assert!(ensure_active(&guard.flag).is_err());
}

#[test]
fn cancellation_is_isolated_to_its_request() {
    let first = RequestGuard::begin("test-isolated-one".to_string()).unwrap();
    let second = RequestGuard::begin("test-isolated-two".to_string()).unwrap();
    cancel_media_download(first.id.clone()).unwrap();
    assert!(ensure_active(&first.flag).is_err());
    assert!(ensure_active(&second.flag).is_ok());
}

#[test]
fn process_data_does_not_become_a_command_or_unbounded_title() {
    assert_eq!(parse_progress("VIBE_PROGRESS: 42.3%"), Some(42.3));
    assert_eq!(parse_progress("VIBE_PROGRESS: NaN"), None);
    assert_eq!(parse_progress("VIBE_PROGRESS: 101%"), None);
    assert_eq!(
        parse_title("VIBE_TITLE:\"中文视频\\n标题\""),
        Some("中文视频标题".to_string())
    );
    assert_eq!(parse_title("VIBE_TITLE:{\"title\":\"bad\"}"), None);
}

#[test]
fn download_errors_never_echo_urls_tokens_or_raw_process_output() {
    let raw = "ERROR: https://example.com/private?token=secret HTTP Error 403";
    assert!(!DownloadFailure::classify(raw).message.contains("secret"));
    assert!(DownloadFailure::classify("ERROR: Sign in to confirm your age")
        .message
        .contains("登录"));
    assert!(!DownloadFailure::classify(raw).message.contains("需要登录"));
}

#[test]
fn bounded_output_keeps_the_final_error_on_a_utf8_boundary() {
    let mut output = "旧记录".repeat(MAX_ERROR_BYTES);
    retain_error_tail(&mut output, "ERROR: HTTP Error 412: Precondition Failed");
    assert!(output.len() <= MAX_ERROR_BYTES);
    assert_eq!(DownloadFailure::classify(&output).http_status, Some(412));
}

#[tokio::test]
async fn an_expired_task_deadline_never_spawns_a_downloader() {
    let directory = tempfile::tempdir().unwrap();
    let request = RequestGuard::begin("test-expired-deadline".to_string()).unwrap();
    let error = run_download(
        &|_, _| {},
        &request,
        "https://example.com/audio",
        Path::new("/nonexistent-downloader"),
        "/unused",
        directory.path(),
        Instant::now() - DOWNLOAD_TIMEOUT,
        None,
        DownloadKind::Audio,
        None,
    )
    .await
    .unwrap_err();
    assert!(error.to_string().contains("超时"));
}

#[tokio::test]
async fn drains_long_and_non_utf8_process_output_without_blocking() {
    let data = [vec![0xff; MAX_LINE_BYTES * 2], b"\nnext\n".to_vec()].concat();
    let (tx, mut rx) = mpsc::channel(4);
    read_output(data.as_slice(), tx).await;
    assert!(rx.recv().await.unwrap().len() <= MAX_LINE_BYTES * 3);
    assert_eq!(rx.recv().await.as_deref(), Some("next"));
    assert!(rx.recv().await.is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn cancels_a_silent_downloader_without_waiting_for_a_line() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let executable = directory.path().join("silent-downloader");
    std::fs::write(&executable, "#!/bin/sh\nsleep 30\n").unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
    let request = RequestGuard::begin("test-silent-cancel".to_string()).unwrap();
    let flag = request.flag.clone();
    let cancel = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(150)).await;
        flag.store(true, Ordering::SeqCst);
    });
    let progress = |_, _| {};
    let result = tokio::time::timeout(
        Duration::from_secs(3),
        run_download(
            &progress,
            &request,
            "https://example.com/audio",
            &executable,
            "/unused",
            directory.path(),
            Instant::now(),
            None,
            DownloadKind::Audio,
        None,
        ),
    )
    .await
    .expect("cancellation must not wait for child stdout");
    assert!(result.unwrap_err().to_string().contains("取消"));
    cancel.await.unwrap();
}

#[tokio::test]
async fn verifies_real_audio_and_rejects_non_audio_when_ffmpeg_is_available() {
    let Some(ffmpeg) = crate::ffmpeg::find_ffmpeg_path() else {
        return;
    };
    let ffmpeg = ffmpeg.to_str().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("sample.wav");
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 16_000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(&path, spec).unwrap();
    for index in 0..8000 {
        let sample = ((index as f32 * 440.0 * std::f32::consts::TAU / 16000.0).sin() * 10000.0) as i16;
        writer.write_sample(sample).unwrap();
    }
    writer.finalize().unwrap();
    let flag = AtomicBool::new(false);
    verify_audio(&path, ffmpeg, &flag, Duration::from_secs(30)).await.unwrap();
    std::fs::write(&path, b"<html>this is not an audio track</html>").unwrap();
    assert!(verify_audio(&path, ffmpeg, &flag, Duration::from_secs(30))
        .await
        .unwrap_err()
        .to_string()
        .contains("音轨"));
    std::fs::write(&path, b"").unwrap();
    assert!(verify_audio(&path, ffmpeg, &flag, Duration::from_secs(30)).await.is_err());
}

#[tokio::test]
#[ignore = "requires explicit public media URL, downloader and FFmpeg paths"]
async fn downloads_and_verifies_real_public_media() {
    let url = std::env::var("VIBE_MEDIA_TEST_URL").expect("VIBE_MEDIA_TEST_URL");
    let executable = PathBuf::from(std::env::var("VIBE_MEDIA_TEST_YTDLP").expect("VIBE_MEDIA_TEST_YTDLP"));
    let ffmpeg = std::env::var("VIBE_MEDIA_TEST_FFMPEG").expect("VIBE_MEDIA_TEST_FFMPEG");
    let proxy = std::env::var("VIBE_MEDIA_TEST_PROXY").ok();
    let request = RequestGuard::begin(format!("test-real-{}", crate::ffmpeg::random_string(8))).unwrap();
    let source = prepare_media_source(&url, proxy.as_deref())
        .await
        .expect("public source validation");
    let directory = tempfile::tempdir().unwrap();
    let progress = |stage, value| eprintln!("media stage={stage} progress={value:?}");
    let result = run_download(
        &progress,
        &request,
        source.url.as_str(),
        &executable,
        &ffmpeg,
        directory.path(),
        Instant::now(),
        proxy.as_deref(),
        DownloadKind::Audio,
        None,
    )
    .await;
    if let Ok(expected) = std::env::var("VIBE_MEDIA_TEST_EXPECT_ERROR") {
        let error = result.expect_err("explicit diagnostic expected a rejected download");
        assert!(error.to_string().contains(&expected), "unexpected safe error: {error}");
        eprintln!("expected media rejection: {error}");
        return;
    }
    let title = result.expect("download and audio extraction");
    let path = directory.path().join("media.m4a");
    verify_audio(&path, &ffmpeg, &request.flag, Duration::from_secs(30))
        .await
        .expect("nonempty decodable audio");
    assert!(!title.is_empty());
    assert!(std::fs::metadata(&path).unwrap().len() > 0);
    // An explicitly supplied output lets the coordinator feed the verified artifact to STT.
    if let Ok(output) = std::env::var("VIBE_MEDIA_TEST_OUTPUT") {
        std::fs::copy(&path, output).expect("copy verified test audio");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn forwards_app_owned_platform_login_as_a_file_without_exposing_its_contents() {
    let directory = tempfile::tempdir().unwrap();
    let jar = directory.path().join("private login.txt");
    std::fs::write(&jar, "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsynthetic-login\n").unwrap();
    let executable = fake_downloader(directory.path(), r#"
cd "$(dirname "$0")"
printf '%s\n' "$@" > arguments
printf '%s\n' 'VIBE_TITLE:"Saved video"'
"#);
    let request = RequestGuard::begin("test-favorites-download-login".to_owned()).unwrap();
    let result = run_download(
        &|_, _| {}, &request, "https://www.youtube.com/watch?v=Vs_MXCT5yQM", &executable,
        "/unused", directory.path(), Instant::now(), None, DownloadKind::Audio, Some(&jar),
    ).await.unwrap();
    assert_eq!(result, "Saved video");
    let arguments = std::fs::read_to_string(directory.path().join("arguments")).unwrap();
    let args: Vec<_> = arguments.lines().collect();
    assert_eq!(args.windows(2).find(|pair| pair[0] == "--cookies").map(|pair| pair[1]), jar.to_str());
    assert_eq!(args.iter().filter(|arg| **arg == "--cookies").count(), 1);
    assert!(!arguments.contains("synthetic-login"));
}
