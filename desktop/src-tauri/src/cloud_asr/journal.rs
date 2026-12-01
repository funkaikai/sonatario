//! Minimal remote task and app-created object journal, never signed URLs or transcript text.
use super::{
    credentials::{io_error, private_directory, read_private, write_private},
    types::*,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub request_id: String,
    pub config: ProviderConfig,
    pub remote: Option<RemoteTask>,
    pub storage: Option<StorageConfig>,
    pub object_key: Option<String>,
    pub created_at: i64,
    pub terminal: bool,
    #[serde(default)]
    pub result_ready: bool,
}

fn path(root: &Path, id: &str) -> CloudResult<PathBuf> {
    validate_id(id)?;
    let directory = root.join("tasks");
    private_directory(&directory)?;
    Ok(directory.join(format!("{id}.json")))
}
pub fn validate_id(id: &str) -> CloudResult<()> {
    if id.len() < 8 || id.len() > 100 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
        return Err(CloudError::new("cloud_invalid_request", "云任务标识无效。"));
    }
    Ok(())
}
pub fn save(root: &Path, record: &Record) -> CloudResult<()> {
    write_private(&path(root, &record.request_id)?, record)
}
pub fn load(root: &Path, id: &str) -> CloudResult<Record> {
    let bytes = read_private(&path(root, id)?, 256 * 1024)?
        .ok_or_else(|| CloudError::new("cloud_task_missing", "未找到可恢复的云任务。"))?;
    serde_json::from_slice(&bytes).map_err(|_| io_error())
}
pub fn remove(root: &Path, id: &str) -> CloudResult<()> {
    std::fs::remove_file(path(root, id)?)
        .or_else(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                Ok(())
            } else {
                Err(error)
            }
        })
        .map_err(|_| io_error())
}
pub fn list(root: &Path) -> CloudResult<Vec<Record>> {
    let directory = root.join("tasks");
    private_directory(&directory)?;
    let mut records = Vec::new();
    for entry in std::fs::read_dir(&directory).map_err(|_| io_error())?.take(512).flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Ok(record) = load(root, id) {
            records.push(record);
        }
    }
    Ok(records)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn journals_only_known_tasks_and_rejects_path_identifiers() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        assert!(validate_id("../../secret").is_err());
        let record = Record {
            request_id: "cloud-test-123".into(),
            config: ProviderConfig::default_for(ProviderId::Aliyun),
            remote: Some(RemoteTask {
                id: "remote-id".into(),
                extra: serde_json::Value::Null,
            }),
            storage: None,
            object_key: None,
            created_at: 123,
            terminal: false,
            result_ready: false,
        };
        save(root.as_path(), &record).unwrap();
        assert_eq!(list(root.as_path()).unwrap().len(), 1);
        assert_eq!(
            load(root.as_path(), "cloud-test-123").unwrap().remote.unwrap().id,
            "remote-id"
        );
        remove(root.as_path(), "cloud-test-123").unwrap();
        assert!(list(root.as_path()).unwrap().is_empty());
    }
}
