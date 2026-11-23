//! File-only ASR protocols. Credentials, signed URLs and raw provider errors never leave this module.
mod aliyun;
mod iflytek;
mod tencent;
mod volcengine;

use super::{task::TaskContext, types::*};
use crate::transcript::Segment;
use serde_json::Value;

pub async fn submit(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    audio: &PreparedAudio,
    source_url: Option<&str>,
) -> CloudResult<RemoteTask> {
    ctx.check()?;
    match config.provider {
        ProviderId::Aliyun => aliyun::submit(ctx, config, secrets, source_url).await,
        ProviderId::Volcengine => volcengine::submit(ctx, config, secrets, source_url).await,
        ProviderId::Tencent => tencent::submit(ctx, config, secrets, audio, source_url).await,
        ProviderId::Iflytek => iflytek::submit(ctx, config, secrets, audio).await,
    }
}

pub async fn poll(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    remote: &RemoteTask,
) -> CloudResult<PollResult> {
    ctx.check()?;
    match config.provider {
        ProviderId::Aliyun => aliyun::poll(ctx, config, secrets, remote).await,
        ProviderId::Volcengine => volcengine::poll(ctx, config, secrets, remote).await,
        ProviderId::Tencent => tencent::poll(ctx, config, secrets, remote).await,
        ProviderId::Iflytek => iflytek::poll(ctx, config, secrets, remote).await,
    }
}

fn source_url(value: Option<&str>) -> CloudResult<&str> {
    value.ok_or_else(|| {
        CloudError::new(
            "cloud_storage_required",
            "该服务需要云转录临时存储，请先配置私有 OSS 或 TOS。",
        )
    })
}

fn service_error(code: &str) -> CloudError {
    let lower = code.to_ascii_lowercase();
    if [
        "auth",
        "permission",
        "forbidden",
        "accessdenied",
        "signature",
        "apikey",
        "unauthorized",
    ]
    .iter()
    .any(|key| lower.contains(key))
    {
        CloudError::http(403)
    } else if ["limit", "quota", "balance", "arrear", "insufficient", "billing"]
        .iter()
        .any(|key| lower.contains(key))
    {
        CloudError::new("cloud_quota", "云服务额度、余额或并发受限，请检查云服务控制台后重试。")
    } else if ["invalidfile", "invalidparameter", "audio", "format"]
        .iter()
        .any(|key| lower.contains(key))
    {
        CloudError::new(
            "cloud_audio_rejected",
            "云服务未能处理音频，请检查所选模型及音频格式、大小和时长。",
        )
    } else {
        CloudError::new("cloud_task_failed", "云端转录任务失败，请在服务控制台检查任务状态后重试。")
    }
}

fn integer(value: &Value) -> CloudResult<i64> {
    value
        .as_i64()
        .or_else(|| value.as_str().and_then(|value| value.parse().ok()))
        .ok_or_else(CloudError::protocol)
}

fn segment(start: &Value, stop: &Value, text: &Value, speaker: Option<&Value>) -> CloudResult<Segment> {
    let start = integer(start)?;
    let stop = integer(stop)?;
    let text = text.as_str().ok_or_else(CloudError::protocol)?.to_string();
    if start < 0 || stop < start {
        return Err(CloudError::protocol());
    }
    Ok(Segment {
        start: start / 10,
        stop: stop / 10 + i64::from(stop % 10 != 0),
        text,
        speaker: speaker
            .and_then(|value| integer(value).ok())
            .and_then(|value| i32::try_from(value).ok()),
    })
}

fn completed(mut segments: Vec<Segment>) -> PollResult {
    segments.retain(|segment| !segment.text.trim().is_empty());
    segments.sort_by_key(|segment| (segment.start, segment.stop));
    PollResult::Complete(segments)
}

fn task_id(value: &Value) -> CloudResult<String> {
    let id = value
        .as_str()
        .map(str::to_owned)
        .or_else(|| value.as_u64().map(|value| value.to_string()))
        .ok_or_else(CloudError::protocol)?;
    if id.is_empty() || id.len() > 256 || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err(CloudError::protocol());
    }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn converts_milliseconds_without_truncating_the_end_or_accepting_invalid_times() {
        let result = segment(&json!(101), &json!(209), &json!("测试"), Some(&json!("2"))).unwrap();
        assert_eq!((result.start, result.stop, result.speaker), (10, 21, Some(2)));
        assert!(segment(&json!(-1), &json!(12), &json!("x"), None).is_err());
        assert!(segment(&json!(20), &json!(10), &json!("x"), None).is_err());
        assert!(task_id(&json!("../secret?token=secret")).is_err());
        assert!(!service_error("InvalidApiKey.secret").message.contains("secret"));
    }
}
