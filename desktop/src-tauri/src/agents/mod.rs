//! Local CLI adapters and settings for the app-owned Codex installation. No model HTTP client.
mod adapters;
pub mod cloud_notes;
pub mod codex_auth;
mod detect;
pub mod dsh_auth;
pub mod media_planning_skill;
mod protocol;
mod runner;
pub mod speaker_evidence;
mod types;
mod usage_cc_switch;
mod usage_collector;
mod usage_native;
pub mod usage_store;
mod usage_types;

pub use runner::AgentState;
use runner::Cancellation;
use std::{collections::HashMap, time::Duration};
use tauri::{ipc::Channel, AppHandle, State};
use types::{AgentConfig, AgentError, AgentEvent, AgentId, AgentRequest, AgentStatus};
use usage_types::RequestUsage;

#[tauri::command]
pub async fn detect_agents(configs: HashMap<AgentId, AgentConfig>) -> Vec<AgentStatus> {
    detect::detect(configs).await
}

#[tauri::command]
pub async fn execute_agent(
    app: AppHandle,
    request: AgentRequest,
    on_event: Channel<AgentEvent>,
    state: State<'_, AgentState>,
) -> Result<String, AgentError> {
    request.validate()?;
    let dsh_key = if request.agent == AgentId::Dsh {
        Some(
            dsh_auth::api_key(&app)?
                .ok_or_else(|| AgentError::new("dsh_auth_required", "请在设置的 AI 助手页面保存 DeepSeek API Key。"))?,
        )
    } else {
        None
    };
    let cancel = state.begin(&request.request_id)?;
    let result = tokio::time::timeout(
        Duration::from_millis(request.timeout_ms),
        execute(&request, &cancel, &state, dsh_key.as_deref(), |text| {
            on_event.send(AgentEvent::Text { text }).map_err(|_| AgentError::cancelled())
        }),
    )
    .await
    .unwrap_or_else(|_| Err(AgentError::new("timeout", "CLI 响应超时，请稍后重试。")));
    state.finish(&request.request_id);
    let (text, usage) = result?;
    usage_store::record(&app, request.agent, usage, request.article_id.as_deref()).await;
    Ok(text)
}

async fn execute(
    request: &AgentRequest,
    cancel: &Cancellation,
    state: &AgentState,
    dsh_key: Option<&str>,
    mut on_text: impl FnMut(String) -> Result<(), AgentError>,
) -> Result<(String, RequestUsage), AgentError> {
    let _permit = state.acquire(cancel).await?;
    let (executable, _) = detect::inspect(request.agent, &request.executable, cancel).await?;
    let directory = tempfile::Builder::new()
        .prefix("vibe-agent-")
        .tempdir()
        .map_err(|_| AgentError::new("io_error", "无法创建 Agent 工作目录。"))?;
    let command = if request.agent == AgentId::Dsh {
        let key = dsh_key.ok_or_else(|| AgentError::new("dsh_auth_required", "DSH 缺少 DeepSeek API Key。"))?;
        adapters::prepare_dsh(&executable, directory.path(), &request.model, key)?
    } else {
        adapters::prepare(request, &executable, directory.path(), cancel).await?
    };
    let mut protocol = protocol::Protocol::new(request.agent);
    let (status, stderr) = runner::run(
        command,
        request.prompt.clone(),
        Duration::from_millis(request.timeout_ms),
        cancel,
        |pid| state.process(&request.request_id, pid),
        |line| {
            if let Some(text) = protocol.line(line)? {
                on_text(text)?;
            }
            Ok(())
        },
    )
    .await
    .map_err(|error| dsh_error(request.agent, error))?;
    if !status.success() {
        let failure = protocol::classify_failure(&stderr);
        return Err(dsh_error(request.agent, failure));
    }
    let default_model = (request.agent == AgentId::Dsh).then_some(adapters::DSH_DEFAULT_MODEL);
    protocol.finish_with_usage(&request.model, default_model)
}

fn dsh_error(agent: AgentId, error: AgentError) -> AgentError {
    if agent == AgentId::Dsh && error.code == "auth_required" {
        AgentError::new("dsh_auth_required", "请在设置的 AI 助手页面检查 DeepSeek API Key。")
    } else {
        error
    }
}

#[tauri::command]
pub fn cancel_agent(request_id: String, state: State<'_, AgentState>) -> Result<(), AgentError> {
    types::validate_id(&request_id)?;
    state.cancel(&request_id)
}

#[cfg(test)]
mod tests;
