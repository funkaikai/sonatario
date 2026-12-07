//! Journal-backed revocation of one article's Feishu publication.
use super::*;
use crate::agents::runner::Cancellation;

fn read(root: &Path) -> Result<Value, AgentError> {
    let state: Value = read_optional(&root.join("sync.json"), STATE_LIMIT)
        .map_err(|_| io_error())?
        .map(|s| serde_json::from_str(&s).map_err(|_| invalid()))
        .transpose()?
        .unwrap_or_else(|| json!({"version":1,"links":{}}));
    if state["version"] != 1 || !state["links"].is_object() {
        return Err(invalid());
    }
    Ok(state)
}

fn save(root: &Path, journal: &Value) -> Result<(), AgentError> {
    private_directory(root).map_err(|_| io_error())?;
    let contents = serde_json::to_vec(journal).map_err(|_| invalid())?;
    if contents.len() as u64 > STATE_LIMIT {
        return Err(invalid());
    }
    staged_file(root, &contents)
        .map_err(|_| io_error())?
        .persist(root.join("sync.json"))
        .map_err(|_| io_error())?;
    Ok(())
}

fn tombstone(link: &Value) -> Value {
    let mut result = json!({"operationId":link["operationId"], "stop":{"state":"stopped"}});
    if let Some(path) = link.get("path") {
        result["path"] = path.clone();
    }
    result
}

fn fresh_link() -> Value {
    json!({"operationId":uuid::Uuid::new_v4().to_string()})
}

fn merge_snapshot(saved: &Value, next: &mut Value) -> Result<(), AgentError> {
    if next["version"] != 1 || !next["links"].is_object() {
        return Err(invalid());
    }
    if saved["connectionId"] != next["connectionId"] && saved["links"].as_object().is_some_and(|v| !v.is_empty()) {
        return Err(invalid());
    }
    let links = next["links"].as_object_mut().ok_or_else(invalid)?;
    for (id, old) in saved["links"].as_object().ok_or_else(invalid)? {
        let candidate = links.entry(id).or_insert_with(|| old.clone());
        // Restarting publication assigns a new operation id. Late snapshots from the previous publication cannot undo it.
        if old["operationId"] != candidate["operationId"] || old["stop"]["state"] == "stopped" {
            *candidate = old.clone();
        } else if old["stop"]["state"] == "requested" {
            if candidate["stop"]["state"] == "stopped" && old["document"].is_null() && old["attempted"] != true {
                *candidate = tombstone(old);
            } else {
                // A create/recover already in flight may have just obtained the binding. Keep that one receipt.
                let receipt = candidate.get("document").cloned();
                *candidate = old.clone();
                if old["document"].is_null() && old["attempted"] == true {
                    if let Some(receipt) = receipt {
                        candidate["document"] = receipt;
                    }
                }
            }
        } else if !candidate["stop"].is_null() {
            return Err(invalid());
        }
    }
    if links
        .iter()
        .any(|(id, link)| !link["stop"].is_null() && saved["links"].get(id).is_none())
    {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn write_snapshot(root: &Path, contents: &str) -> Result<(), AgentError> {
    if contents.len() as u64 > STATE_LIMIT {
        return Err(invalid());
    }
    let _guard = JOURNAL.lock().map_err(|_| io_error())?;
    let saved = read(root)?;
    let mut next: Value = serde_json::from_str(contents).map_err(|_| invalid())?;
    merge_snapshot(&saved, &mut next)?;
    save(root, &next)
}

fn check_bound(root: &Path, project_id: &str, connection_id: &str) -> Result<(), AgentError> {
    let settings = load(root)?;
    if !safe_id(project_id)
        || !safe_id(connection_id)
        || settings.connection_id.as_deref() != Some(connection_id)
        || settings.account_id.is_none()
        || settings.space_id.is_none()
    {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn change_stop(root: &Path, project_id: &str, connection_id: &str, restart: bool) -> Result<(), AgentError> {
    let _settings = SETTINGS.lock().map_err(|_| io_error())?;
    check_bound(root, project_id, connection_id)?;
    let _guard = JOURNAL.lock().map_err(|_| io_error())?;
    let mut journal = read(root)?;
    if !journal["connectionId"].is_null() && journal["connectionId"] != connection_id {
        return Err(invalid());
    }
    journal["connectionId"] = json!(connection_id);
    let binding = &journal["links"][project_id]["document"];
    if !binding.is_null()
        && journal["links"].as_object().ok_or_else(invalid)?.iter().any(|(id, link)| {
            id != project_id
                && !link["document"].is_null()
                && (binding["nodeToken"] == link["document"]["nodeToken"] || binding["docToken"] == link["document"]["docToken"])
        })
    {
        return Err(invalid());
    }
    let link = journal["links"]
        .as_object_mut()
        .ok_or_else(invalid)?
        .entry(project_id)
        .or_insert_with(fresh_link);
    if !link.is_object() || !link["operationId"].as_str().is_some_and(safe_id) {
        return Err(invalid());
    }
    if restart {
        if link["stop"]["state"] != "stopped" {
            return Err(invalid());
        }
        let path = link.get("path").cloned();
        *link = fresh_link();
        if let Some(path) = path {
            link["path"] = path;
        }
        return save(root, &journal);
    }
    if link["stop"].is_null() {
        link["stop"] = json!({"state":"requested"});
    }
    let doc_token = link["document"]["docToken"].as_str().map(str::to_owned);
    save(root, &journal)?;
    if let Some(active) = ACTIVE.lock().map_err(|_| io_error())?.as_ref() {
        if active.connection == connection_id && Some(active.doc_token.as_str()) == doc_token.as_deref() {
            active.cancellation.cancel();
        }
    }
    Ok(())
}

fn matches_document(link: &Value, request: &Value) -> bool {
    ["spaceId", "nodeToken", "docToken"]
        .iter()
        .all(|key| request[*key].as_str().is_some_and(safe_id) && link["document"][*key] == request[*key])
}

fn delete_target<'a>(journal: &'a Value, request: &Value) -> Result<&'a str, AgentError> {
    let mut matches = journal["links"].as_object().ok_or_else(invalid)?.iter().filter(|(_, link)| {
        link["document"]["nodeToken"].as_str().is_some()
            && (link["document"]["nodeToken"] == request["nodeToken"] || link["document"]["docToken"] == request["docToken"])
    });
    let (project_id, link) = matches.next().ok_or_else(invalid)?;
    if matches.next().is_some()
        || !matches_document(link, request)
        || request["operationId"].as_str().is_none_or(|id| !safe_id(id))
        || link["operationId"] != request["operationId"]
        || link["stop"]["state"] != "requested"
        || link["stop"]["taskId"] != request["taskId"]
        || (!request["taskId"].is_null() && !request["taskId"].as_str().is_some_and(safe_id))
    {
        return Err(invalid());
    }
    Ok(project_id)
}

pub(super) fn authorize_delete(journal: &Value, request: &Value) -> Result<(), AgentError> {
    delete_target(journal, request).map(|_| ())
}

pub(super) fn record_delete(root: &Path, connection_id: &str, request: &Value, data: &Value) -> Result<(), AgentError> {
    let _guard = JOURNAL.lock().map_err(|_| io_error())?;
    let mut journal = read(root)?;
    if journal["connectionId"] != connection_id {
        return Err(invalid());
    }
    let id = delete_target(&journal, request)?.to_owned();
    let link = &mut journal["links"][&id];
    if data["deleted"] == true {
        *link = tombstone(link);
    } else if data["deleted"] == false {
        let task = data["taskId"].as_str().filter(|id| safe_id(id)).ok_or_else(invalid)?;
        if !request["taskId"].is_null() && request["taskId"] != task {
            return Err(invalid());
        }
        link["stop"]["taskId"] = json!(task);
    } else {
        return Err(invalid());
    }
    save(root, &journal)
}

pub(super) fn forget_failed_task(root: &Path, connection_id: &str, request: &Value) -> Result<(), AgentError> {
    let _guard = JOURNAL.lock().map_err(|_| io_error())?;
    let mut journal = read(root)?;
    if journal["connectionId"] != connection_id {
        return Err(invalid());
    }
    let id = delete_target(&journal, request)?.to_owned();
    journal["links"][&id]["stop"]
        .as_object_mut()
        .ok_or_else(invalid)?
        .remove("taskId");
    save(root, &journal)
}

struct ActivePublication {
    connection: String,
    doc_token: String,
    cancellation: Cancellation,
}
static ACTIVE: Mutex<Option<ActivePublication>> = Mutex::new(None);

pub(super) struct Run<'a> {
    state: &'a AgentState,
    pub cancellation: Cancellation,
}

impl<'a> Run<'a> {
    pub fn begin(state: &'a AgentState, root: &Path, saved: &Preferences, request: &Value, op: &str) -> Result<Self, AgentError> {
        let _guard = JOURNAL.lock().map_err(|_| io_error())?;
        check_task_scope(root, saved, request, op)?;
        let mut tracked = ACTIVE.lock().map_err(|_| io_error())?;
        let cancellation = state.begin(ACTIVE_TASK)?;
        if matches!(op, "seed" | "write" | "read") {
            *tracked = Some(ActivePublication {
                connection: saved.connection_id.clone().unwrap_or_default(),
                doc_token: request["docToken"].as_str().unwrap_or_default().to_owned(),
                cancellation: cancellation.clone(),
            });
        }
        Ok(Self { state, cancellation })
    }
}
impl Drop for Run<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            *active = None;
            self.state.finish(ACTIVE_TASK);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn document(node: &str) -> Value {
        json!({"spaceId":"wiki","nodeToken":node, "docToken":format!("doc_{node}")})
    }

    fn fixture() -> (TempDir, Preferences, Value) {
        let root = TempDir::new_in(std::env::temp_dir().canonicalize().unwrap()).unwrap();
        let settings = Preferences {
            cli_configured: true,
            connection_id: Some("account".into()),
            account_id: Some("user".into()),
            space_id: Some("wiki".into()),
            ..Default::default()
        };
        store(root.path(), &settings).unwrap();
        let journal = json!({"version":1, "connectionId":"account", "links":{
            "article":{"operationId":"operation","document":document("node"),"path":"article","attempted":true},
            "other":{"operationId":"op_other","document":document("other"),"attempted":true}
        }});
        save(root.path(), &journal).unwrap();
        (root, settings, journal)
    }

    fn deletion() -> Value {
        let mut req = document("node");
        req["op"] = json!("deleteDoc");
        req["operationId"] = json!("operation");
        req
    }

    #[test]
    fn stale_work_cannot_restore_a_deleted_binding_or_erase_delete_receipts() {
        let (dir, _, original) = fixture();
        let root = dir.path();
        change_stop(root, "article", "wrong", false).unwrap_err();
        change_stop(root, "article", "account", false).unwrap();
        change_stop(root, "article", "account", true).unwrap_err();

        let mut wrong_task = deletion();
        wrong_task["taskId"] = json!("another_job");
        assert!(authorize_delete(&read(root).unwrap(), &wrong_task).is_err());
        let mut wrong_target = deletion();
        wrong_target["docToken"] = json!("doc_other");
        assert!(authorize_delete(&read(root).unwrap(), &wrong_target).is_err());

        let mut pretend_deleted = original.clone();
        pretend_deleted["links"]["article"]["stop"] = json!({"state":"stopped"});
        write_snapshot(root, &pretend_deleted.to_string()).unwrap();
        assert_eq!(read(root).unwrap()["links"]["article"]["stop"]["state"], "requested");

        let mut req = deletion();
        record_delete(root, "account", &req, &json!({"deleted":false,"taskId":"task"})).unwrap();
        write_snapshot(root, &original.to_string()).unwrap();
        let awaiting = read(root).unwrap();
        assert_eq!(awaiting["links"]["article"]["stop"]["taskId"], "task");
        assert!(authorize_delete(&awaiting, &req).is_err());
        req["taskId"] = json!("task");
        record_delete(root, "account", &req, &json!({"deleted":true})).unwrap();
        write_snapshot(root, &original.to_string()).unwrap();
        let completed = read(root).unwrap();
        assert_eq!(
            completed["links"]["article"],
            json!({"operationId":"operation","path":"article","stop":{"state":"stopped"}})
        );
        assert_eq!(completed["links"]["other"], original["links"]["other"]);
        change_stop(root, "article", "account", true).unwrap();
        write_snapshot(root, &completed.to_string()).unwrap();
        let restart = read(root).unwrap();
        assert!(restart["links"]["article"]["stop"].is_null());
        assert_ne!(restart["links"]["article"]["operationId"], "operation");
        assert_eq!(restart["links"]["article"]["path"], "article");
    }

    #[test]
    fn successful_local_cancellation_does_not_require_a_remote_target() {
        let (dir, _, old) = fixture();
        let root = dir.path();
        change_stop(root, "queued_new", "account", false).unwrap();
        let mut stopped = read(root).unwrap();
        stopped["links"]["queued_new"]["stop"]["state"] = json!("stopped");
        write_snapshot(root, &stopped.to_string()).unwrap();
        write_snapshot(root, &old.to_string()).unwrap();
        assert_eq!(read(root).unwrap()["links"]["queued_new"]["stop"]["state"], "stopped");
    }

    #[test]
    fn paused_connection_can_check_only_its_requested_recovery_and_delete() {
        let (dir, mut saved, mut journal) = fixture();
        let root = dir.path();
        saved.paused = true;
        journal["links"]["recover"] = json!({"operationId":"creation","attempted":true});
        save(root, &journal).unwrap();
        let request = json!({"operationId":"creation","spaceId":"wiki"});
        assert!(check_task_scope(root, &saved, &request, "recoverDoc").is_err());
        change_stop(root, "recover", "account", false).unwrap();
        check_task_scope(root, &saved, &request, "recoverDoc").unwrap();
        change_stop(root, "article", "account", false).unwrap();
        let mut req = deletion();
        check_task_scope(root, &saved, &req, "deleteDoc").unwrap();
        record_delete(root, "account", &req, &json!({"deleted":false,"taskId":"first"})).unwrap();
        req["taskId"] = json!("other");
        assert!(forget_failed_task(root, "account", &req).is_err());
        req["taskId"] = json!("first");
        forget_failed_task(root, "account", &req).unwrap();
        assert!(authorize_delete(&read(root).unwrap(), &req).is_err());
        authorize_delete(&read(root).unwrap(), &deletion()).unwrap();
    }

    #[test]
    fn duplicate_bindings_must_not_cancel_or_delete_any_article() {
        let (dir, _, mut journal) = fixture();
        let root = dir.path();
        journal["links"]["other"]["document"] = document("node");
        save(root, &journal).unwrap();
        change_stop(root, "article", "account", false).unwrap_err();
        journal["links"]["article"]["stop"] = json!({"state":"requested"});
        assert!(authorize_delete(&journal, &deletion()).is_err());
    }

    #[test]
    fn stopping_a_queued_note_does_not_interrupt_another_running_note() {
        let (dir, saved, _) = fixture();
        let root = dir.path();
        let state = AgentState::default();
        let run = Run::begin(&state, root, &saved, &document("node"), "read").unwrap();
        change_stop(root, "other", "account", false).unwrap();
        assert!(run.cancellation.check().is_ok());
        change_stop(root, "article", "account", false).unwrap();
        assert!(run.cancellation.check().is_err());
        drop(run);
        assert!(Run::begin(&state, root, &saved, &document("node"), "read").is_err());
        let _deletion = Run::begin(&state, root, &saved, &deletion(), "deleteDoc").unwrap();
    }
}
