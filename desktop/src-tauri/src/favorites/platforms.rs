//! Read-only personal-library adapters. Credentials never leave the owning platform.
use super::{
    bilibili, douyin,
    types::{Folder, Item, Platform, Session},
    youtube,
};
use eyre::{bail, eyre, Result};
use reqwest::{header, Client, Method};
use serde::de::DeserializeOwned;
use std::time::Duration;
use tauri::AppHandle;
use url::Url;

pub(super) const MAX_ITEMS: usize = 1_000;
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

pub async fn folders(app: &AppHandle, platform: Platform, session: &Session) -> Result<Vec<Folder>> {
    tokio::time::timeout(Duration::from_secs(120), async {
        match platform {
            Platform::Bilibili => bilibili::folders(app, session).await,
            Platform::Youtube => youtube::folders(app, session).await,
            Platform::Douyin => douyin::folders(app, session).await,
        }
    })
    .await
    .map_err(|_| eyre!("收藏夹读取超时，请检查网络后重试"))?
}

pub async fn items(app: &AppHandle, platform: Platform, session: &Session, folder: &Folder) -> Result<Vec<Item>> {
    validate_folder(platform, folder)?;
    tokio::time::timeout(Duration::from_secs(120), async {
        match platform {
            Platform::Bilibili => bilibili::items(app, session, folder).await,
            Platform::Youtube => youtube::items(app, session, folder).await,
            Platform::Douyin => douyin::items(app, session, folder).await,
        }
    })
    .await
    .map_err(|_| eyre!("收藏清单同步超时，已保留上次清单，请稍后重试"))?
}

pub fn validate_folder(platform: Platform, folder: &Folder) -> Result<()> {
    if folder.title.trim().is_empty() || folder.title.len() > 2_000 {
        bail!("收藏夹名称无效，请重新读取收藏夹")
    }
    match platform {
        Platform::Bilibili => bilibili::validate_folder(folder),
        Platform::Youtube => youtube::validate_folder(folder),
        Platform::Douyin => douyin::validate_folder(folder),
    }
}

pub(super) fn numeric_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 20 && id.bytes().all(|v| v.is_ascii_digit()) && id.bytes().any(|v| v != b'0')
}

pub(super) fn title(value: &str, fallback: &str) -> String {
    let clean: String = value.chars().filter(|c| !c.is_control()).take(500).collect();
    if clean.trim().is_empty() {
        fallback.to_owned()
    } else {
        clean.trim().to_owned()
    }
}

pub(super) fn author(value: Option<&str>) -> Option<String> {
    value.filter(|v| !v.trim().is_empty()).map(|v| title(v, ""))
}

pub(super) fn duration(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v >= 0.0 && *v <= 7.0 * 24.0 * 3600.0)
}

pub(super) struct Http<'a> {
    client: Client,
    session: &'a Session,
    platform: Platform,
}

impl<'a> Http<'a> {
    pub fn new(app: &AppHandle, platform: Platform, session: &'a Session) -> Result<Self> {
        let proxy = crate::cmd::media_proxy::load(app)?.proxy_url()?;
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(20))
            .user_agent(USER_AGENT);
        if let Some(proxy) = proxy {
            builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|_| eyre!("收藏网络代理配置无效"))?);
        }
        Ok(Self {
            client: builder.build().map_err(|_| eyre!("无法创建收藏网络连接"))?,
            session,
            platform,
        })
    }

    pub async fn json<T: DeserializeOwned>(&self, method: Method, endpoint: Url, form: &[(&str, String)]) -> Result<T> {
        let body = self.bytes(method, endpoint, form).await?;
        serde_json::from_slice(&body).map_err(|_| eyre!("收藏平台未返回有效清单，可能需要重新登录或浏览器验证"))
    }

    pub async fn bytes(&self, method: Method, endpoint: Url, form: &[(&str, String)]) -> Result<Vec<u8>> {
        let (host, referer) = match self.platform {
            Platform::Bilibili => ("api.bilibili.com", "https://www.bilibili.com/"),
            Platform::Douyin => ("www.douyin.com", "https://www.douyin.com/"),
            Platform::Youtube => ("www.youtube.com", "https://www.youtube.com/"),
        };
        if endpoint.scheme() != "https"
            || endpoint.host_str() != Some(host)
            || endpoint.port().is_some()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.fragment().is_some()
        {
            bail!("收藏请求地址无效")
        }
        let cookie = cookie_header(&self.session.jar, &endpoint)?;
        let mut request = self
            .client
            .request(method, endpoint)
            .header(header::REFERER, referer)
            .header(header::COOKIE, cookie)
            .header(header::ACCEPT, "application/json, text/html");
        if !form.is_empty() {
            let mut encoded = url::form_urlencoded::Serializer::new(String::new());
            for (key, value) in form {
                encoded.append_pair(key, value);
            }
            request = request
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(encoded.finish());
        }
        let mut response = request
            .send()
            .await
            .map_err(|_| eyre!("无法连接收藏平台，请检查网络或网络代理"))?;
        match response.status().as_u16() {
            401 | 403 => bail!("收藏登录态已失效或平台要求验证，请在浏览器确认登录后重新连接"),
            412 | 429 => bail!("收藏平台暂时限制访问，请稍后手动重试"),
            200..=299 => {}
            _ => bail!("收藏平台请求失败，请稍后重试"),
        }
        if response.content_length().is_some_and(|size| size > MAX_RESPONSE as u64) {
            bail!("收藏清单超过读取上限")
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| eyre!("收藏清单读取中断，请重试"))? {
            if body.len() + chunk.len() > MAX_RESPONSE {
                bail!("收藏清单超过读取上限")
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }
}

struct Cookie<'a> {
    domain: &'a str,
    subdomains: bool,
    path: &'a str,
    secure: bool,
    expires: i64,
    name: &'a str,
    value: &'a str,
}

fn cookies(jar: &str) -> impl Iterator<Item = Cookie<'_>> {
    jar.lines().filter_map(|line| {
        let line = line.strip_prefix("#HttpOnly_").unwrap_or(line);
        if line.starts_with('#') || line.is_empty() {
            return None;
        }
        let parts: Vec<_> = line.split('\t').collect();
        if parts.len() != 7 || parts[4].parse::<i64>().is_err() {
            return None;
        }
        let cookie = Cookie {
            domain: parts[0],
            subdomains: parts[1] == "TRUE",
            path: parts[2],
            secure: parts[3] == "TRUE",
            expires: parts[4].parse().ok()?,
            name: parts[5],
            value: parts[6],
        };
        if cookie.name.is_empty()
            || cookie
                .name
                .bytes()
                .any(|v| v <= 0x20 || v >= 0x7f || b"()<>@,;:\\\"/[]?={}".contains(&v))
            || cookie.value.bytes().any(|v| v < 0x21 || v == 0x7f || v == b';')
        {
            return None;
        }
        if cookie.expires != 0 && cookie.expires <= chrono::Utc::now().timestamp() {
            return None;
        }
        Some(cookie)
    })
}

fn cookie_header(jar: &str, target: &Url) -> Result<header::HeaderValue> {
    let host = target.host_str().ok_or_else(|| eyre!("收藏请求地址无效"))?;
    let mut matching: Vec<_> = cookies(jar)
        .filter(|cookie| {
            let domain = cookie.domain.trim_start_matches('.');
            let domain_match =
                host == domain || (cookie.subdomains && host.strip_suffix(domain).is_some_and(|prefix| prefix.ends_with('.')));
            let path = if cookie.path.is_empty() { "/" } else { cookie.path };
            let path_match = target.path() == path
                || (target.path().starts_with(path)
                    && (path.ends_with('/') || target.path().as_bytes().get(path.len()) == Some(&b'/')));
            domain_match && path_match && (!cookie.secure || target.scheme() == "https")
        })
        .collect();
    matching.sort_by_key(|c| std::cmp::Reverse(c.path.len()));
    let value = matching
        .into_iter()
        .map(|c| format!("{}={}", c.name, c.value))
        .collect::<Vec<_>>()
        .join("; ");
    if value.is_empty() || value.len() > 128 * 1024 {
        bail!("收藏登录态已过期或无效，请重新连接平台")
    }
    let mut header = header::HeaderValue::from_str(&value).map_err(|_| eyre!("收藏登录态格式无效"))?;
    header.set_sensitive(true);
    Ok(header)
}

pub(super) fn youtube_jar(session: &Session) -> Result<String> {
    let mut jar = String::from("# Netscape HTTP Cookie File\n");
    let mut count = 0;
    for cookie in cookies(&session.jar).filter(|c| {
        matches!(
            c.domain.trim_start_matches('.'),
            "youtube.com" | "www.youtube.com" | "m.youtube.com"
        )
    }) {
        jar.push_str(&format!(
            "{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
            cookie.domain,
            if cookie.subdomains { "TRUE" } else { "FALSE" },
            cookie.path,
            if cookie.secure { "TRUE" } else { "FALSE" },
            cookie.expires,
            cookie.name,
            cookie.value
        ));
        count += 1;
    }
    if count == 0 {
        bail!("YouTube 登录态已过期或无效，请重新连接")
    }
    Ok(jar)
}

#[cfg(test)]
#[path = "platforms_tests.rs"]
mod tests;
