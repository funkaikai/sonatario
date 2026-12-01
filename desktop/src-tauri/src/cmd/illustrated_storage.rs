//! Restrict image access to managed cache and validated project attachment generations.
use super::{IllustratedNote, Manifest, MAX_DURATION, MAX_FRAMES, MAX_IMAGE};
use eyre::{bail, ContextCompat, Result};
use std::sync::atomic::{AtomicBool, Ordering};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_store::StoreExt;

const MANIFEST: &str = "manifest.json";
const ATTACHMENTS: &str = "illustrated-notes";

pub(super) fn cache_root(app: &AppHandle) -> Result<PathBuf> {
    let path = app.path().app_cache_dir()?.join(ATTACHMENTS);
    fs::create_dir_all(&path)?;
    if fs::symlink_metadata(&path)?.file_type().is_symlink() {
        bail!("图文缓存无效");
    }
    let root = fs::canonicalize(path)?;
    cleanup_cache(&root);
    Ok(root)
}

fn cleanup_cache(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !uuid_name(name) {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if metadata.is_dir()
            && !metadata.file_type().is_symlink()
            && metadata
                .modified()
                .ok()
                .and_then(|time| time.elapsed().ok())
                .is_some_and(|age| age > std::time::Duration::from_secs(7 * 24 * 60 * 60))
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn cleanup_generations(target: &Path, current: &str, previous: Option<&str>) {
    let Ok(entries) = fs::read_dir(target) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !uuid_name(name) || name == current || Some(name) == previous {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if metadata.is_dir() && !metadata.file_type().is_symlink() {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn projects_root(app: &AppHandle) -> Result<PathBuf> {
    let store = app.store(crate::config::STORE_FILENAME)?;
    let configured = store.get("transcription.projectsPath");
    let path = match configured
        .as_ref()
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
    {
        Some(path) => PathBuf::from(path),
        None => crate::config::default_projects_path(&app.path().document_dir()?),
    };
    Ok(fs::canonicalize(path)?)
}

fn uuid_name(value: &str) -> bool {
    uuid::Uuid::parse_str(value).is_ok_and(|id| id.to_string() == value)
}

fn confined(path: &Path, root: &Path) -> Result<PathBuf> {
    if !path.is_absolute() || path.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        bail!("图文附件路径无效");
    }
    // The configured root can have an OS alias, e.g. /tmp -> /private/tmp on macOS.
    // Resolve only the root prefix; every component inside it must still be a real entry.
    let prefix = if path.starts_with(root) {
        root.to_path_buf()
    } else {
        path.ancestors()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .find(|ancestor| fs::canonicalize(ancestor).is_ok_and(|resolved| resolved == root))
            .context("图文附件路径无效")?
            .to_path_buf()
    };
    let relative = path.strip_prefix(prefix)?;
    let mut current = root.to_path_buf();
    for part in relative.components() {
        let std::path::Component::Normal(name) = part else {
            bail!("图文附件路径无效");
        };
        current.push(name);
        if fs::symlink_metadata(&current)?.file_type().is_symlink() {
            bail!("图文附件路径无效");
        }
    }
    let resolved = fs::canonicalize(path)?;
    if !resolved.starts_with(root) {
        bail!("图文附件路径无效");
    }
    Ok(resolved)
}

fn read_bounded(path: &Path, max: u64) -> Result<Vec<u8>> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > max {
        bail!("图文文件无效");
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        bail!("图文文件过大");
    }
    Ok(bytes)
}

pub(super) fn image_name(name: &str) -> bool {
    let Some(number) = name.strip_prefix("frame-").and_then(|value| value.strip_suffix(".jpg")) else {
        return false;
    };
    number.len() == 4
        && number.bytes().all(|byte| byte.is_ascii_digit())
        && number.parse::<usize>().is_ok_and(|value| (1..=MAX_FRAMES).contains(&value))
}

pub(super) fn jpeg(path: &Path) -> Result<Vec<u8>> {
    let bytes = read_bounded(path, MAX_IMAGE)?;
    if bytes.len() < 4 || !bytes.starts_with(&[0xff, 0xd8, 0xff]) || !bytes.ends_with(&[0xff, 0xd9]) {
        bail!("截图文件无效");
    }
    let mut position = 2;
    let mut dimensions = None;
    while position + 4 <= bytes.len() {
        if bytes[position] != 0xff {
            bail!("截图文件无效");
        }
        let marker = bytes[position + 1];
        if marker == 0xda {
            break;
        }
        let length = u16::from_be_bytes([bytes[position + 2], bytes[position + 3]]) as usize;
        if length < 2 || position + length + 2 > bytes.len() {
            bail!("截图文件无效");
        }
        if matches!(marker, 0xc0 | 0xc1 | 0xc2) {
            if length < 8 {
                bail!("截图文件无效");
            }
            let height = u16::from_be_bytes([bytes[position + 5], bytes[position + 6]]);
            let width = u16::from_be_bytes([bytes[position + 7], bytes[position + 8]]);
            dimensions = Some((width, height));
        }
        position += length + 2;
    }
    if !dimensions.is_some_and(|(width, height)| width > 0 && width <= 1280 && height > 0 && height <= 720) {
        bail!("截图尺寸无效");
    }
    Ok(bytes)
}

pub(super) fn validate(manifest: &Manifest) -> Result<()> {
    if manifest.version != 1
        || !(1..=MAX_DURATION).contains(&manifest.duration)
        || manifest.frames.is_empty()
        || manifest.frames.len() > MAX_FRAMES
    {
        bail!("图文时间轴无效");
    }
    let mut previous = -1;
    let mut names = std::collections::HashSet::new();
    for frame in &manifest.frames {
        if !image_name(&frame.image)
            || !names.insert(&frame.image)
            || frame.time < 0
            || frame.time >= manifest.duration
            || frame.time <= previous
        {
            bail!("图文时间轴无效");
        }
        previous = frame.time;
    }
    Ok(())
}

pub(super) fn write_manifest(directory: &Path, manifest: &Manifest) -> Result<()> {
    validate(manifest)?;
    for frame in &manifest.frames {
        jpeg(&directory.join(&frame.image))?;
    }
    fs::write(directory.join(MANIFEST), serde_json::to_vec(manifest)?)?;
    Ok(())
}

pub(super) fn read_manifest(directory: &Path) -> Result<Manifest> {
    let manifest: Manifest = serde_json::from_slice(&read_bounded(&directory.join(MANIFEST), 128 * 1024)?)?;
    validate(&manifest)?;
    Ok(manifest)
}

fn attachment_root(record: &Path, projects: &Path) -> Result<PathBuf> {
    let record = confined(record, projects)?;
    let name = record.file_name().and_then(|name| name.to_str()).context("项目文件无效")?;
    if !name.ends_with(".vibe.json") {
        bail!("项目文件无效");
    }
    let value: serde_json::Value = serde_json::from_slice(&read_bounded(&record, 32 * 1024 * 1024)?)?;
    if !value["version"].is_number() || !value["name"].is_string() || !value["segments"].is_array() {
        bail!("项目文件无效");
    }
    let folder = if name == "transcript.vibe.json" {
        ATTACHMENTS.to_owned()
    } else {
        format!("{name}.{ATTACHMENTS}")
    };
    let target = record.parent().context("项目文件无效")?.join(folder);
    if target.exists() {
        confined(&target, projects)?;
    }
    Ok(target)
}

fn allowed_directory(directory: &Path, cache: &Path, projects: Option<&Path>) -> Result<PathBuf> {
    if directory.parent() == Some(cache) && directory.file_name().and_then(|name| name.to_str()).is_some_and(uuid_name) {
        return confined(directory, cache);
    }
    let projects = projects.context("图文附件不可读")?;
    let directory = confined(directory, projects)?;
    let generation = directory.file_name().and_then(|name| name.to_str()).context("图文目录无效")?;
    if !uuid_name(generation) {
        bail!("图文目录无效");
    }
    let attachments = directory.parent().context("图文目录无效")?;
    let name = attachments
        .file_name()
        .and_then(|name| name.to_str())
        .context("图文目录无效")?;
    let record = if name == ATTACHMENTS {
        attachments.parent().context("图文目录无效")?.join("transcript.vibe.json")
    } else if let Some(record_name) = name.strip_suffix(&format!(".{ATTACHMENTS}")) {
        attachments.parent().context("图文目录无效")?.join(record_name)
    } else {
        bail!("图文目录无效");
    };
    if attachment_root(&record, projects)? != attachments {
        bail!("图文目录无效");
    }
    Ok(directory)
}

pub(super) fn read_image(app: &AppHandle, directory: &Path, image: &str) -> Result<Vec<u8>> {
    let cache = cache_root(app)?;
    let projects = projects_root(app).ok();
    let directory = allowed_directory(directory, &cache, projects.as_deref())?;
    let manifest = read_manifest(&directory)?;
    if !image_name(image) || !manifest.frames.iter().any(|frame| frame.image == image) {
        bail!("截图路径无效");
    }
    jpeg(&directory.join(image))
}

pub(super) fn save(app: &AppHandle, directory: &Path, record: &Path, flag: Option<&AtomicBool>) -> Result<IllustratedNote> {
    let cache = cache_root(app)?;
    let projects = projects_root(app)?;
    let source = allowed_directory(directory, &cache, Some(&projects))?;
    let target = attachment_root(record, &projects)?;
    save_to(&source, &target, &projects, flag)
}

pub(super) fn save_to(source: &Path, target: &Path, projects: &Path, flag: Option<&AtomicBool>) -> Result<IllustratedNote> {
    let check = || -> Result<()> {
        if flag.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            bail!("图文笔记已取消");
        }
        Ok(())
    };
    check()?;
    let manifest = read_manifest(source)?;
    if source.parent() == Some(target) {
        return Ok(manifest.note(source));
    }
    fs::create_dir_all(target)?;
    confined(target, projects)?;
    let staging = tempfile::Builder::new().prefix("work-").tempdir_in(target)?;
    for frame in &manifest.frames {
        check()?;
        fs::write(staging.path().join(&frame.image), jpeg(&source.join(&frame.image))?)?;
    }
    write_manifest(staging.path(), &manifest)?;
    let previous = read_bounded(&target.join("current.json"), 128)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<String>(&bytes).ok())
        .filter(|name| uuid_name(name));
    let name = uuid::Uuid::new_v4().to_string();
    let generation = target.join(&name);
    fs::rename(staging.path(), &generation)?;
    // Publish last: a failed copy or interrupted regeneration never replaces the old pointer.
    let pointer = (|| -> Result<()> {
        use std::io::Write;
        let mut temporary = tempfile::NamedTempFile::new_in(target)?;
        temporary.write_all(serde_json::to_string(&name)?.as_bytes())?;
        temporary.as_file().sync_all()?;
        check()?;
        temporary
            .persist(target.join("current.json"))
            .map_err(|_| eyre::eyre!("图文笔记保存失败"))?;
        Ok(())
    })();
    if let Err(error) = pointer {
        let _ = fs::remove_dir_all(&generation);
        return Err(error);
    }
    cleanup_generations(target, &name, previous.as_deref());
    Ok(manifest.note(&generation))
}

pub(super) fn load(app: &AppHandle, record: &Path) -> Result<Option<IllustratedNote>> {
    let projects = projects_root(app)?;
    let target = attachment_root(record, &projects)?;
    if !target.exists() {
        return Ok(None);
    }
    load_from(&target, &projects)
}

pub(super) fn load_from(target: &Path, projects: &Path) -> Result<Option<IllustratedNote>> {
    confined(target, projects)?;
    let pointer = target.join("current.json");
    if !pointer.exists() {
        return Ok(None);
    }
    let name: String = serde_json::from_slice(&read_bounded(&pointer, 128)?)?;
    if !uuid_name(&name) {
        bail!("图文目录无效");
    }
    let directory = confined(&target.join(name), projects)?;
    Ok(Some(read_manifest(&directory)?.note(&directory)))
}
