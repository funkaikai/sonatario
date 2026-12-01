use super::*;
use crate::cmd::media_download::{run_download, RequestGuard};

fn ffmpeg() -> PathBuf {
    crate::ffmpeg::find_ffmpeg_path().expect("the app's existing FFmpeg is required")
}

fn generate(path: &Path, video: bool, audio: bool) {
    let mut command = std::process::Command::new(ffmpeg());
    command.args(["-nostdin", "-v", "error"]);
    if video {
        command.args(["-f", "lavfi", "-i", "color=c=blue:s=160x90:r=5:d=1"]);
    }
    if audio {
        command.args(["-f", "lavfi", "-i", "sine=duration=1"]);
    }
    command
        .args(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y"])
        .arg(path);
    assert!(command.status().unwrap().success());
}

#[tokio::test]
async fn stages_full_video_with_audio_instead_of_extracting_an_audio_copy() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("media.mp4");
    generate(&source, true, true);
    let ffmpeg = ffmpeg();
    let flag = AtomicBool::new(false);
    let staged = stage_output(
        DownloadKind::Video,
        directory.path(),
        ffmpeg.to_str().unwrap(),
        &flag,
        Instant::now(),
    )
    .await
    .unwrap();
    assert!(!source.exists());
    assert!(staged.is_file());
    assert_eq!(staged.extension().unwrap(), "mp4");
    verify_audio(&staged, ffmpeg.to_str().unwrap(), &flag, Duration::from_secs(10))
        .await
        .unwrap();
    verify_video(&staged, ffmpeg.to_str().unwrap(), &flag, Duration::from_secs(10))
        .await
        .unwrap();
    std::fs::remove_file(staged).unwrap();
}

#[tokio::test]
async fn audio_mode_keeps_the_existing_m4a_output() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("media.m4a");
    generate(&source, false, true);
    let ffmpeg = ffmpeg();
    let staged = stage_output(
        DownloadKind::Audio,
        directory.path(),
        ffmpeg.to_str().unwrap(),
        &AtomicBool::new(false),
        Instant::now(),
    )
    .await
    .unwrap();
    assert_eq!(staged.extension().unwrap(), "m4a");
    assert!(staged.is_file());
    std::fs::remove_file(staged).unwrap();
}

#[tokio::test]
async fn missing_audio_or_video_is_not_published_as_a_retained_video() {
    let ffmpeg = ffmpeg();
    for (video, audio, expected) in [(true, false, "音轨"), (false, true, "视频画面")] {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("media.mp4");
        generate(&source, video, audio);
        let error = stage_output(
            DownloadKind::Video,
            directory.path(),
            ffmpeg.to_str().unwrap(),
            &AtomicBool::new(false),
            Instant::now(),
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains(expected), "{error}");
        assert!(source.is_file(), "failed verification remains inside its tempfile scope");
    }
}

#[tokio::test]
async fn album_art_does_not_count_as_video() {
    let directory = tempfile::tempdir().unwrap();
    let audio = directory.path().join("audio.m4a");
    generate(&audio, false, true);
    let cover = directory.path().join("cover.jpg");
    let ffmpeg = ffmpeg();
    assert!(std::process::Command::new(&ffmpeg)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=160x90",
            "-frames:v",
            "1",
            "-update",
            "1",
            "-y"
        ])
        .arg(&cover)
        .status()
        .unwrap()
        .success());
    let source = directory.path().join("media.mp4");
    assert!(std::process::Command::new(&ffmpeg)
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(&audio)
        .arg("-i")
        .arg(&cover)
        .args([
            "-map",
            "0:a",
            "-map",
            "1:v",
            "-c",
            "copy",
            "-disposition:v:0",
            "attached_pic",
            "-y"
        ])
        .arg(&source)
        .status()
        .unwrap()
        .success());
    let error = stage_output(
        DownloadKind::Video,
        directory.path(),
        ffmpeg.to_str().unwrap(),
        &AtomicBool::new(false),
        Instant::now(),
    )
    .await
    .unwrap_err();
    assert!(error.to_string().contains("视频画面"), "{error}");
}

#[cfg(unix)]
#[tokio::test]
async fn output_rejects_missing_ambiguous_and_symlink_media() {
    let directory = tempfile::tempdir().unwrap();
    assert!(DownloadKind::Video.output(directory.path()).await.is_err());
    let source = directory.path().join("media.mp4");
    std::fs::write(&source, "synthetic").unwrap();
    std::fs::write(directory.path().join("media.mkv"), "synthetic").unwrap();
    assert!(DownloadKind::Video.output(directory.path()).await.is_err());
    std::fs::remove_file(directory.path().join("media.mkv")).unwrap();
    let target = directory.path().join("other.mp4");
    std::fs::rename(&source, &target).unwrap();
    std::os::unix::fs::symlink(&target, &source).unwrap();
    assert!(DownloadKind::Video.output(directory.path()).await.is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn video_download_reuses_progress_proxy_and_transient_retry() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let executable = directory.path().join("fake-downloader");
    std::fs::write(
        &executable,
        r#"#!/bin/sh
cd "$(dirname "$0")"
count=0
if [ -f attempts ]; then read -r count < attempts; fi
count=$((count + 1))
printf '%s\n' "$count" > attempts
printf '%s\n' "$@" > arguments
if [ "$count" -eq 1 ]; then printf '%s\n' 'ERROR: Connection reset by peer' >&2; exit 1; fi
printf '%s\n' 'VIBE_TITLE:"Retained video"' 'VIBE_PROGRESS: 75.0%' 'VIBE_PREPARING mp4'
"#,
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let request = RequestGuard::begin(format!("video-retry-{}", uuid::Uuid::new_v4())).unwrap();
    let phases = std::sync::Mutex::new(Vec::new());
    let progress = |stage, percent| phases.lock().unwrap().push((stage, percent));
    let title = run_download(
        &progress,
        &request,
        "https://example.com/video",
        &executable,
        "/unused",
        directory.path(),
        Instant::now(),
        Some("http://127.0.0.1:8800"),
        DownloadKind::Video,
        None,
    )
    .await
    .unwrap();
    assert_eq!(title, "Retained video");
    assert_eq!(
        std::fs::read_to_string(directory.path().join("attempts")).unwrap().trim(),
        "2"
    );
    let arguments = std::fs::read_to_string(directory.path().join("arguments")).unwrap();
    assert!(arguments.contains("http://127.0.0.1:8800"));
    assert!(arguments.contains("--merge-output-format"));
    assert!(!arguments.lines().any(|line| line == "-x"));
    assert!(phases.lock().unwrap().contains(&("preparing", None)));
}

#[cfg(unix)]
#[tokio::test]
async fn a_cdn_denial_is_not_retried_in_video_mode() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let executable = directory.path().join("fake-downloader");
    std::fs::write(&executable, "#!/bin/sh\ncd \"$(dirname \"$0\")\"\nprintf 'attempt\\n' >> attempts\nprintf '%s\\n' 'ERROR: HTTP Error 567: Unknown Status' >&2\nexit 1\n").unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let request = RequestGuard::begin(format!("video-denied-{}", uuid::Uuid::new_v4())).unwrap();
    let failure = run_download(
        &|_, _| {},
        &request,
        "https://example.com/video",
        &executable,
        "/unused",
        directory.path(),
        Instant::now(),
        None,
        DownloadKind::Video,
        None,
    )
    .await
    .unwrap_err();
    assert!(failure.to_string().contains("HTTP 567"));
    assert_eq!(
        std::fs::read_to_string(directory.path().join("attempts")).unwrap(),
        "attempt\n"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn cancelled_video_probe_kills_its_process() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let executable = directory.path().join("fake-ffmpeg");
    let marker = directory.path().join("started");
    std::fs::write(
        &executable,
        format!("#!/bin/sh\necho $$ > '{}'\nexec /bin/sleep 30\n", marker.display()),
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let flag = AtomicBool::new(false);
    let work = verify_video(
        Path::new("/unused"),
        executable.to_str().unwrap(),
        &flag,
        Duration::from_secs(30),
    );
    let cancel = async {
        tokio::time::timeout(Duration::from_secs(2), async {
            while !marker.is_file() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        flag.store(true, std::sync::atomic::Ordering::SeqCst);
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(3), async { tokio::join!(work, cancel) })
        .await
        .unwrap();
    assert!(result.unwrap_err().to_string().contains("取消"));
    let pid = std::fs::read_to_string(marker).unwrap();
    assert!(!std::process::Command::new("/bin/kill")
        .args(["-0", pid.trim()])
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap()
        .success());
}

#[test]
fn video_duration_must_be_finite_and_positive() {
    assert_eq!(duration("Duration: 04:00:00.00, start: 0"), Some(14_400.0));
    for invalid in [
        "Duration: N/A, start: 0",
        "Duration: 00:00:NaN, start: 0",
        "Duration: 00:00:0, start: 0",
    ] {
        assert_eq!(duration(invalid), None);
    }
}
