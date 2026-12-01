use super::*;
use reqwest::{header::HeaderMap, Response};
use serde_json::json;

const ENDPOINT: &str = "https://openspeech.bytedance.com/api/v3/auc/bigmodel";

fn request(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    action: &str,
    id: &str,
) -> reqwest::RequestBuilder {
    ctx.client
        .post(format!("{ENDPOINT}/{action}"))
        .header("X-Api-Key", &secrets.api_key)
        .header("X-Api-Resource-Id", &config.resource_id)
        .header("X-Api-Request-Id", id)
}

fn status(headers: &HeaderMap) -> CloudResult<u32> {
    let code = headers
        .get("X-Api-Status-Code")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or_else(CloudError::protocol)?;
    match code {
        20000000..=20000003 => Ok(code),
        45000001 | 45000002 | 45000132 | 45000151 => Err(CloudError::new(
            "cloud_audio_rejected",
            "豆包未能处理音频，请检查格式、大小、时长及资源 ID。",
        )),
        45000131 | 45000081 | 45000082 => Err(CloudError::http(429)),
        _ => Err(CloudError::new(
            "cloud_task_failed",
            "豆包文件转录失败，请检查资源开通状态和配额。",
        )),
    }
}

fn response_status(response: &Response) -> CloudResult<u32> {
    if !response.status().is_success() {
        return Err(CloudError::http(response.status().as_u16()));
    }
    status(response.headers())
}

pub(super) async fn submit(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    source: Option<&str>,
) -> CloudResult<RemoteTask> {
    let id = uuid::Uuid::new_v4().to_string();
    let response = ctx
        .send(
            request(ctx, config, secrets, "submit", &id)
                .header("X-Api-Sequence", "-1")
                .json(
                    &json!({"audio":{"url":source_url(source)?,"format":"mp3","rate":16000,"bits":16,"channel":1},
            "request":{"model_name":config.model,"enable_itn":true,"enable_punc":true,"show_utterances":true}}),
                ),
        )
        .await?;
    if response_status(&response)? != 20000000 {
        return Err(CloudError::protocol());
    }
    // Submit succeeds with an empty body. The client-supplied UUID is the query task ID.
    Ok(RemoteTask { id, extra: Value::Null })
}

fn transcription(body: &Value) -> CloudResult<PollResult> {
    let utterances = body["result"]["utterances"].as_array().ok_or_else(CloudError::protocol)?;
    let mut segments = Vec::with_capacity(utterances.len());
    for utterance in utterances {
        let speaker = utterance["additions"]
            .get("speaker_id")
            .or_else(|| utterance["additions"].get("speaker"));
        segments.push(segment(
            &utterance["start_time"],
            &utterance["end_time"],
            &utterance["text"],
            speaker,
        )?);
    }
    Ok(completed(segments))
}

pub(super) async fn poll(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    remote: &RemoteTask,
) -> CloudResult<PollResult> {
    let response = ctx
        .send(request(ctx, config, secrets, "query", &remote.id).json(&json!({})))
        .await?;
    match response_status(&response)? {
        20000001 => Ok(PollResult::Pending("recognizing")),
        20000002 => Ok(PollResult::Pending("queued")),
        20000003 => Ok(completed(Vec::new())),
        20000000 => transcription(&ctx.json(response).await?),
        _ => Err(CloudError::protocol()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_200_business_errors_and_silent_audio_are_distinct() {
        for (code, expected) in [
            ("20000000", true),
            ("20000001", true),
            ("20000002", true),
            ("20000003", true),
            ("45000132", false),
            ("55000031", false),
        ] {
            let mut headers = HeaderMap::new();
            headers.insert("X-Api-Status-Code", code.parse().unwrap());
            assert_eq!(status(&headers).is_ok(), expected);
        }
        assert!(status(&HeaderMap::new()).is_err());
    }

    #[test]
    fn official_utterances_convert_milliseconds_and_sort() {
        let result = transcription(&json!({"result":{"text":"这是字节跳动，今日头条母公司。","utterances":[
            {"text":"今日头条母公司。","start_time":2110,"end_time":3696},
            {"text":"这是字节跳动，","start_time":0,"end_time":1705,"additions":{"speaker":"1"}}
        ]}}))
        .unwrap();
        let PollResult::Complete(segments) = result else {
            panic!("expected completed")
        };
        assert_eq!((segments[0].start, segments[0].stop, segments[0].speaker), (0, 171, Some(1)));
        assert_eq!((segments[1].start, segments[1].stop), (211, 370));
        assert!(transcription(&json!({"result":{"text":"missing utterances"}})).is_err());
    }
}
