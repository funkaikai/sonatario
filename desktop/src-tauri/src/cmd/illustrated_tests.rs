use super::*;
use std::{path::PathBuf, time::Duration};

fn fixture() -> Manifest {
    Manifest {
        version: 1,
        duration: 1200,
        frames: vec![IllustratedFrame {
            time: 0,
            image: "frame-0001.jpg".into(),
        }],
        limited: false,
    }
}

fn write_fixture(directory: &Path) {
    std::fs::create_dir_all(directory).unwrap();
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode("/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAQABADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLAE1/f//Z").unwrap();
    std::fs::write(directory.join("frame-0001.jpg"), bytes).unwrap();
    storage::write_manifest(directory, &fixture()).unwrap();
}

#[test]
fn manifest_is_relative_bounded_and_monotonic() {
    assert!(storage::validate(&fixture()).is_ok());
    for name in [
        "../frame-0001.jpg",
        "/tmp/frame-0001.jpg",
        "frame-0000.jpg",
        "frame-9999.jpg",
        "frame-0001.png",
    ] {
        let mut manifest = fixture();
        manifest.frames[0].image = name.into();
        assert!(storage::validate(&manifest).is_err());
    }
    let mut manifest = fixture();
    manifest.frames.push(manifest.frames[0].clone());
    assert!(storage::validate(&manifest).is_err());
    let mut manifest = fixture();
    manifest.duration = MAX_DURATION + 1;
    assert!(storage::validate(&manifest).is_err());
    let value = serde_json::to_value(fixture()).unwrap();
    assert!(value.get("directory").is_none());
}

#[test]
fn stable_pictures_are_deduplicated_and_motion_is_bounded() {
    let mut selector = video::Selector::new(12.0);
    for i in 0..12 {
        selector.sample(i as f64, &vec![if i < 6 { 40 } else { 200 }; 160 * 90]);
    }
    assert_eq!(selector.times, vec![0.0, 6.0]);
    let mut selector = video::Selector::new(14_400.0);
    for i in 0..14_400 {
        selector.sample(i as f64, &vec![if i % 2 == 0 { 30 } else { 210 }; 160 * 90]);
    }
    assert!(selector.times.len() <= MAX_FRAMES);
    assert!(video::parse_duration("Duration: 01:02:03.45, start: 0.0").is_some_and(|value| (value - 3723.45).abs() < 0.01));
    assert!(video::parse_duration("Duration: N/A, start: 0.0").is_none());
}

#[test]
fn attachment_save_reopen_and_failed_regeneration_preserve_previous() {
    let root = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(root.path()).unwrap();
    let source = root.join("source");
    write_fixture(&source);
    let target = root.join("project/illustrated-notes");
    let note = storage::save_to(&source, &target, &root, None).unwrap();
    assert_eq!(storage::load_from(&target, &root).unwrap().unwrap().directory, note.directory);
    let second = storage::save_to(&source, &target, &root, None).unwrap();
    let third = storage::save_to(&source, &target, &root, None).unwrap();
    assert!(!Path::new(&note.directory).exists());
    assert!(Path::new(&second.directory).exists());
    let note = third;
    std::fs::write(source.join("frame-0001.jpg"), b"invalid image").unwrap();
    assert!(storage::save_to(&source, &target, &root, None).is_err());
    assert_eq!(storage::load_from(&target, &root).unwrap().unwrap().directory, note.directory);
    let flag = std::sync::atomic::AtomicBool::new(true);
    assert!(storage::save_to(&source, &target, &root, Some(&flag)).is_err());
    assert_eq!(storage::load_from(&target, &root).unwrap().unwrap().directory, note.directory);
    std::fs::write(target.join("current.json"), b"\"../source\"").unwrap();
    assert!(storage::load_from(&target, &root).is_err());
}

#[cfg(unix)]
#[test]
fn image_and_generation_symlinks_cannot_escape_projects() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(root.path()).unwrap();
    let outside = tempfile::tempdir().unwrap();
    write_fixture(outside.path());
    let target = root.join("attachments");
    std::fs::create_dir(&target).unwrap();
    let name = uuid::Uuid::new_v4().to_string();
    symlink(outside.path(), target.join(&name)).unwrap();
    std::fs::write(target.join("current.json"), serde_json::to_vec(&name).unwrap()).unwrap();
    assert!(storage::load_from(&target, &root).is_err());
    let local = root.join("local");
    write_fixture(&local);
    std::fs::remove_file(local.join("frame-0001.jpg")).unwrap();
    symlink(outside.path().join("frame-0001.jpg"), local.join("frame-0001.jpg")).unwrap();
    assert!(storage::jpeg(&local.join("frame-0001.jpg")).is_err());
}

#[cfg(unix)]
#[test]
fn project_root_alias_is_allowed_but_internal_symlinks_and_traversal_are_not() {
    use std::os::unix::fs::symlink;
    let fixture = tempfile::tempdir().unwrap();
    let fixture = std::fs::canonicalize(fixture.path()).unwrap();
    let root = fixture.join("projects");
    std::fs::create_dir(&root).unwrap();
    let alias = fixture.join("projects-alias");
    symlink(&root, &alias).unwrap();
    let source = fixture.join("source");
    write_fixture(&source);
    let target = alias.join("project/illustrated-notes");
    let note = storage::save_to(&source, &target, &root, None).unwrap();
    let reopened = storage::load_from(&target, &root).unwrap().unwrap();
    assert_eq!(
        std::fs::canonicalize(note.directory).unwrap(),
        PathBuf::from(reopened.directory)
    );
    assert!(storage::load_from(&alias.join("project/../project/illustrated-notes"), &root).is_err());
    symlink(root.join("project"), root.join("project-alias")).unwrap();
    assert!(storage::load_from(&alias.join("project-alias/illustrated-notes"), &root).is_err());
    // A link back to the root inside the root must not become another accepted prefix.
    symlink(&root, root.join("root-alias")).unwrap();
    assert!(storage::load_from(&alias.join("root-alias/project/illustrated-notes"), &root).is_err());
}

fn ffmpeg() -> PathBuf {
    crate::ffmpeg::find_ffmpeg_path().expect("the app's existing FFmpeg is required")
}

#[tokio::test]
async fn real_three_page_video_produces_distinct_jpegs_and_correct_timeline() {
    let ffmpeg = ffmpeg();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("slides.mp4");
    let status = std::process::Command::new(&ffmpeg)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=640x360:r=5:d=6",
            "-f",
            "lavfi",
            "-i",
            "color=c=green:s=640x360:r=5:d=6",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=640x360:r=5:d=6",
            "-filter_complex",
            "[0:v][1:v][2:v]concat=n=3:v=1:a=0[out]",
            "-map",
            "[out]",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-y",
        ])
        .arg(&path)
        .status()
        .unwrap();
    assert!(status.success());
    let output = directory.path().join("output");
    std::fs::create_dir(&output).unwrap();
    let request = RequestGuard::begin(format!("illustrated-test-{}", uuid::Uuid::new_v4())).unwrap();
    let note = video::extract(&path, &output, ffmpeg.to_str().unwrap(), &request, &|_, _, _| {})
        .await
        .unwrap();
    assert_eq!(note.duration, 1800);
    assert_eq!(note.frames.iter().map(|frame| frame.time).collect::<Vec<_>>(), [0, 600, 1200]);
    for frame in &note.frames {
        let bytes = storage::jpeg(&output.join(&frame.image)).unwrap();
        assert!(bytes.len() < MAX_IMAGE as usize);
    }
    assert_ne!(
        std::fs::read(output.join(&note.frames[0].image)).unwrap(),
        std::fs::read(output.join(&note.frames[1].image)).unwrap()
    );
    storage::write_manifest(&output, &note).unwrap();
    assert_eq!(storage::read_manifest(&output).unwrap().frames.len(), 3);
}

#[tokio::test]
async fn audio_only_and_broken_media_do_not_create_fake_pictures() {
    let ffmpeg = ffmpeg();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("audio.wav");
    assert!(std::process::Command::new(&ffmpeg)
        .args(["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-y"])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    let request = RequestGuard::begin(format!("illustrated-audio-{}", uuid::Uuid::new_v4())).unwrap();
    assert!(
        video::extract(&path, directory.path(), ffmpeg.to_str().unwrap(), &request, &|_, _, _| {})
            .await
            .unwrap_err()
            .to_string()
            .contains("纯音频")
    );
    std::fs::write(&path, "not media").unwrap();
    assert!(
        video::extract(&path, directory.path(), ffmpeg.to_str().unwrap(), &request, &|_, _, _| {})
            .await
            .is_err()
    );
}

#[cfg(unix)]
#[tokio::test]
async fn cancelling_a_running_ffmpeg_probe_stops_its_process() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let ffmpeg = directory.path().join("ffmpeg-probe");
    let marker = directory.path().join("started");
    std::fs::write(
        &ffmpeg,
        format!("#!/bin/sh\necho $$ > '{}'\nexec /bin/sleep 30\n", marker.display()),
    )
    .unwrap();
    std::fs::set_permissions(&ffmpeg, std::fs::Permissions::from_mode(0o700)).unwrap();
    let id = format!("illustrated-cancel-{}", uuid::Uuid::new_v4());
    let request = RequestGuard::begin(id.clone()).unwrap();
    let input = directory.path().join("video.mp4");
    std::fs::write(&input, "synthetic").unwrap();
    let extracting = video::extract(&input, directory.path(), ffmpeg.to_str().unwrap(), &request, &|_, _, _| {});
    let cancel = async {
        tokio::time::timeout(Duration::from_secs(2), async {
            while !marker.exists() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        crate::cmd::media_download::cancel_media_download(id).unwrap();
    };
    let (result, ()) = tokio::join!(extracting, cancel);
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
fn truncated_or_oversized_jpegs_are_rejected() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("picture.jpg");
    std::fs::write(&path, [0xff, 0xd8, 0xff, 0xd9]).unwrap();
    assert!(storage::jpeg(&path).is_err());
    std::fs::write(&path, vec![0xff; MAX_IMAGE as usize + 1]).unwrap();
    assert!(storage::jpeg(&path).is_err());
}

#[test]
fn cdn_denial_is_a_fixed_error_without_expiring_login_or_retrying() {
    let reason = crate::cmd::media_failure::DownloadFailure::classify(
        "ERROR: [download] Got error: HTTP Error 567: Unknown Status https://cdn.example/?token=synthetic-secret",
    );
    assert_eq!(reason.code, "cdn_access_denied");
    assert_eq!(reason.http_status, Some(567));
    assert!(!reason.auth_expired);
    assert_eq!(reason.retry_delay(0), None);
    let cause: eyre::Error = video::DownloadError {
        reason,
        bilibili: true,
        authenticated: true,
    }
    .into();
    let failure = cause.downcast_ref::<video::DownloadError>().unwrap();
    assert!(failure.to_string().contains("HTTP 567"));
    assert!(!format!("{failure:?} {failure}").contains("synthetic-secret"));
    assert!(failure.to_string().contains("已携带登录态"));
    assert!(!failure.to_string().contains("重新登录"));
}

#[test]
fn login_requirement_and_connection_errors_keep_distinct_safe_messages() {
    for (output, expected) in [
        ("HTTP Error 401: Unauthorized", "登录"),
        ("ProxyError: connection refused", "代理"),
        ("cookies are required https://example.com/?token=synthetic-secret", "登录态"),
    ] {
        let failure = video::DownloadError {
            reason: crate::cmd::media_failure::DownloadFailure::classify(output),
            bilibili: true,
            authenticated: false,
        };
        assert!(failure.to_string().contains(expected));
        assert!(!failure.to_string().contains("synthetic-secret"));
        assert!(!failure.to_string().contains("Cookie"));
    }
}
