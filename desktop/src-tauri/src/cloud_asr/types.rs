use crate::transcript::Segment;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ProviderId {
    Aliyun,
    Volcengine,
    Tencent,
    Iflytek,
}

impl ProviderId {
    pub const ALL: [Self; 4] = [Self::Aliyun, Self::Volcengine, Self::Tencent, Self::Iflytek];
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Aliyun => "aliyun",
            Self::Volcengine => "volcengine",
            Self::Tencent => "tencent",
            Self::Iflytek => "iflytek",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub provider: ProviderId,
    pub model: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub app_id: String,
    #[serde(default)]
    pub resource_id: String,
}

impl ProviderConfig {
    pub fn default_for(provider: ProviderId) -> Self {
        Self {
            provider,
            model: match provider {
                ProviderId::Aliyun => "paraformer-v2",
                ProviderId::Volcengine => "bigmodel",
                ProviderId::Tencent => "16k_zh_en_2.0",
                ProviderId::Iflytek => "autodialect",
            }
            .into(),
            region: if provider == ProviderId::Aliyun {
                "cn-beijing".into()
            } else {
                String::new()
            },
            workspace_id: String::new(),
            app_id: String::new(),
            resource_id: if provider == ProviderId::Volcengine {
                "volc.seedasr.auc".into()
            } else {
                String::new()
            },
        }
    }
}

// Full credentials must never implement Debug or be returned across IPC; views use separate masked hints.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderSecrets {
    pub api_key: String,
    pub secret_id: String,
    pub secret_key: String,
    pub api_secret: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEntry {
    pub config: ProviderConfig,
    pub secrets: ProviderSecrets,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StorageKind {
    Oss,
    Tos,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StorageConfig {
    pub kind: StorageKind,
    pub region: String,
    pub endpoint: String,
    pub bucket: String,
    pub prefix: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StorageSecrets {
    pub access_key_id: String,
    pub access_key_secret: String,
    pub security_token: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageEntry {
    pub config: StorageConfig,
    pub secrets: StorageSecrets,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CloudConfiguration {
    pub providers: Vec<ProviderEntry>,
    pub storage: Option<StorageEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    pub config: ProviderConfig,
    pub has_credentials: bool,
    pub credential_hints: ProviderCredentialHints,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCredentialHints {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_secret: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageView {
    pub config: Option<StorageConfig>,
    pub has_credentials: bool,
    pub has_security_token: bool,
    pub credential_hints: StorageCredentialHints,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCredentialHints {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access_key_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access_key_secret: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub security_token: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSettingsView {
    pub providers: Vec<ProviderView>,
    pub storage: StorageView,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUpdate {
    pub config: ProviderConfig,
    #[serde(default)]
    pub secrets: ProviderSecrets,
    #[serde(default)]
    pub clear_credentials: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUpdate {
    pub config: Option<StorageConfig>,
    #[serde(default)]
    pub secrets: StorageSecrets,
    #[serde(default)]
    pub clear_credentials: bool,
    #[serde(default)]
    pub clear_security_token: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudTranscribeOptions {
    pub request_id: String,
    pub path: String,
    pub config: ProviderConfig,
}

pub struct PreparedAudio {
    pub path: PathBuf,
    pub duration_ms: u64,
    pub size: u64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct RemoteTask {
    pub id: String,
    #[serde(default)]
    pub extra: serde_json::Value,
}

pub enum PollResult {
    Pending(&'static str),
    Complete(Vec<Segment>),
}

#[derive(Debug, Clone, Serialize)]
pub struct CloudError {
    pub code: String,
    pub message: String,
}

impl CloudError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
    pub fn protocol() -> Self {
        Self::new(
            "cloud_invalid_response",
            "转录服务返回了无法识别的结果，请检查服务配置后重试。",
        )
    }
    pub fn network() -> Self {
        Self::new(
            "cloud_network",
            "无法连接云转录服务，请检查网络或代理；任务可能已受理，请勿连续重复提交。",
        )
    }
    pub fn cancelled() -> Self {
        Self::new("cancelled", "云转录已取消；已受理的云端任务可能继续处理并计费。")
    }
    pub fn http(status: u16) -> Self {
        match status {
            401 | 403 => Self::new("cloud_auth", "云服务认证失败或未开通权限，请检查凭据及服务开通状态。"),
            429 => Self::new("cloud_rate_limited", "云服务请求过于频繁，请稍后重试。"),
            _ => Self::new("cloud_service", "云转录服务请求失败，请检查配置或稍后重试。"),
        }
    }
}
impl std::fmt::Display for CloudError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}
impl std::error::Error for CloudError {}

pub type CloudResult<T> = Result<T, CloudError>;
