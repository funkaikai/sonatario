//! Local CLI adapters and settings for the app-owned Codex installation. No model HTTP client.
mod adapters;
pub mod codex_auth;
pub mod media_planning_skill;
mod detect;
mod protocol;
mod runner;
mod types;

pub use runner::AgentState;
use runner::Cancellation;
use std::{collections::HashMap, time::Duration};
use tauri::{ipc::Channel, State};
use types::{AgentConfig, AgentError, AgentEvent, AgentId, AgentRequest, AgentStatus};

#[tauri::command]
pub async fn detect_agents(configs: HashMap<AgentId, AgentConfig>) -> Vec<AgentStatus> {
    detect::detect(configs).await
}

#[tauri::command]
pub async fn execute_agent(
    request: AgentRequest,
    on_event: Channel<AgentEvent>,
    state: State<'_, AgentState>,
) -> Result<String, AgentError> {
    request.validate()?;
    let cancel = state.begin(&request.request_id)?;
    let result = tokio::time::timeout(
        Duration::from_millis(request.timeout_ms),
        execute(&request, &cancel, &state, |text| {
            on_event.send(AgentEvent::Text { text }).map_err(|_| AgentError::cancelled())
        }),
    )
    .await
    .unwrap_or_else(|_| Err(AgentError::new("timeout", "CLI 响应超时，请稍后重试。")));
    state.finish(&request.request_id);
    result
}

async fn execute(
    request: &AgentRequest,
    cancel: &Cancellation,
    state: &AgentState,
    mut on_text: impl FnMut(String) -> Result<(), AgentError>,
) -> Result<String, AgentError> {
    let _permit = state.acquire(cancel).await?;
    let (executable, _) = detect::inspect(request.agent, &request.executable, cancel).await?;
    let directory = tempfile::Builder::new()
        .prefix("vibe-agent-")
        .tempdir()
        .map_err(|_| AgentError::new("io_error", "无法创建 Agent 工作目录。"))?;
    let command = adapters::prepare(request, &executable, directory.path(), cancel).await?;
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
    .await?;
    if !status.success() {
        return Err(protocol::classify_failure(&stderr));
    }
    protocol.finish()
}

#[tauri::command]
pub fn cancel_agent(request_id: String, state: State<'_, AgentState>) -> Result<(), AgentError> {
    types::validate_id(&request_id)?;
    state.cancel(&request_id)
}

#[cfg(test)]
mod tests;
