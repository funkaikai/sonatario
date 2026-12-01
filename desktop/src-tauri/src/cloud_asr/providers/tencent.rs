use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;

const HOST: &str = "asr.tencentcloudapi.com";
const CONTENT_TYPE: &str = "application/json; charset=utf-8";
const DIRECT_LIMIT: u64 = 5 * 1024 * 1024;

fn hmac(key: &[u8], data: &str) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(data.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

fn authorization(secret_id: &str, secret_key: &str, timestamp: i64, payload: &str) -> CloudResult<String> {
    let date = chrono::DateTime::from_timestamp(timestamp, 0)
        .ok_or_else(CloudError::protocol)?
        .format("%Y-%m-%d")
        .to_string();
    let scope = format!("{date}/asr/tc3_request");
    let hash = |data: &[u8]| hex::encode(Sha256::digest(data));
    let canonical = format!(
        "POST\n/\n\ncontent-type:{CONTENT_TYPE}\nhost:{HOST}\n\ncontent-type;host\n{}",
        hash(payload.as_bytes())
    );
    let to_sign = format!("TC3-HMAC-SHA256\n{timestamp}\n{scope}\n{}", hash(canonical.as_bytes()));
    let date_key = hmac(format!("TC3{secret_key}").as_bytes(), &date);
    let service_key = hmac(&date_key, "asr");
    let signing_key = hmac(&service_key, "tc3_request");
    let signature = hex::encode(hmac(&signing_key, &to_sign));
    Ok(format!(
        "TC3-HMAC-SHA256 Credential={secret_id}/{scope}, SignedHeaders=content-type;host, Signature={signature}"
    ))
}

async fn api(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    action: &str,
    body: &Value,
) -> CloudResult<Value> {
    let payload = serde_json::to_string(body).map_err(|_| CloudError::protocol())?;
    let timestamp = chrono::Utc::now().timestamp();
    let mut request = ctx
        .client
        .post(format!("https://{HOST}/"))
        .header("Content-Type", CONTENT_TYPE)
        .header("Host", HOST)
        .header("X-TC-Action", action)
        .header("X-TC-Version", "2019-06-14")
        .header("X-TC-Timestamp", timestamp)
        .header(
            "Authorization",
            authorization(&secrets.secret_id, &secrets.secret_key, timestamp, &payload)?,
        )
        .body(payload);
    if !config.region.is_empty() {
        request = request.header("X-TC-Region", &config.region);
    }
    let response = ctx.send(request).await?;
    let body = ctx.json(response).await?;
    let response = body.get("Response").ok_or_else(CloudError::protocol)?;
    if let Some(error) = response.get("Error") {
        return Err(service_error(error["Code"].as_str().unwrap_or("task_failed")));
    }
    Ok(response.clone())
}

fn detailed_model(model: &str) -> bool {
    !matches!(
        model,
        "16k_multi_lang"
            | "16k_ja"
            | "16k_ko"
            | "16k_vi"
            | "16k_ms"
            | "16k_id"
            | "16k_fil"
            | "16k_th"
            | "16k_pt"
            | "16k_tr"
            | "16k_ar"
            | "16k_es"
            | "16k_hi"
            | "16k_fr"
            | "16k_zh_medical"
            | "16k_de"
    )
}

pub(super) async fn submit(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    audio: &PreparedAudio,
    source: Option<&str>,
) -> CloudResult<RemoteTask> {
    let mut body = json!({"EngineModelType":config.model,"ChannelNum":1,"ResTextFormat":if detailed_model(&config.model) {2} else {0},"SourceType":0});
    if audio.size <= DIRECT_LIMIT {
        let bytes = tokio::select! {
            _ = ctx.cancel.cancelled() => return Err(CloudError::cancelled()),
            data = async {
                let file = tokio::fs::File::open(&audio.path).await?;
                let mut bytes = Vec::with_capacity(audio.size as usize);
                file.take(DIRECT_LIMIT + 1).read_to_end(&mut bytes).await?;
                Ok::<_, std::io::Error>(bytes)
            } => data.map_err(|_| CloudError::new("cloud_audio_read", "无法读取准备好的音轨，请重新选择文件。"))?,
        };
        if bytes.len() as u64 != audio.size || bytes.len() as u64 > DIRECT_LIMIT {
            return Err(CloudError::new("cloud_audio_changed", "待转录音频发生变化，请重新选择文件。"));
        }
        body["SourceType"] = json!(1);
        body["DataLen"] = json!(bytes.len());
        body["Data"] = json!(STANDARD.encode(bytes));
    } else {
        body["Url"] = json!(source_url(source)?);
    }
    let response = api(ctx, config, secrets, "CreateRecTask", &body).await?;
    let id = response["Data"]["TaskId"]
        .as_u64()
        .ok_or_else(CloudError::protocol)?
        .to_string();
    Ok(RemoteTask { id, extra: Value::Null })
}

fn timestamp(value: &str) -> Option<i64> {
    let parts: Vec<_> = value.trim().split(':').collect();
    let seconds = match parts.as_slice() {
        [minutes, seconds] => minutes.parse::<u64>().ok()? as f64 * 60.0 + seconds.parse::<f64>().ok()?,
        [hours, minutes, seconds] => {
            hours.parse::<u64>().ok()? as f64 * 3600.0
                + minutes.parse::<u64>().ok()? as f64 * 60.0
                + seconds.parse::<f64>().ok()?
        }
        _ => return None,
    };
    (seconds.is_finite() && seconds >= 0.0 && seconds < 24.0 * 3600.0).then_some((seconds * 1000.0).round() as i64)
}

fn basic_result(text: &str) -> CloudResult<PollResult> {
    if text.trim().is_empty() {
        return Ok(completed(Vec::new()));
    }
    let mut segments = Vec::new();
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let (times, text) = line
            .trim()
            .strip_prefix('[')
            .and_then(|line| line.split_once(']'))
            .ok_or_else(CloudError::protocol)?;
        // Basic-format results contain [start,end] followed by text, or [start,end] SpeakerID text.
        let (start, end) = times.split_once(',').ok_or_else(CloudError::protocol)?;
        let (start, end) = (
            timestamp(start).ok_or_else(CloudError::protocol)?,
            timestamp(end).ok_or_else(CloudError::protocol)?,
        );
        segments.push(segment(&json!(start), &json!(end), &json!(text.trim()), None)?);
    }
    Ok(completed(segments))
}

fn result(body: &Value) -> CloudResult<PollResult> {
    let data = &body["Data"];
    match integer(&data["Status"])? {
        0 => Ok(PollResult::Pending("queued")),
        1 => Ok(PollResult::Pending("recognizing")),
        3 => Err(CloudError::new(
            "cloud_task_failed",
            "腾讯云录音文件识别任务失败，请检查服务控制台中的失败原因。",
        )),
        2 => {
            if let Some(details) = data["ResultDetail"].as_array().filter(|details| !details.is_empty()) {
                let mut segments = Vec::with_capacity(details.len());
                for sentence in details {
                    segments.push(segment(
                        &sentence["StartMs"],
                        &sentence["EndMs"],
                        &sentence["FinalSentence"],
                        sentence.get("SpeakerId"),
                    )?);
                }
                Ok(completed(segments))
            } else {
                basic_result(data["Result"].as_str().ok_or_else(CloudError::protocol)?)
            }
        }
        _ => Err(CloudError::protocol()),
    }
}

pub(super) async fn poll(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    remote: &RemoteTask,
) -> CloudResult<PollResult> {
    let id = remote.id.parse::<u64>().map_err(|_| CloudError::protocol())?;
    result(&api(ctx, config, secrets, "DescribeTaskStatus", &json!({"TaskId":id})).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tc3_signature_matches_the_official_sdk_algorithm() {
        let result = authorization("test-id", "test-key", 1551113065, r#"{"TaskId":1234}"#).unwrap();
        assert_eq!(result,"TC3-HMAC-SHA256 Credential=test-id/2019-02-25/asr/tc3_request, SignedHeaders=content-type;host, Signature=ab90a1249339dfe333c42c79a7eb270d64f1e533270e612b4e94f9910ed0b25a");
    }

    #[test]
    fn official_sentence_detail_and_status_fixtures() {
        for (status, stage) in [(0, "queued"), (1, "recognizing")] {
            assert!(matches!(result(&json!({"Data":{"Status":status}})).unwrap(),PollResult::Pending(value) if value==stage));
        }
        let PollResult::Complete(segments) = result(&json!({"Data":{"Status":2,"ResultDetail":[{"FinalSentence":"你好世界。","StartMs":112,"EndMs":2087,"SpeakerId":0}]}})).unwrap() else {panic!("expected complete")};
        assert_eq!((segments[0].start, segments[0].stop, segments[0].speaker), (11, 209, Some(0)));
        assert!(result(&json!({"Data":{"Status":3,"ErrorMsg":"secret"}})).is_err());
        assert!(result(&json!({"Data":{"Status":2}})).is_err());
        assert!(!detailed_model("16k_ja"));
        assert!(detailed_model("16k_zh_en_2.0"));
    }

    #[test]
    fn basic_multilingual_format_preserves_times_without_inventing_them() {
        let PollResult::Complete(segments) = basic_result("[0:0.112,0:2.087] hello\n[0:3,0:4] world").unwrap() else {
            panic!("expected complete")
        };
        assert_eq!((segments[0].start, segments[0].stop), (11, 209));
        let PollResult::Complete(segments) =
            result(&json!({"Data":{"Status":2,"ResultDetail":[],"Result":"[0:0.112,0:2.087] hello"}})).unwrap()
        else {
            panic!("expected completed")
        };
        assert_eq!(segments[0].text, "hello");
        assert!(basic_result("missing timestamps").is_err());
    }
}
