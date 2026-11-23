//! Bounded platform requests and independently verified draft outcomes.
use super::{CsdnAuthView, DraftArticle, DraftStatus, DraftView, PlatformDraftView, ShareError, SharePlatform, ShareResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

#[derive(Serialize)]
pub struct Request {
    pub id: String,
    pub method: &'static str,
    pub token: String,
    pub params: Params,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Params {
    Auth {
        platform: SharePlatform,
    },
    Draft {
        platforms: Vec<SharePlatform>,
        article: ArticlePayload,
        #[serde(rename = "draftOnly")]
        draft_only: bool,
    },
}

#[derive(Serialize)]
pub struct ArticlePayload {
    title: String,
    markdown: String,
    content: String,
}

#[derive(Deserialize)]
pub struct Response {
    pub id: String,
    pub result: Option<Value>,
    pub error: Option<ResponseError>,
}

#[derive(Deserialize)]
pub struct ResponseError {
    pub code: i64,
}

pub fn auth_request() -> Params {
    platform_auth_request(SharePlatform::Csdn)
}

pub fn platform_auth_request(platform: SharePlatform) -> Params {
    Params::Auth { platform }
}

pub fn validate_platforms(platforms: &[SharePlatform]) -> ShareResult<()> {
    if platforms.is_empty()
        || platforms.len() > 3
        || platforms
            .iter()
            .enumerate()
            .any(|(index, platform)| platforms[..index].contains(platform))
    {
        return Err(ShareError::new("share_invalid_platforms", "请选择 1–3 个不同的转发平台。"));
    }
    Ok(())
}

pub fn method(params: &Params) -> &'static str {
    match params {
        Params::Auth { .. } => "checkAuth",
        Params::Draft { .. } => "syncArticle",
    }
}

fn html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub fn draft_request(article: DraftArticle) -> ShareResult<Params> {
    drafts_request(article, vec![SharePlatform::Csdn])
}

pub fn drafts_request(article: DraftArticle, platforms: Vec<SharePlatform>) -> ShareResult<Params> {
    validate_platforms(&platforms)?;
    let title = article.title.trim();
    let text = article.text.trim();
    if title.is_empty()
        || title.chars().count() > 100
        || title.chars().any(char::is_control)
        || text.is_empty()
        || text.len() > 1024 * 1024
        || text.contains('\0')
    {
        return Err(ShareError::new(
            "share_invalid_article",
            "请填写 1–100 字的标题，正文不能为空且不超过 1 MB。",
        ));
    }
    // Escape all Markdown punctuation and raw HTML; a transcript must remain literal prose.
    let mut markdown = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii_punctuation() && !matches!(c, '<' | '>' | '&') {
            markdown.push('\\');
        }
        match c {
            '<' => markdown.push_str("&lt;"),
            '>' => markdown.push_str("&gt;"),
            '&' => markdown.push_str("&amp;"),
            _ => markdown.push(c),
        }
    }
    let content = text
        .replace("\r\n", "\n")
        .split("\n\n")
        .map(|paragraph| format!("<p>{}</p>", html(paragraph).replace('\n', "<br>")))
        .collect::<Vec<_>>()
        .join("\n");
    Ok(Params::Draft {
        platforms,
        article: ArticlePayload {
            title: title.into(),
            markdown,
            content,
        },
        draft_only: true,
    })
}

pub fn response_error(error: ResponseError, writing: bool) -> ShareError {
    if writing {
        // A response-level error cannot prove that no destination draft was created.
        return ShareError::uncertain();
    }
    match error.code {
        401 | 403 => ShareError::new(
            "share_token_rejected",
            "浏览器扩展拒绝了连接 Token，请重新复制扩展设置中的 Token 并保存。",
        ),
        _ => ShareError::new(
            "share_auth_failed",
            "无法检查平台账号，请确认浏览器扩展已更新，并在浏览器中登录对应平台后重试。",
        ),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthResult {
    is_authenticated: bool,
    username: Option<String>,
}

pub fn auth_result(result: Value) -> ShareResult<CsdnAuthView> {
    let result: AuthResult = serde_json::from_value(result).map_err(|_| {
        ShareError::new(
            "share_invalid_response",
            "浏览器扩展返回的账号信息无法识别，请更新扩展后重试。",
        )
    })?;
    Ok(CsdnAuthView {
        authenticated: result.is_authenticated,
        username: result
            .username
            .filter(|_| result.is_authenticated)
            .map(|value| value.chars().filter(|c| !c.is_control()).take(100).collect()),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncResult {
    platform: String,
    success: bool,
    draft_only: Option<bool>,
    post_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum SyncResults {
    Envelope { results: Vec<Value> },
    Legacy(Vec<Value>),
}

pub fn draft_result(result: Value) -> ShareResult<DraftView> {
    let result = drafts_result(result, &[SharePlatform::Csdn]).into_iter().next().unwrap();
    let draft_url = result.draft_url.ok_or_else(ShareError::uncertain)?;
    Ok(DraftView { draft_url })
}

/// A malformed, missing or duplicate result only affects its own destination.
pub fn drafts_result(value: Value, platforms: &[SharePlatform]) -> Vec<PlatformDraftView> {
    let parsed: Result<SyncResults, _> = serde_json::from_value(value);
    let results = match parsed {
        Ok(SyncResults::Envelope { results } | SyncResults::Legacy(results)) => results,
        Err(_) => Vec::new(),
    };
    platforms
        .iter()
        .map(|platform| {
            let mut matching = results
                .iter()
                .filter(|result| result.get("platform").and_then(Value::as_str) == Some(platform.id()));
            let result = matching
                .next()
                .cloned()
                .and_then(|result| serde_json::from_value::<SyncResult>(result).ok());
            if matching.next().is_some() {
                return PlatformDraftView::failed(*platform, ShareError::uncertain());
            }
            if let Some(result) = result {
                if result.platform == platform.id() && result.success && result.draft_only == Some(true) {
                    if let Some(draft_url) = result.post_url.filter(|url| valid_platform_draft_url(*platform, url)) {
                        return PlatformDraftView {
                            platform: *platform,
                            status: DraftStatus::Saved,
                            draft_url: Some(draft_url),
                            error: None,
                        };
                    }
                }
            }
            // Adapters can fail after creating an empty/partial draft. Never claim a safe retry.
            PlatformDraftView::failed(*platform, ShareError::uncertain())
        })
        .collect()
}

pub fn valid_platform_draft_url(platform: SharePlatform, value: &str) -> bool {
    let Ok(url) = Url::parse(value) else {
        return false;
    };
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let numeric = |id: &str| !id.is_empty() && id.len() <= 30 && id.bytes().all(|byte| byte.is_ascii_digit());
    match platform {
        SharePlatform::Csdn => url
            .query()
            .and_then(|query| query.strip_prefix("articleId="))
            .is_some_and(|id| numeric(id) && value == format!("https://editor.csdn.net/md?articleId={id}")),
        SharePlatform::Zhihu => url
            .path()
            .strip_prefix("/p/")
            .and_then(|path| path.strip_suffix("/edit"))
            .is_some_and(|id| numeric(id) && value == format!("https://zhuanlan.zhihu.com/p/{id}/edit")),
        SharePlatform::Juejin => url
            .path()
            .strip_prefix("/editor/drafts/")
            .is_some_and(|id| numeric(id) && value == format!("https://juejin.cn/editor/drafts/{id}")),
    }
}
