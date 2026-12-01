use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use rand::Rng;
use serde_json::json;
use sha1::Sha1;
use std::collections::BTreeMap;
use tokio_util::io::ReaderStream;

const ENDPOINT: &str = "https://office-api-ist-dx.iflyaisol.com/v2";

// Matches the official Java TreeMap + URLEncoder UTF-8 example, including space,
// '*' and '~'; RFC3986 query encoding produces a different signature for these.
fn form_encode(value: &str) -> String {
    let mut result = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'*' => result.push(byte as char),
            b' ' => result.push('+'),
            _ => result.push_str(&format!("%{byte:02X}")),
        }
    }
    result
}

fn query_string(parameters: &BTreeMap<String, String>) -> String {
    parameters
        .iter()
        .filter(|(key, value)| key.as_str() != "signature" && !value.is_empty())
        .map(|(key, value)| format!("{}={}", form_encode(key), form_encode(value)))
        .collect::<Vec<_>>()
        .join("&")
}

fn signature(secret: &str, query: &str) -> String {
    let mut mac = Hmac::<Sha1>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(query.as_bytes());
    STANDARD.encode(mac.finalize().into_bytes())
}

fn date_time() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%z").to_string()
}

fn request(
    ctx: &TaskContext,
    secrets: &ProviderSecrets,
    action: &str,
    parameters: &BTreeMap<String, String>,
) -> reqwest::RequestBuilder {
    let query = query_string(parameters);
    ctx.client
        .post(format!("{ENDPOINT}/{action}?{query}"))
        .header("signature", signature(&secrets.api_secret, &query))
}

fn check_response(body: &Value) -> CloudResult<&Value> {
    match body["code"].as_str() {
        Some("000000") => body.get("content").ok_or_else(CloudError::protocol),
        Some("000002" | "100007" | "100008" | "100009") => Err(CloudError::http(403)),
        Some("100012") => Err(CloudError::http(429)),
        Some("000001" | "100003" | "100006") => Err(CloudError::new(
            "cloud_audio_rejected",
            "讯飞未能接收音频，请检查服务开通状态、文件格式及音频参数。",
        )),
        Some(_) => Err(CloudError::new(
            "cloud_task_failed",
            "讯飞录音文件转写请求失败，请检查服务控制台中的任务状态。",
        )),
        None => Err(CloudError::protocol()),
    }
}

pub(super) async fn submit(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    audio: &PreparedAudio,
) -> CloudResult<RemoteTask> {
    let random: String = rand::rng()
        .sample_iter(rand::distr::Alphanumeric)
        .take(16)
        .map(char::from)
        .collect();
    let parameters = BTreeMap::from([
        ("appId".into(), config.app_id.clone()),
        ("accessKeyId".into(), secrets.api_key.clone()),
        ("dateTime".into(), date_time()),
        ("signatureRandom".into(), random.clone()),
        ("fileSize".into(), audio.size.to_string()),
        // A stable generated filename avoids sending the user's local filename.
        ("fileName".into(), "audio.mp3".into()),
        ("duration".into(), audio.duration_ms.to_string()),
        ("language".into(), config.model.clone()),
    ]);
    let file = tokio::fs::File::open(&audio.path)
        .await
        .map_err(|_| CloudError::new("cloud_audio_read", "无法读取准备好的音轨，请重新选择文件。"))?;
    let actual_size = file.metadata().await.map_err(|_| CloudError::protocol())?.len();
    if actual_size != audio.size {
        return Err(CloudError::new("cloud_audio_changed", "待转录音频发生变化，请重新选择文件。"));
    }
    ctx.emit("uploading", None);
    let stream = ReaderStream::new(file);
    let response = ctx
        .send(
            request(ctx, secrets, "upload", &parameters)
                .header("Content-Type", "application/octet-stream")
                .header("Content-Length", audio.size)
                .body(reqwest::Body::wrap_stream(stream)),
        )
        .await?;
    let body = ctx.json(response).await?;
    let content = check_response(&body)?;
    Ok(RemoteTask {
        id: task_id(&content["orderId"])?,
        extra: json!({"signatureRandom":random}),
    })
}

fn transcription(value: &Value) -> CloudResult<PollResult> {
    let order = match value {
        Value::String(text) => serde_json::from_str(text).map_err(|_| CloudError::protocol())?,
        Value::Object(_) => value.clone(),
        _ => return Err(CloudError::protocol()),
    };
    let lattice = order["lattice"].as_array().ok_or_else(CloudError::protocol)?;
    let mut segments = Vec::with_capacity(lattice.len());
    for entry in lattice {
        let best = match &entry["json_1best"] {
            Value::String(text) => serde_json::from_str(text).map_err(|_| CloudError::protocol())?,
            Value::Object(value) => Value::Object(value.clone()),
            _ => return Err(CloudError::protocol()),
        };
        let sentence = &best["st"];
        let mut text = String::new();
        for result in sentence["rt"].as_array().ok_or_else(CloudError::protocol)? {
            for word in result["ws"].as_array().ok_or_else(CloudError::protocol)? {
                // cw contains alternatives, not consecutive words. Only the first candidate is used.
                let candidate = word["cw"]
                    .as_array()
                    .and_then(|values| values.first())
                    .ok_or_else(CloudError::protocol)?;
                text.push_str(candidate["w"].as_str().ok_or_else(CloudError::protocol)?);
            }
        }
        segments.push(segment(&sentence["bg"], &sentence["ed"], &json!(text), sentence.get("rl"))?);
    }
    Ok(completed(segments))
}

fn result(body: &Value) -> CloudResult<PollResult> {
    // The provider may return this business code while the order is still processing.
    if body["code"].as_str() == Some("100013") {
        return Ok(PollResult::Pending("recognizing"));
    }
    let content = check_response(body)?;
    match integer(&content["orderInfo"]["status"])? {
        0 => Ok(PollResult::Pending("queued")),
        3 => Ok(PollResult::Pending("recognizing")),
        4 => {
            if content["orderInfo"].get("failType").map(integer).transpose()?.unwrap_or(0) != 0 {
                return Err(CloudError::new(
                    "cloud_task_failed",
                    "讯飞音频转写未成功完成，请在服务控制台检查任务。",
                ));
            }
            transcription(&content["orderResult"])
        }
        -1 => Err(CloudError::new(
            "cloud_task_failed",
            "讯飞音频转写任务失败，请检查音频及服务状态。",
        )),
        _ => Err(CloudError::protocol()),
    }
}

pub(super) async fn poll(
    ctx: &TaskContext,
    _config: &ProviderConfig,
    secrets: &ProviderSecrets,
    remote: &RemoteTask,
) -> CloudResult<PollResult> {
    let random = remote.extra["signatureRandom"]
        .as_str()
        .filter(|value| value.len() == 16 && value.bytes().all(|c| c.is_ascii_alphanumeric()))
        .ok_or_else(CloudError::protocol)?;
    let parameters = BTreeMap::from([
        ("accessKeyId".into(), secrets.api_key.clone()),
        ("dateTime".into(), date_time()),
        ("signatureRandom".into(), random.into()),
        ("orderId".into(), remote.id.clone()),
        ("resultType".into(), "transfer".into()),
    ]);
    let response = ctx
        .send(request(ctx, secrets, "getResult", &parameters).json(&json!({})))
        .await?;
    result(&ctx.json(response).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_official_java_form_url_encoding() {
        let parameters = BTreeMap::from([
            ("accessKeyId".into(), "test-key".into()),
            ("dateTime".into(), "2026-11-06T00:01:02+0800".into()),
            ("fileName".into(), "你好 空格~*.mp3".into()),
            ("signature".into(), "ignored".into()),
            ("empty".into(), String::new()),
        ]);
        let query = query_string(&parameters);
        assert_eq!(
            query,
            "accessKeyId=test-key&dateTime=2026-11-06T00%3A01%3A02%2B0800&fileName=%E4%BD%A0%E5%A5%BD+%E7%A9%BA%E6%A0%BC%7E*.mp3"
        );
        assert_eq!(signature("test-secret", &query), "vzrQrLE0cIQBHQooXlyMxyGADbs=");
    }

    #[test]
    fn parses_nested_official_lattice_and_only_the_first_word_candidate() {
        let best = json!({"st":{"bg":"2390","ed":"3640","rl":"1","rt":[{"ws":[
            {"cw":[{"w":"喂"},{"w":"unused alternative"}]},{"cw":[{"w":"你好"}]},{"cw":[{"w":"。"}]}
        ]}]}});
        let order = json!({"lattice":[{"json_1best":best.to_string()}]});
        let body = json!({"code":"000000","content":{"orderInfo":{"status":4,"failType":0},"orderResult":order.to_string()}});
        let PollResult::Complete(segments) = result(&body).unwrap() else {
            panic!("expected complete")
        };
        assert_eq!(
            (segments[0].start, segments[0].stop, segments[0].speaker),
            (239, 364, Some(1))
        );
        assert_eq!(segments[0].text, "喂你好。");
    }

    #[test]
    fn rejects_failed_or_malformed_orders_without_echoing_details() {
        for status in [0, 3] {
            assert!(matches!(
                result(&json!({"code":"000000","content":{"orderInfo":{"status":status}}})).unwrap(),
                PollResult::Pending(_)
            ));
        }
        assert!(result(&json!({"code":"000000","content":{"orderInfo":{"status":-1},"orderResult":"secret"}})).is_err());
        assert!(result(&json!({"code":"000000","content":{"orderInfo":{"status":4},"orderResult":"not JSON secret"}})).is_err());
        let error = result(&json!({"code":"100009","descInfo":"secret"})).err().unwrap();
        assert_eq!(error.code, "cloud_auth");
        assert!(!error.message.contains("secret"));
    }
}
