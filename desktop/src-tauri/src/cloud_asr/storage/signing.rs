use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub(super) type Headers = BTreeMap<String, String>;
pub(super) type Query = BTreeMap<String, String>;
pub(super) const UNSIGNED: &str = "UNSIGNED-PAYLOAD";

pub(super) fn hash(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}

pub(super) fn hmac(key: &[u8], value: &str) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC-SHA256 accepts any key length");
    mac.update(value.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

pub(super) fn encode(value: &str, keep_slashes: bool) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) || (keep_slashes && byte == b'/') {
            encoded.push(byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

pub(super) fn query(params: &Query) -> String {
    let mut encoded: Vec<_> = params
        .iter()
        .map(|(key, value)| (encode(key, false), encode(value, false)))
        .collect();
    encoded.sort();
    encoded
        .into_iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect::<Vec<_>>()
        .join("&")
}

pub(super) fn canonical_headers(headers: &Headers) -> String {
    headers
        .iter()
        .map(|(key, value)| format!("{key}:{}\n", value.trim()))
        .collect()
}
