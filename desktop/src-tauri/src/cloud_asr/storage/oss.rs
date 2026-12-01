//! OSS V4 canonical URI includes the bucket even for virtual-hosted requests.
//! Reference: aliyun/aliyun-oss-python-sdk oss2/auth.py ProviderAuthV4.
use super::{signing::*, StorageConfig, StorageSecrets};

fn scope(config: &StorageConfig, date: &str) -> String {
    format!("{}/{}/oss/aliyun_v4_request", &date[..8], config.region)
}

fn signature(
    config: &StorageConfig,
    secrets: &StorageSecrets,
    method: &str,
    key: &str,
    date: &str,
    params: &Query,
    headers: &Headers,
) -> String {
    let uri = encode(&format!("/{}/{key}", config.bucket), true);
    let canonical = format!(
        "{method}\n{uri}\n{}\n{}\n\n{UNSIGNED}",
        query(params),
        canonical_headers(headers)
    );
    let sign = format!("OSS4-HMAC-SHA256\n{date}\n{}\n{}", scope(config, date), hash(&canonical));
    let day = hmac(format!("aliyun_v4{}", secrets.access_key_secret).as_bytes(), &date[..8]);
    let region = hmac(&day, &config.region);
    let service = hmac(&region, "oss");
    let signing_key = hmac(&service, "aliyun_v4_request");
    hex::encode(hmac(&signing_key, &sign))
}

pub(super) fn headers(config: &StorageConfig, secrets: &StorageSecrets, key: &str, method: &str, date: &str) -> Headers {
    let mut headers = Headers::from([
        ("x-oss-date".into(), date.into()),
        ("x-oss-content-sha256".into(), UNSIGNED.into()),
    ]);
    if method == "PUT" {
        headers.insert("content-type".into(), "audio/mpeg".into());
        headers.insert("x-oss-object-acl".into(), "private".into());
    }
    if !secrets.security_token.is_empty() {
        headers.insert("x-oss-security-token".into(), secrets.security_token.clone());
    }
    let sig = signature(config, secrets, method, key, date, &Query::new(), &headers);
    headers.insert(
        "authorization".into(),
        format!(
            "OSS4-HMAC-SHA256 Credential={}/{}, Signature={sig}",
            secrets.access_key_id,
            scope(config, date)
        ),
    );
    headers
}

pub(super) fn signed_url(config: &StorageConfig, secrets: &StorageSecrets, key: &str, date: &str, expires: u64) -> String {
    let mut params = Query::from([
        ("x-oss-signature-version".into(), "OSS4-HMAC-SHA256".into()),
        (
            "x-oss-credential".into(),
            format!("{}/{}", secrets.access_key_id, scope(config, date)),
        ),
        ("x-oss-date".into(), date.into()),
        ("x-oss-expires".into(), expires.to_string()),
    ]);
    if !secrets.security_token.is_empty() {
        params.insert("x-oss-security-token".into(), secrets.security_token.clone());
    }
    let sig = signature(config, secrets, "GET", key, date, &params, &Headers::new());
    params.insert("x-oss-signature".into(), sig);
    format!("{}?{}", super::object_url(config, key), query(&params))
}
