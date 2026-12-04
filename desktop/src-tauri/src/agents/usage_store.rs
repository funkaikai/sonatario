use super::{
    codex_auth::{private_directory, read_optional, staged_file},
    types::{validate_article_id, AgentError, AgentId},
    usage_types::{RequestUsage, UsageCounts},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager};

const MAX_LEDGER_BYTES: u64 = 64 * 1024;
static LEDGER: Mutex<()> = Mutex::new(());

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsage {
    recorded_requests: u64,
    unreported_requests: u64,
    totals: UsageCounts,
    latest: Option<LatestUsage>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LatestUsage {
    at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    counts: Option<UsageCounts>,
    outcome: Outcome,
}

#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Reported,
    Unreported,
}

type Ledger = HashMap<AgentId, AgentUsage>;

fn unavailable() -> AgentError {
    AgentError::new("agent_usage_unavailable", "无法读取或保存本机 Agent 用量。")
}

fn ledger_path(app: &AppHandle) -> Result<PathBuf, AgentError> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|_| unavailable())?
        .join("agents/usage/usage.json"))
}

fn load(path: &Path) -> Result<Ledger, AgentError> {
    match read_optional(path, MAX_LEDGER_BYTES).map_err(|_| unavailable())? {
        Some(data) => serde_json::from_str(&data).map_err(|_| unavailable()),
        None => Ok(Ledger::new()),
    }
}

fn article_path(global: &Path, article_id: &str) -> Result<PathBuf, AgentError> {
    validate_article_id(article_id)?;
    Ok(global
        .parent()
        .ok_or_else(unavailable)?
        .join("articles")
        .join(format!("{article_id}.json")))
}

fn write_scoped_at(
    path: &Path,
    agent: AgentId,
    usage: RequestUsage,
    article_id: Option<&str>,
    at: i64,
) -> Result<(), AgentError> {
    let article = article_id.map(|id| article_path(path, id)).transpose()?;
    let article_usage = RequestUsage {
        counts: usage.counts,
        model: usage.model.clone(),
    };
    write_at(path, agent, usage, at)?;
    if let Some(article) = article {
        write_at(&article, agent, article_usage, at)?;
    }
    Ok(())
}

fn write_at(path: &Path, agent: AgentId, usage: RequestUsage, at: i64) -> Result<(), AgentError> {
    let _guard = LEDGER.lock().map_err(|_| unavailable())?;
    let mut ledger = load(path)?;
    let entry = ledger.entry(agent).or_default();
    let counts = usage.counts.filter(|counts| counts.has_any());
    if let Some(reported) = counts {
        entry.totals = if entry.recorded_requests == 0 {
            reported
        } else {
            entry.totals.complete_sum(reported)
        };
        entry.recorded_requests = entry.recorded_requests.saturating_add(1);
    } else {
        entry.unreported_requests = entry.unreported_requests.saturating_add(1);
    }
    if entry.latest.as_ref().map_or(true, |latest| at >= latest.at) {
        entry.latest = Some(LatestUsage {
            at,
            model: usage
                .model
                .filter(|model| !model.is_empty() && model.len() <= 256 && !model.chars().any(char::is_control)),
            counts,
            outcome: if counts.is_some() {
                Outcome::Reported
            } else {
                Outcome::Unreported
            },
        });
    }
    let directory = path.parent().ok_or_else(unavailable)?;
    private_directory(directory).map_err(|_| unavailable())?;
    let contents = serde_json::to_vec(&ledger).map_err(|_| unavailable())?;
    staged_file(directory, &contents)
        .map_err(|_| unavailable())?
        .persist(path)
        .map_err(|_| unavailable())?;
    Ok(())
}

pub(super) async fn record(app: &AppHandle, agent: AgentId, usage: RequestUsage, article_id: Option<&str>) {
    let at = chrono::Utc::now().timestamp_millis();
    let article_id = article_id.map(str::to_owned);
    let result = match ledger_path(app) {
        Ok(path) => {
            tauri::async_runtime::spawn_blocking(move || write_scoped_at(&path, agent, usage, article_id.as_deref(), at)).await
        }
        Err(_) => return,
    };
    if matches!(result, Ok(Ok(()))) {
        let _ = app.emit("agent-usage-changed", agent);
    } else {
        tracing::warn!("Could not save local Agent token usage");
    }
}

#[tauri::command]
pub async fn read_agent_usage(app: AppHandle, article_id: Option<String>) -> Result<Ledger, AgentError> {
    let global = ledger_path(&app)?;
    let path = match article_id {
        Some(id) => article_path(&global, &id)?,
        None => global,
    };
    tauri::async_runtime::spawn_blocking(move || load(&path))
        .await
        .map_err(|_| unavailable())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn measured(tokens: u64) -> RequestUsage {
        RequestUsage {
            counts: Some(UsageCounts {
                total_tokens: Some(tokens),
                ..UsageCounts::default()
            }),
            model: None,
        }
    }

    #[test]
    fn ledger_is_agent_scoped_and_keeps_latest_unreported_separate_from_zero() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().canonicalize().unwrap().join("usage/usage.json");
        write_at(&path, AgentId::Codex, measured(11), 20).unwrap();
        write_at(&path, AgentId::Dsh, measured(0), 10).unwrap();
        write_at(&path, AgentId::Codex, RequestUsage::default(), 30).unwrap();
        write_at(&path, AgentId::Codex, measured(5), 25).unwrap();
        let ledger = load(&path).unwrap();
        let codex = &ledger[&AgentId::Codex];
        assert_eq!(codex.totals.total_tokens, Some(16));
        assert_eq!(codex.recorded_requests, 2);
        assert_eq!(codex.unreported_requests, 1);
        assert_eq!(codex.latest.as_ref().unwrap().outcome, Outcome::Unreported);
        assert_eq!(ledger[&AgentId::Dsh].totals.total_tokens, Some(0));
    }

    #[test]
    fn ledger_does_not_present_incomplete_dimensions_as_totals() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().canonicalize().unwrap().join("usage/usage.json");
        let mut first = measured(9);
        first.counts.as_mut().unwrap().cache_read_tokens = Some(7);
        write_at(&path, AgentId::Claude, first, 2).unwrap();
        write_at(&path, AgentId::Claude, measured(10), 3).unwrap();
        let ledger = load(&path).unwrap();
        assert_eq!(ledger[&AgentId::Claude].totals.total_tokens, Some(19));
        assert_eq!(ledger[&AgentId::Claude].totals.cache_read_tokens, None);
    }

    #[test]
    fn article_ledgers_are_isolated_and_never_attribute_existing_global_history() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().canonicalize().unwrap().join("usage/usage.json");
        let first = "11111111-1111-4111-8111-111111111111";
        let second = "22222222-2222-4222-8222-222222222222";
        write_at(&path, AgentId::Codex, measured(100), 1).unwrap();
        assert!(load(&article_path(&path, first).unwrap()).unwrap().is_empty());
        write_scoped_at(&path, AgentId::Codex, measured(7), Some(first), 2).unwrap();
        write_scoped_at(&path, AgentId::Dsh, measured(3), Some(first), 3).unwrap();
        write_scoped_at(&path, AgentId::Codex, measured(11), Some(second), 4).unwrap();
        write_scoped_at(&path, AgentId::Codex, RequestUsage::default(), Some(first), 5).unwrap();
        let global = load(&path).unwrap();
        let one = load(&article_path(&path, first).unwrap()).unwrap();
        let two = load(&article_path(&path, second).unwrap()).unwrap();
        assert_eq!(global[&AgentId::Codex].totals.total_tokens, Some(118));
        assert_eq!(one[&AgentId::Codex].totals.total_tokens, Some(7));
        assert_eq!(one[&AgentId::Codex].unreported_requests, 1);
        assert_eq!(one[&AgentId::Dsh].totals.total_tokens, Some(3));
        assert_eq!(two[&AgentId::Codex].totals.total_tokens, Some(11));
        assert!(!two.contains_key(&AgentId::Dsh));
        assert!(article_path(&path, "../../usage").is_err());
        assert!(article_path(&path, "job-1").is_err());
    }
}
