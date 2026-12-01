//! Private temporary objects for file ASR. Only this app's generated keys may be deleted.
mod oss;
mod signing;
mod tos;

use super::{task::TaskContext, types::*};
use futures_util::TryStreamExt;
use tokio_util::io::ReaderStream;
use url::Url;

const APP_PREFIX: &str = "vibe-cloud-asr/";
const MAX_AUDIO_BYTES: u64 = 1024 * 1024 * 1024;
const URL_LIFETIME: u64 = 24 * 60 * 60;

// Deliberately not Debug/Serialize: the URL contains a short-lived bearer signature.
pub struct StoredObject {
    pub key: String,
    pub url: String,
}

fn config_error() -> CloudError {
    CloudError::new(
        "cloud_storage_config",
        "请检查私有存储的地域、官方 HTTPS 地址、存储桶及 Sonatario 专用目录。",
    )
}

fn key_error() -> CloudError {
    CloudError::new("cloud_storage_key", "临时对象不属于当前 Sonatario 目录，已拒绝访问。")
}

fn identifier(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn validate_config(config: &StorageConfig) -> CloudResult<()> {
    let region = &config.region;
    if !(3..=64).contains(&region.len())
        || region.starts_with('-')
        || region.ends_with('-')
        || region.contains("internal")
        || !region
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(config_error());
    }
    let endpoint = Url::parse(&config.endpoint).map_err(|_| config_error())?;
    let expected = match config.kind {
        StorageKind::Oss => format!("oss-{region}.aliyuncs.com"),
        StorageKind::Tos => format!("tos-{region}.volces.com"),
    };
    if endpoint.scheme() != "https"
        || endpoint.host_str() != Some(expected.as_str())
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.port().is_some()
        || endpoint.path() != "/"
        || endpoint.query().is_some()
        || endpoint.fragment().is_some()
        || config.endpoint.as_bytes().iter().any(u8::is_ascii_whitespace)
    {
        return Err(config_error());
    }
    let bucket = &config.bucket;
    if !(3..=63).contains(&bucket.len())
        || bucket.starts_with('-')
        || bucket.ends_with('-')
        || !bucket
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(config_error());
    }
    let Some(suffix) = config.prefix.strip_prefix(APP_PREFIX) else {
        return Err(config_error());
    };
    if config.prefix.len() > 256
        || (!suffix.is_empty() && (!suffix.ends_with('/') || !suffix[..suffix.len() - 1].split('/').all(identifier)))
    {
        return Err(config_error());
    }
    Ok(())
}

fn validate_secrets(secrets: &StorageSecrets) -> CloudResult<()> {
    if secrets.access_key_id.is_empty()
        || secrets.access_key_id.len() > 256
        || !identifier(&secrets.access_key_id)
        || secrets.access_key_secret.is_empty()
        || secrets.access_key_secret.len() > 1024
        || secrets.access_key_secret.chars().any(char::is_control)
        || secrets.security_token.len() > 8192
        || !secrets
            .security_token
            .bytes()
            .all(|b| b.is_ascii() && !b.is_ascii_control() && !b.is_ascii_whitespace())
    {
        return Err(CloudError::new("cloud_storage_auth", "请设置有效的私有存储访问凭据。"));
    }
    Ok(())
}

fn valid_request_id(value: &str) -> bool {
    let Some(id) = value.strip_prefix("cloud-") else {
        return false;
    };
    uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == id)
}

/// Stable key lets the coordinator journal cleanup before a PUT can be accepted remotely.
pub fn object_key(config: &StorageConfig, request_id: &str) -> CloudResult<String> {
    validate_config(config)?;
    if !valid_request_id(request_id) {
        return Err(key_error());
    }
    Ok(format!("{}{request_id}.mp3", config.prefix))
}

fn validate_key(config: &StorageConfig, key: &str) -> CloudResult<()> {
    validate_config(config)?;
    let request_id = key.strip_prefix(&config.prefix).and_then(|value| value.strip_suffix(".mp3"));
    if !request_id.is_some_and(valid_request_id) {
        return Err(key_error());
    }
    Ok(())
}

fn host(config: &StorageConfig) -> String {
    let endpoint = Url::parse(&config.endpoint).expect("storage endpoint validated before signing");
    format!("{}.{}", config.bucket, endpoint.host_str().expect("validated storage host"))
}

fn object_url(config: &StorageConfig, key: &str) -> String {
    format!("https://{}/{}", host(config), signing::encode(key, true))
}

fn request_headers(config: &StorageConfig, secrets: &StorageSecrets, key: &str, method: &str, date: &str) -> signing::Headers {
    match config.kind {
        StorageKind::Oss => oss::headers(config, secrets, key, method, date),
        StorageKind::Tos => tos::headers(config, secrets, key, method, date),
    }
}

fn signed_url(config: &StorageConfig, secrets: &StorageSecrets, key: &str, date: &str) -> String {
    match config.kind {
        StorageKind::Oss => oss::signed_url(config, secrets, key, date, URL_LIFETIME),
        StorageKind::Tos => tos::signed_url(config, secrets, key, date, URL_LIFETIME),
    }
}

pub async fn upload(
    ctx: &TaskContext,
    config: &StorageConfig,
    secrets: &StorageSecrets,
    audio: &PreparedAudio,
) -> CloudResult<StoredObject> {
    ctx.check()?;
    let key = object_key(config, &ctx.request_id)?;
    validate_secrets(secrets)?;
    let file = tokio::fs::File::open(&audio.path)
        .await
        .map_err(|_| CloudError::new("cloud_audio_file", "无法读取待上传音频。"))?;
    let meta = file
        .metadata()
        .await
        .map_err(|_| CloudError::new("cloud_audio_file", "无法读取待上传音频。"))?;
    if !meta.is_file() || meta.len() == 0 || meta.len() != audio.size || audio.size > MAX_AUDIO_BYTES {
        return Err(CloudError::new("cloud_audio_size", "待上传音频无效或超过 1 GB 上限。"));
    }
    let date = chrono::Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let headers = request_headers(config, secrets, &key, "PUT", &date);
    let mut sent = 0_u64;
    let total = audio.size;
    let progress_ctx = TaskContext {
        request_id: ctx.request_id.clone(),
        provider: ctx.provider,
        client: ctx.client.clone(),
        cancel: ctx.cancel.clone(),
        app: ctx.app.clone(),
    };
    let mut last_percent = 0;
    let stream = ReaderStream::with_capacity(file, 64 * 1024).map_ok(move |chunk| {
        sent += chunk.len() as u64;
        let percent = (sent.saturating_mul(100) / total).min(100);
        if percent > last_percent {
            progress_ctx.emit("uploading", Some(percent as f64));
            last_percent = percent;
        }
        chunk
    });
    let mut request = ctx.client.put(object_url(config, &key)).header("content-length", total);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    ctx.emit("uploading", Some(0.0));
    let response = ctx.send(request.body(reqwest::Body::wrap_stream(stream))).await?;
    if !response.status().is_success() {
        return Err(CloudError::http(response.status().as_u16()));
    }
    ctx.check()?;
    ctx.emit("uploading", Some(100.0));
    let signed_at = chrono::Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    Ok(StoredObject {
        url: signed_url(config, secrets, &key, &signed_at),
        key,
    })
}

pub async fn delete(ctx: &TaskContext, config: &StorageConfig, secrets: &StorageSecrets, key: &str) -> CloudResult<()> {
    validate_key(config, key)?;
    validate_secrets(secrets)?;
    let date = chrono::Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let mut request = ctx.client.delete(object_url(config, key));
    for (name, value) in request_headers(config, secrets, key, "DELETE", &date) {
        request = request.header(name, value);
    }
    let response = ctx.send(request).await?;
    if response.status().is_success() || response.status().as_u16() == 404 {
        Ok(())
    } else {
        Err(CloudError::http(response.status().as_u16()))
    }
}

#[cfg(test)]
mod tests;
