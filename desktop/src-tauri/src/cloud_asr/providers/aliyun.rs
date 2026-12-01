use super::*;
use reqwest::StatusCode;
use serde_json::json;

fn base_url(config: &ProviderConfig) -> CloudResult<String> {
    if !matches!(config.region.as_str(), "" | "cn-beijing") {
        return Err(CloudError::new(
            "cloud_region",
            "当前百炼文件转录支持北京地域，请使用该地域的 API Key。",
        ));
    }
    if config.workspace_id.is_empty() {
        return Ok("https://dashscope.aliyuncs.com".into());
    }
    let workspace = &config.workspace_id;
    if workspace.len() > 63
        || !workspace.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        || workspace.starts_with('-')
        || workspace.ends_with('-')
    {
        return Err(CloudError::new("cloud_workspace", "百炼 Workspace ID 格式不正确。"));
    }
    Ok(format!("https://{workspace}.cn-beijing.maas.aliyuncs.com"))
}

fn check_error(body: &Value) -> CloudResult<()> {
    if let Some(code) = body.get("code").and_then(Value::as_str) {
        if !code.is_empty() {
            return Err(service_error(code));
        }
    }
    Ok(())
}

fn submission(body: &Value) -> CloudResult<RemoteTask> {
    check_error(body)?;
    let output = &body["output"];
    if !matches!(output["task_status"].as_str(), Some("PENDING" | "RUNNING" | "SUCCEEDED")) {
        return Err(service_error(output["code"].as_str().unwrap_or("task_failed")));
    }
    Ok(RemoteTask {
        id: task_id(&output["task_id"])?,
        extra: Value::Null,
    })
}

fn submission_request(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    source: Option<&str>,
) -> CloudResult<reqwest::RequestBuilder> {
    Ok(ctx
        .client
        .post(format!("{}/api/v1/services/audio/asr/transcription", base_url(config)?))
        .bearer_auth(&secrets.api_key)
        .header("X-DashScope-Async", "enable")
        // Temporarily enable speaker diarization for file-transcription testing.
        .json(&json!({
            "model": config.model,
            "input": {"file_urls": [source_url(source)?]},
            "parameters": {"channel_id": [0], "diarization_enabled": true}
        })))
}

pub(super) async fn submit(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    source: Option<&str>,
) -> CloudResult<RemoteTask> {
    let response = ctx.send(submission_request(ctx, config, secrets, source)?).await?;
    submission(&ctx.json(response).await?)
}

enum Query {
    Pending(&'static str),
    Result(String),
}

fn query(body: &Value) -> CloudResult<Query> {
    check_error(body)?;
    let output = body.get("output").unwrap_or(body);
    match output["task_status"].as_str() {
        Some("PENDING") => Ok(Query::Pending("queued")),
        Some("RUNNING") => Ok(Query::Pending("recognizing")),
        Some("SUCCEEDED") => {
            let results = output["results"]
                .as_array()
                .filter(|results| results.len() == 1)
                .ok_or_else(CloudError::protocol)?;
            let result = &results[0];
            if result["subtask_status"].as_str() != Some("SUCCEEDED") {
                return Err(service_error(result["code"].as_str().unwrap_or("task_failed")));
            }
            let url = result["transcription_url"].as_str().ok_or_else(CloudError::protocol)?;
            let parsed = url::Url::parse(url).map_err(|_| CloudError::protocol())?;
            if parsed.scheme() != "https"
                || !parsed.username().is_empty()
                || parsed.password().is_some()
                || parsed.port_or_known_default() != Some(443)
                || !parsed
                    .host_str()
                    .is_some_and(|host| host.ends_with(".oss-cn-beijing.aliyuncs.com"))
            {
                return Err(CloudError::protocol());
            }
            Ok(Query::Result(url.into()))
        }
        Some("FAILED" | "CANCELED" | "CANCELLED" | "UNKNOWN") => {
            Err(service_error(output["code"].as_str().unwrap_or("task_failed")))
        }
        _ => Err(CloudError::protocol()),
    }
}

fn transcription(body: &Value) -> CloudResult<PollResult> {
    check_error(body)?;
    let transcripts = body["transcripts"].as_array().ok_or_else(CloudError::protocol)?;
    let mut segments = Vec::new();
    for transcript in transcripts {
        let sentences = transcript["sentences"].as_array().ok_or_else(CloudError::protocol)?;
        for sentence in sentences {
            segments.push(segment(
                &sentence["begin_time"],
                &sentence["end_time"],
                &sentence["text"],
                sentence.get("speaker_id"),
            )?);
        }
    }
    Ok(completed(segments))
}

pub(super) async fn poll(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    remote: &RemoteTask,
) -> CloudResult<PollResult> {
    let id = task_id(&json!(remote.id))?;
    let url = format!("{}/api/v1/tasks/{id}", base_url(config)?);
    match query(&query_task(ctx, &url, &secrets.api_key).await?)? {
        Query::Pending(stage) => Ok(PollResult::Pending(stage)),
        Query::Result(url) => {
            ctx.emit("fetching", None);
            // The signed result URL authorizes itself. Never forward the API Key to storage.
            let response = ctx.send(ctx.client.get(url)).await?;
            transcription(&ctx.json(response).await?)
        }
    }
}

async fn query_task(ctx: &TaskContext, url: &str, api_key: &str) -> CloudResult<Value> {
    let mut response = ctx.send(ctx.client.get(url).bearer_auth(api_key)).await?;
    // Official guide/SDK use GET; the API reference also lists POST. Retry only this
    // read-only query after an explicit method rejection, never a submission or auth failure.
    if response.status() == StatusCode::METHOD_NOT_ALLOWED {
        response = ctx.send(ctx.client.post(url).bearer_auth(api_key)).await?;
    }
    ctx.json(response).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn qwen_filetrans_and_paraformer_use_the_official_async_request_protocol() {
        let ctx = context();
        let mut config = ProviderConfig::default_for(ProviderId::Aliyun);
        let secrets = ProviderSecrets {
            api_key: "synthetic-bailian-key".into(),
            ..Default::default()
        };
        let source = "https://app-test.oss-cn-beijing.aliyuncs.com/audio.mp3?synthetic=signature";
        for model in ["paraformer-v2", "paraformer-v1", "qwen-audio-3.1-asr-flash-filetrans"] {
            config.model = model.into();
            for (workspace, host) in [
                ("", "dashscope.aliyuncs.com"),
                ("test-workspace", "test-workspace.cn-beijing.maas.aliyuncs.com"),
            ] {
                config.workspace_id = workspace.into();
                // Build the actual request used by submit, without sending it to a paid service.
                let request = submission_request(&ctx, &config, &secrets, Some(source))
                    .unwrap()
                    .build()
                    .unwrap();
                assert_eq!(request.method(), reqwest::Method::POST);
                assert_eq!(
                    request.url().as_str(),
                    format!("https://{host}/api/v1/services/audio/asr/transcription")
                );
                assert_eq!(request.headers()["authorization"], "Bearer synthetic-bailian-key");
                assert_eq!(request.headers()["content-type"], "application/json");
                assert_eq!(request.headers()["x-dashscope-async"], "enable");
                let body: Value = serde_json::from_slice(request.body().unwrap().as_bytes().unwrap()).unwrap();
                assert_eq!(
                    body,
                    json!({"model": model, "input": {"file_urls": [source]}, "parameters": {"channel_id": [0], "diarization_enabled": true}})
                );
            }
        }
        assert_eq!(
            submission_request(&ctx, &config, &secrets, None).err().unwrap().code,
            "cloud_storage_required"
        );
    }

    #[test]
    fn official_filetrans_submit_query_and_result_fixtures_preserve_sentence_times_and_optional_speakers() {
        let remote = submission(&json!({"output":{"task_id":"c2e5d63b-96e1-4607-bb91-test","task_status":"PENDING"}})).unwrap();
        assert_eq!(remote.id, "c2e5d63b-96e1-4607-bb91-test");
        assert!(matches!(
            query(&json!({"output":{"task_status":"RUNNING"}})).unwrap(),
            Query::Pending("recognizing")
        ));
        let result_url = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/filetrans/result.json?synthetic=signature";
        let Query::Result(url) = query(&json!({"output":{"task_status":"SUCCEEDED","results":[
            {"subtask_status":"SUCCEEDED","transcription_url":result_url}
        ]}}))
        .unwrap() else {
            panic!("expected result URL")
        };
        assert_eq!(url, result_url);
        let result = transcription(&json!({"transcripts":[{"channel_id":0,"sentences":[
            {"begin_time":100,"end_time":3820,"text":"Hello world, 这里是阿里巴巴语音实验室。","speaker_id":0},
            {"begin_time":4000,"end_time":5201,"text":"第二句没有说话人标注。"}
        ]}]}))
        .unwrap();
        let PollResult::Complete(segments) = result else {
            panic!("expected completed")
        };
        assert_eq!(segments.len(), 2);
        assert_eq!((segments[0].start, segments[0].stop, segments[0].speaker), (10, 382, Some(0)));
        assert_eq!(segments[0].text, "Hello world, 这里是阿里巴巴语音实验室。");
        assert_eq!((segments[1].start, segments[1].stop, segments[1].speaker), (400, 521, None));
        assert_eq!(segments[1].text, "第二句没有说话人标注。");
    }

    #[test]
    fn checks_subtasks_and_result_host_without_leaking_signed_urls() {
        let failed = json!({"output":{"task_status":"SUCCEEDED","results":[{"subtask_status":"FAILED","code":"InvalidFile.DownloadFailed","message":"signed secret"}]}});
        let error = query(&failed).err().unwrap();
        assert!(!error.message.contains("secret"));
        for url in [
            "http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/test",
            "https://127.0.0.1/test",
            "https://evil.example/result?token=secret",
        ] {
            assert!(query(
                &json!({"output":{"task_status":"SUCCEEDED","results":[{"subtask_status":"SUCCEEDED","transcription_url":url}]}})
            )
            .is_err());
        }
        assert!(transcription(&json!({"transcripts":[{"text":"missing sentences"}]})).is_err());
        assert!(submission(&json!({"code":"InvalidApiKey","message":"secret"})).is_err());
    }

    // Only the read-only task query accepts a URL argument; all production endpoints
    // remain fixed. No test credentials or requests leave the loopback interface.
    async fn mock_query(statuses: Vec<u16>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            for status in statuses {
                let (mut socket, _) = tokio::time::timeout(std::time::Duration::from_secs(5), listener.accept())
                    .await
                    .unwrap()
                    .unwrap();
                let mut request = Vec::new();
                loop {
                    let mut buffer = [0; 2048];
                    let read = socket.read(&mut buffer).await.unwrap();
                    assert!(read > 0);
                    request.extend_from_slice(&buffer[..read]);
                    if request.windows(4).any(|window| window == b"\r\n\r\n") {
                        break;
                    }
                    assert!(request.len() < 8192);
                }
                requests.push(String::from_utf8(request).unwrap());
                let body = r#"{"output":{"task_status":"RUNNING"}}"#;
                let response = format!("HTTP/1.1 {status} response\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}", body.len());
                socket.write_all(response.as_bytes()).await.unwrap();
            }
            requests
        });
        (format!("http://{address}/api/v1/tasks/test-task"), server)
    }

    fn context() -> TaskContext {
        let mut ctx = TaskContext::new("test".into(), ProviderId::Aliyun, None, Default::default()).unwrap();
        ctx.client = reqwest::Client::builder().no_proxy().build().unwrap();
        ctx
    }

    #[tokio::test]
    async fn only_http_405_retries_query_with_post() {
        let (url, server) = mock_query(vec![405, 200]).await;
        let value = query_task(&context(), &url, "test-only-key").await.unwrap();
        assert!(matches!(query(&value).unwrap(), Query::Pending("recognizing")));
        let requests = server.await.unwrap();
        assert!(requests[0].starts_with("GET /api/v1/tasks/test-task "));
        assert!(requests[1].starts_with("POST /api/v1/tasks/test-task "));
        for request in &requests {
            assert!(request.to_ascii_lowercase().contains("authorization: bearer test-only-key"));
        }
        let (url, server) = mock_query(vec![403]).await;
        assert_eq!(
            query_task(&context(), &url, "test-only-key").await.unwrap_err().code,
            "cloud_auth"
        );
        assert_eq!(server.await.unwrap().len(), 1);
    }
}
