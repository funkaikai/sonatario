//! TOS V4 uses a raw-secret date key (without the OSS/AWS prefix).
//! Reference: volcengine/ve-tos-python-sdk tos/auth.py AuthBase.
use super::{signing::*, StorageConfig, StorageSecrets};

fn scope(config: &StorageConfig, date: &str) -> String {
    format!("{}/{}/tos/request", &date[..8], config.region)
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
    let signed = headers.keys().cloned().collect::<Vec<_>>().join(";");
    let canonical = format!(
        "{method}\n/{}\n{}\n{}\n{signed}\n{UNSIGNED}",
        encode(key, true),
        query(params),
        canonical_headers(headers)
    );
    let sign = format!("TOS4-HMAC-SHA256\n{date}\n{}\n{}", scope(config, date), hash(&canonical));
    let day = hmac(secrets.access_key_secret.as_bytes(), &date[..8]);
    let region = hmac(&day, &config.region);
    let service = hmac(&region, "tos");
    let signing_key = hmac(&service, "request");
    hex::encode(hmac(&signing_key, &sign))
}

pub(super) fn headers(config: &StorageConfig, secrets: &StorageSecrets, key: &str, method: &str, date: &str) -> Headers {
    let mut headers = Headers::from([
        ("host".into(), super::host(config)),
        ("x-tos-date".into(), date.into()),
        ("x-tos-content-sha256".into(), UNSIGNED.into()),
    ]);
    if method == "PUT" {
        headers.insert("content-type".into(), "audio/mpeg".into());
        headers.insert("x-tos-acl".into(), "private".into());
    }
    if !secrets.security_token.is_empty() {
        headers.insert("x-tos-security-token".into(), secrets.security_token.clone());
    }
    let signed = headers.keys().cloned().collect::<Vec<_>>().join(";");
    let sig = signature(config, secrets, method, key, date, &Query::new(), &headers);
    headers.insert(
        "authorization".into(),
        format!(
            "TOS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={signed}, Signature={sig}",
            secrets.access_key_id,
            scope(config, date)
        ),
    );
    headers
}

pub(super) fn signed_url(config: &StorageConfig, secrets: &StorageSecrets, key: &str, date: &str, expires: u64) -> String {
    let mut params = Query::from([
        ("X-Tos-Algorithm".into(), "TOS4-HMAC-SHA256".into()),
        (
            "X-Tos-Credential".into(),
            format!("{}/{}", secrets.access_key_id, scope(config, date)),
        ),
        ("X-Tos-Date".into(), date.into()),
        ("X-Tos-Expires".into(), expires.to_string()),
        ("X-Tos-SignedHeaders".into(), "host".into()),
    ]);
    if !secrets.security_token.is_empty() {
        params.insert("X-Tos-Security-Token".into(), secrets.security_token.clone());
    }
    let headers = Headers::from([("host".into(), super::host(config))]);
    let sig = signature(config, secrets, "GET", key, date, &params, &headers);
    params.insert("X-Tos-Signature".into(), sig);
    format!("{}?{}", super::object_url(config, key), query(&params))
}
