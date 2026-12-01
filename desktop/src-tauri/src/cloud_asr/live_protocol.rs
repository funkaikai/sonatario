//! The streaming protocol keeps revisable hypotheses separate from committed text.
use super::types::{CloudError, CloudResult, ProviderConfig};
use crate::transcript::Segment;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub const MODEL: &str = "qwen-audio-3.1-asr-flash-streaming";
pub const MAX_MESSAGE_BYTES: usize = 256 * 1024;
const LANGUAGES: [(&str, &str); 30] = [
    ("zh", "chinese"),
    ("en", "english"),
    ("ja", "japanese"),
    ("ko", "korean"),
    ("vi", "vietnamese"),
    ("th", "thai"),
    ("id", "indonesian"),
    ("ms", "malay"),
    ("tl", "filipino"),
    ("hi", "hindi"),
    ("ar", "arabic"),
    ("fr", "french"),
    ("de", "german"),
    ("es", "spanish"),
    ("pt", "portuguese"),
    ("ru", "russian"),
    ("it", "italian"),
    ("nl", "dutch"),
    ("sv", "swedish"),
    ("da", "danish"),
    ("fi", "finnish"),
    ("no", "norwegian"),
    ("el", "greek"),
    ("pl", "polish"),
    ("cs", "czech"),
    ("hu", "hungarian"),
    ("ro", "romanian"),
    ("bg", "bulgarian"),
    ("hr", "croatian"),
    ("sk", "slovak"),
];
const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
const MAX_SENTENCES: usize = 16_000;
const MAX_TIME_MS: u64 = 4 * 3600 * 1000;

pub fn endpoint(config: &ProviderConfig) -> CloudResult<String> {
    if !matches!(config.region.as_str(), "" | "cn-beijing") {
        return Err(CloudError::new(
            "cloud_region",
            "实时转录目前支持北京地域，请使用北京地域的百炼 API Key。",
        ));
    }
    let workspace = &config.workspace_id;
    if workspace.is_empty() {
        return Ok("wss://dashscope.aliyuncs.com/api-ws/v1/inference".into());
    }
    if workspace.len() > 63
        || !workspace.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        || workspace.starts_with('-')
        || workspace.ends_with('-')
    {
        return Err(CloudError::new("cloud_workspace", "百炼 Workspace ID 格式不正确。"));
    }
    Ok(format!("wss://{workspace}.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference"))
}

pub fn run_task(task_id: &str, language: Option<&str>) -> CloudResult<String> {
    if language.is_some_and(|value| value.len() > 64 || value.chars().any(char::is_control)) {
        return Err(CloudError::new("cloud_invalid_request", "实时转录语言配置不正确。"));
    }
    let mut parameters = json!({"format": "pcm", "sample_rate": 16000, "heartbeat": true});
    if let Some(language) = language.and_then(language_hint) {
        parameters["language_hints"] = json!([language]);
    }
    Ok(json!({
        "header": {"action": "run-task", "task_id": task_id, "streaming": "duplex"},
        "payload": {"task_group": "audio", "task": "asr", "function": "recognition",
            "model": MODEL, "parameters": parameters, "input": {}}
    })
    .to_string())
}

/// Local models report either ISO codes or Whisper's English language names. Unknown or
/// unsupported values fall back to the model's language detection, never an invalid cloud hint.
fn language_hint(value: &str) -> Option<&'static str> {
    let value = value.trim().to_ascii_lowercase();
    let normalized = match value.as_str() {
        "zh-cn" | "zh-tw" | "cantonese" | "yue" => "zh",
        "tagalog" => "tl",
        _ => &value,
    };
    LANGUAGES
        .into_iter()
        .find(|(code, name)| normalized == *code || normalized == *name)
        .map(|(code, _)| code)
}

pub(super) fn languages() -> Vec<String> {
    LANGUAGES.iter().map(|(code, _)| (*code).into()).collect()
}

pub fn finish_task(task_id: &str) -> String {
    json!({"header": {"action": "finish-task", "task_id": task_id, "streaming": "duplex"}, "payload": {"input": {}}}).to_string()
}

#[derive(Debug, PartialEq)]
pub enum Event {
    Started,
    Changed,
    Ignored,
    Finished,
}

#[derive(Default)]
pub struct TextState {
    final_sentences: BTreeMap<u64, Segment>,
    partial_id: Option<u64>,
    pub partial: String,
    text_bytes: usize,
}

impl TextState {
    pub fn segments(&self) -> Vec<Segment> {
        self.final_sentences
            .values()
            .filter(|segment| !segment.text.trim().is_empty())
            .cloned()
            .collect()
    }

    pub fn apply(&mut self, text: &str, task_id: &str) -> CloudResult<Event> {
        if text.len() > MAX_MESSAGE_BYTES {
            return Err(CloudError::protocol());
        }
        let body: Value = serde_json::from_str(text).map_err(|_| CloudError::protocol())?;
        if body["header"]["task_id"].as_str() != Some(task_id) {
            return Err(CloudError::protocol());
        }
        match body["header"]["event"].as_str() {
            Some("task-started") => Ok(Event::Started),
            Some("task-finished") => Ok(Event::Finished),
            Some("task-failed") => Err(service_error(body["header"]["error_code"].as_str().unwrap_or_default())),
            Some("result-generated") => self.sentence(&body["payload"]["output"]["sentence"]),
            _ => Err(CloudError::protocol()),
        }
    }

    fn sentence(&mut self, sentence: &Value) -> CloudResult<Event> {
        if sentence["heartbeat"].as_bool() == Some(true) {
            return Ok(Event::Ignored);
        }
        let id = sentence["sentence_id"]
            .as_u64()
            .filter(|id| *id > 0 && *id <= MAX_SENTENCES as u64)
            .ok_or_else(CloudError::protocol)?;
        let text = sentence["text"]
            .as_str()
            .filter(|text| text.len() <= 32 * 1024)
            .ok_or_else(CloudError::protocol)?;
        let final_result = sentence["sentence_end"].as_bool().ok_or_else(CloudError::protocol)?;
        if !final_result {
            // A late hypothesis must never roll back an already confirmed sentence.
            if self.final_sentences.contains_key(&id) || self.partial_id.is_some_and(|current| current > id) {
                return Ok(Event::Ignored);
            }
            self.partial_id = Some(id);
            self.partial = text.to_owned();
            return Ok(Event::Changed);
        }
        let start = sentence["begin_time"]
            .as_u64()
            .filter(|time| *time <= MAX_TIME_MS)
            .ok_or_else(CloudError::protocol)?;
        let stop = sentence["end_time"]
            .as_u64()
            .filter(|time| *time >= start && *time <= MAX_TIME_MS)
            .ok_or_else(CloudError::protocol)?;
        let prior = self.final_sentences.get(&id).map_or(0, |segment| segment.text.len());
        let next_bytes = self.text_bytes - prior + text.len();
        if next_bytes > MAX_TEXT_BYTES || (!self.final_sentences.contains_key(&id) && self.final_sentences.len() >= MAX_SENTENCES)
        {
            return Err(CloudError::new(
                "cloud_live_limit",
                "实时转录已达到本次会话容量上限，请结束录音后开启新任务。",
            ));
        }
        self.text_bytes = next_bytes;
        self.final_sentences.insert(
            id,
            Segment {
                start: (start / 10) as i64,
                stop: (stop / 10 + u64::from(stop % 10 != 0)) as i64,
                text: text.to_owned(),
                // This model has no diarization support; a channel is never a speaker.
                speaker: None,
            },
        );
        if self.partial_id.is_some_and(|current| current <= id) {
            self.partial_id = None;
            self.partial.clear();
        }
        Ok(Event::Changed)
    }
}

fn service_error(code: &str) -> CloudError {
    match code {
        "InvalidApiKey" | "Unauthorized" | "AccessDenied" | "Forbidden" | "AuthenticationFailed" => CloudError::http(401),
        "Throttling" | "Throttling.RateQuota" | "Throttling.AllocationQuota" | "QuotaExhausted" | "Arrearage" => {
            CloudError::http(429)
        }
        _ => CloudError::new(
            "cloud_service",
            "百炼实时转录未能继续，请检查模型权限和配置；已确认文字与本地录音会保留。",
        ),
    }
}
