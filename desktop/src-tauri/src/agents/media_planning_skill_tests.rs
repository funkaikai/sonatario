use super::*;

fn workspace() -> (tempfile::TempDir, PathBuf) {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary
        .path()
        .canonicalize()
        .unwrap()
        .join("vibe/skills/vibe-media-planner");
    (temporary, root)
}

fn custom() -> String {
    "---\nname: vibe-media-planner\ndescription: 本地媒体规则\nmetadata:\n  version: 2.3.0-local\n---\n按用户明确范围选择分集。\n"
        .to_string()
}

fn import_file(temporary: &tempfile::TempDir, content: &str) -> PathBuf {
    let directory = temporary.path().canonicalize().unwrap().join("incoming");
    fs::create_dir_all(&directory).unwrap();
    let file = directory.join("SKILL.md");
    fs::write(&file, content).unwrap();
    file
}

#[test]
fn initializes_owned_default_and_returns_matching_path_free_snapshot() {
    let (_temporary, root) = workspace();
    let status = status_at(&root).unwrap();
    assert_eq!(status.identity.name, NAME);
    assert_eq!(status.identity.source, Source::Default);
    assert_eq!(status.identity.version, version(BUNDLED).unwrap());
    assert_eq!(Path::new(&status.path), root.join("SKILL.md"));
    let (snapshot, _) = selected_at(&root).unwrap();
    assert_eq!(snapshot.content, BUNDLED);
    assert_eq!(snapshot.identity.sha256, digest(&snapshot.content));
    let wire = serde_json::to_value(snapshot).unwrap();
    assert_eq!(wire["source"], "default");
    assert_eq!(wire["name"], NAME);
    assert!(wire.get("path").is_none());
    assert!(!root.join("selection.json").exists());
}

#[test]
fn imported_version_is_copied_and_survives_source_changes_and_reset() {
    let (temporary, root) = workspace();
    let content = custom();
    let original = import_file(&temporary, &content);
    let status = import_at(&root, &original).unwrap();
    assert_eq!(status.identity.source, Source::Custom);
    assert_eq!(status.identity.version, "2.3.0-local");
    assert_eq!(status.identity.sha256, digest(&content));
    assert_ne!(Path::new(&status.path), original);
    assert!(Path::new(&status.path).starts_with(&root));
    fs::write(&original, "not a Skill").unwrap();
    let (snapshot, _) = selected_at(&root).unwrap();
    assert_eq!(snapshot.content, content);
    fs::remove_file(&original).unwrap();
    assert_eq!(status_at(&root).unwrap().identity.source, Source::Custom);
    let reset = reset_at(&root).unwrap();
    assert_eq!(reset.identity.source, Source::Default);
    assert_eq!(reset.identity.sha256, digest(BUNDLED));
    assert_eq!(fs::read_to_string(status.path).unwrap(), content);
}

#[test]
fn invalid_import_cannot_replace_a_previously_selected_version() {
    let (temporary, root) = workspace();
    let original = import_file(&temporary, &custom());
    let selected = import_at(&root, &original).unwrap();
    let before = fs::read(root.join("selection.json")).unwrap();
    for content in [
        custom().replace("name: vibe-media-planner", "name: another-skill"),
        custom().replace("  version: 2.3.0-local\n", ""),
        custom().replace("  version: 2.3.0-local", "  version: ../../escape"),
        custom().replace("description: 本地媒体规则", "description:"),
        format!("{}{}", custom(), "x".repeat(MAX_BYTES as usize)),
        "\0".to_string(),
    ] {
        fs::write(&original, content).unwrap();
        assert!(import_at(&root, &original).is_err());
        assert_eq!(fs::read(root.join("selection.json")).unwrap(), before);
        assert_eq!(status_at(&root).unwrap().identity.sha256, selected.identity.sha256);
    }
    fs::write(&original, [0xff, 0xfe]).unwrap();
    assert!(import_at(&root, &original).is_err());
    let wrong_name = original.with_file_name("rules.md");
    fs::write(&wrong_name, custom()).unwrap();
    assert!(import_at(&root, &wrong_name).is_err());
}

#[test]
fn malformed_selection_or_changed_copy_fails_closed_and_reset_recovers() {
    let (temporary, root) = workspace();
    let original = import_file(&temporary, &custom());
    let imported = import_at(&root, &original).unwrap();
    fs::write(&imported.path, custom().replace("选择分集", "选择全部")).unwrap();
    assert!(selected_at(&root).is_err());
    assert_eq!(reset_at(&root).unwrap().identity.source, Source::Default);
    fs::write(root.join("selection.json"), "not json").unwrap();
    assert!(selected_at(&root).is_err());
    reset_at(&root).unwrap();
    fs::write(root.join("selection.json"), r#"{"source":"custom","sha256":"../../escape"}"#).unwrap();
    assert!(selected_at(&root).is_err());
    reset_at(&root).unwrap();
    assert_eq!(selected_at(&root).unwrap().0.content, BUNDLED);
}

#[test]
fn default_updates_do_not_change_an_imported_selection() {
    let (temporary, root) = workspace();
    let original = import_file(&temporary, &custom());
    let imported = import_at(&root, &original).unwrap();
    fs::write(root.join("SKILL.md"), "old managed default").unwrap();
    let selected = status_at(&root).unwrap();
    assert_eq!(selected.identity.source, Source::Custom);
    assert_eq!(selected.identity.sha256, imported.identity.sha256);
    assert_eq!(fs::read_to_string(root.join("SKILL.md")).unwrap(), BUNDLED);
}

#[test]
fn parser_accepts_plain_or_quoted_scalars_and_rejects_ambiguous_headers() {
    assert_eq!(version(&custom()).unwrap(), "2.3.0-local");
    let quoted = custom()
        .replace("name: vibe-media-planner", "name: 'vibe-media-planner'")
        .replace("version: 2.3.0-local", "version: \"2.3.0-local\"");
    assert_eq!(version(&quoted).unwrap(), "2.3.0-local");
    for content in [
        custom().replace("  version: 2.3.0-local", "  version: 2.3.0-local\n  version: 4"),
        custom().replace("name: vibe-media-planner", "name: vibe-media-planner\nname: other"),
        custom().replace("\n---\n按用户明确范围选择分集。", "\n---\n"),
        custom().replace("version: 2.3.0-local", "version: 2 3"),
    ] {
        assert!(version(&content).is_err());
    }
}

#[cfg(unix)]
#[test]
fn symbolic_links_cannot_redirect_owned_files_or_imports() {
    use std::os::unix::fs::symlink;
    let (temporary, root) = workspace();
    let original = import_file(&temporary, &custom());
    private_directory(&root).unwrap();
    symlink(&original, root.join("SKILL.md")).unwrap();
    assert!(status_at(&root).is_err());
    fs::remove_file(root.join("SKILL.md")).unwrap();
    status_at(&root).unwrap();
    let link_dir = temporary.path().canonicalize().unwrap().join("linked");
    fs::create_dir(&link_dir).unwrap();
    symlink(&original, link_dir.join("SKILL.md")).unwrap();
    assert!(import_at(&root, &link_dir.join("SKILL.md")).is_err());
    symlink(&original, root.join("selection.json")).unwrap();
    assert!(reset_at(&root).is_err());
    assert_eq!(fs::read_to_string(&original).unwrap(), custom());
}
