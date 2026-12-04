//! Parse only assistant text. Diagnostics and tool output never become task results.
use super::{
    types::{AgentError, AgentId},
    usage_collector::UsageCollector,
    usage_types::RequestUsage,
};
use serde_json::Value;
use std::collections::HashSet;

pub struct Protocol {
    agent: AgentId,
    text: String,
    terminal: bool,
    failed: bool,
    partial: bool,
    seen: HashSet<String>,
    usage: UsageCollector,
}

impl Protocol {
    pub fn new(agent: AgentId) -> Self {
        Self {
            agent,
            text: String::new(),
            terminal: false,
            failed: false,
            partial: false,
            seen: HashSet::new(),
            usage: UsageCollector::default(),
        }
    }

    pub fn line(&mut self, line: &str) -> Result<Option<String>, AgentError> {
        if line.trim().is_empty() {
            return Ok(None);
        }
        let value: Value = serde_json::from_str(line).map_err(|_| AgentError::protocol())?;
        let kind = value["type"].as_str().ok_or_else(AgentError::protocol)?;
        let piece = match self.agent {
            AgentId::Claude => self.claude(kind, &value),
            AgentId::Codex => self.codex(kind, &value),
            AgentId::Dsh => self.dsh(kind, &value)?,
            AgentId::Gemini => self.gemini(kind, &value),
            AgentId::Opencode => self.opencode(kind, &value),
        };
        if self.failed {
            return Err(classify_failure(&value.to_string()));
        }
        self.usage.observe(self.agent, kind, &value);
        if let Some(piece) = piece.filter(|text| !text.is_empty()) {
            if self.text.len().saturating_add(piece.len()) > 2_097_152 {
                return Err(AgentError::new("output_limit", "Agent 输出超过大小限制。"));
            }
            self.text.push_str(&piece);
            Ok(Some(piece))
        } else {
            Ok(None)
        }
    }

    fn claude(&mut self, kind: &str, value: &Value) -> Option<String> {
        if kind == "stream_event"
            && value["event"]["type"] == "content_block_delta"
            && value["event"]["delta"]["type"] == "text_delta"
        {
            self.partial = true;
            return value["event"]["delta"]["text"].as_str().map(str::to_owned);
        }
        if kind == "result" {
            self.terminal = true;
            self.failed =
                value["is_error"].as_bool().unwrap_or(false) || value["subtype"].as_str().is_some_and(|s| s != "success");
            if self.text.is_empty() {
                return value["result"].as_str().map(str::to_owned);
            }
        }
        if kind == "assistant" && !self.partial {
            let key = value["message"]["id"].as_str().unwrap_or("");
            if !key.is_empty() && !self.seen.insert(key.into()) {
                return None;
            }
            return value["message"]["content"].as_array().map(|blocks| {
                blocks
                    .iter()
                    .filter(|v| v["type"] == "text")
                    .filter_map(|v| v["text"].as_str())
                    .collect()
            });
        }
        None
    }

    fn codex(&mut self, kind: &str, value: &Value) -> Option<String> {
        if matches!(kind, "turn.failed" | "error") {
            self.failed = true;
        }
        if kind == "turn.completed" {
            self.terminal = true;
        }
        if kind == "item.completed" && value["item"]["type"] == "agent_message" {
            let id = value["item"]["id"].as_str().unwrap_or("");
            if !id.is_empty() && !self.seen.insert(id.into()) {
                return None;
            }
            return value["item"]["text"].as_str().map(str::to_owned);
        }
        None
    }

    fn gemini(&mut self, kind: &str, value: &Value) -> Option<String> {
        if kind == "result" {
            self.terminal = true;
            self.failed = value["status"] != "success" || !value["error"].is_null();
        }
        if kind == "error" && value["severity"] != "warning" {
            self.failed = true;
        }
        if kind == "message" && value["role"] == "assistant" {
            return value["content"].as_str().map(str::to_owned);
        }
        None
    }

    fn dsh(&mut self, kind: &str, value: &Value) -> Result<Option<String>, AgentError> {
        match kind {
            "tool_call" | "tool_result" => {
                self.failed = true;
                Err(AgentError::new("permission_denied", "DSH 返回了工具事件，已停止文字任务。"))
            }
            "error" => {
                self.failed = true;
                let message = value["message"].as_str().unwrap_or_default();
                let lower = message.to_ascii_lowercase();
                if lower.contains("missing_credential") || lower.contains("no api key for provider route") {
                    Err(AgentError::new("dsh_auth_required", "请在 AI 助手设置中配置 DSH API Key。"))
                } else {
                    Err(classify_failure(message))
                }
            }
            // Exit status is checked by the runner. Never publish an answer from a failed turn.
            "status" if value["phase"] == "turn_end" => {
                self.partial = value["reason"]["kind"] == "completed";
                Ok(None)
            }
            // Committed text events can be truncated or duplicated in the final answer.
            "final" if !self.terminal => {
                let text = value["text"].as_str().ok_or_else(AgentError::protocol)?;
                self.terminal = self.partial;
                Ok(self.terminal.then(|| text.to_owned()))
            }
            "final" => Err(AgentError::protocol()),
            _ => Ok(None),
        }
    }

    fn opencode(&mut self, kind: &str, value: &Value) -> Option<String> {
        if kind == "error" {
            self.failed = true;
        }
        if matches!(kind, "step_finish" | "step-finish") {
            self.terminal = matches!(value["part"]["reason"].as_str(), Some("stop" | "end-turn"));
        }
        if kind == "text" {
            let id = value["part"]["id"].as_str().unwrap_or("");
            if !id.is_empty() && !self.seen.insert(id.into()) {
                return None;
            }
            return value["part"]["text"].as_str().map(str::to_owned);
        }
        None
    }

    pub fn finish(self) -> Result<String, AgentError> {
        if self.failed {
            return Err(classify_failure(""));
        }
        if !self.terminal {
            return Err(AgentError::protocol());
        }
        if self.text.trim().is_empty() {
            return Err(AgentError::new("empty_result", "Agent 未返回文本，请检查登录和模型配置。"));
        }
        Ok(self.text.trim().into())
    }

    pub(super) fn finish_with_usage(
        mut self,
        model: &str,
        default_model: Option<&str>,
    ) -> Result<(String, RequestUsage), AgentError> {
        let usage = std::mem::take(&mut self.usage).finish(model, default_model);
        self.finish().map(|text| (text, usage))
    }
}

/// Classification only: the raw error is never returned to the webview or logs.
pub fn classify_failure(raw: &str) -> AgentError {
    let lower = raw.to_ascii_lowercase();
    if [
        "provider.free-limit",
        "rate_limit",
        "rate limit",
        "insufficient_quota",
        "quota exceeded",
    ]
    .iter()
    .any(|s| lower.contains(s))
    {
        return AgentError::new("execution_failed", "CLI 服务额度不足或请求受限，请检查账号额度或稍后重试。");
    }
    if [
        "not logged in",
        "login required",
        "authentication failed",
        "unauthorized",
        "authentication_error",
        "invalid api key",
        "please sign in",
    ]
    .iter()
    .any(|s| lower.contains(s))
    {
        AgentError::new("auth_required", "CLI 需要登录或认证已失效，请在对应 CLI 中完成配置。")
    } else if ["permission denied", "permission_denied", "permission rejected"]
        .iter()
        .any(|s| lower.contains(s))
    {
        AgentError::new("permission_denied", "CLI 拒绝了受限任务，请检查其权限配置。")
    } else {
        AgentError::new(
            "execution_failed",
            "CLI 调用失败，请检查该 CLI 的登录、模型、额度和网络配置。",
        )
    }
}
