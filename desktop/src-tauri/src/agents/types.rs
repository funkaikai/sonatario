use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentId {
    Claude,
    Codex,
    Dsh,
    Gemini,
    Opencode,
}

impl AgentId {
    pub const ALL: [Self; 5] = [Self::Dsh, Self::Claude, Self::Codex, Self::Gemini, Self::Opencode];

    pub fn binary(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Dsh => "dsh",
            Self::Gemini => "gemini",
            Self::Opencode => "opencode",
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentConfig {
    #[serde(default)]
    pub executable: String,
    #[serde(default)]
    // Detection accepts the saved shape but does not contact the selected model.
    #[allow(dead_code)]
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub id: AgentId,
    pub available: bool,
    pub compatible: bool,
    pub executable: Option<String>,
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentRequest {
    pub request_id: String,
    #[serde(default)]
    pub article_id: Option<String>,
    pub agent: AgentId,
    #[serde(default)]
    pub executable: String,
    #[serde(default)]
    pub model: String,
    pub prompt: String,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
}

fn default_timeout() -> u64 {
    180_000
}

impl AgentRequest {
    pub fn validate(&self) -> Result<(), AgentError> {
        validate_id(&self.request_id)?;
        if let Some(article_id) = &self.article_id {
            validate_article_id(article_id)?;
        }
        if self.prompt.trim().is_empty() || self.prompt.len() > 1_048_576 {
            return Err(AgentError::new("invalid_request", "Agent 输入为空或超过 1 MiB。"));
        }
        if self.model.len() > 256 || self.model.chars().any(char::is_control) || self.model.trim_start().starts_with('-') {
            return Err(AgentError::new("invalid_request", "Agent 模型名称无效。"));
        }
        if !(1_000..=600_000).contains(&self.timeout_ms) {
            return Err(AgentError::new("invalid_request", "Agent 超时必须在 1 至 600 秒之间。"));
        }
        Ok(())
    }
}

pub(super) fn validate_article_id(id: &str) -> Result<(), AgentError> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        })
    {
        return Err(AgentError::new("invalid_request", "文章标识无效。"));
    }
    Ok(())
}

pub fn validate_id(id: &str) -> Result<(), AgentError> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(AgentError::new("invalid_request", "Agent 请求标识无效。"));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum AgentEvent {
    Text { text: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentError {
    pub code: String,
    pub message: String,
}

impl AgentError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn cancelled() -> Self {
        Self::new("cancelled", "已取消 Agent 任务。")
    }

    pub fn protocol() -> Self {
        Self::new("protocol_error", "CLI 返回的数据格式不受支持，请检查 CLI 版本。")
    }
}

impl std::fmt::Display for AgentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for AgentError {}
