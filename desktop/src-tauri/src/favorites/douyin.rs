//! Experimental: authenticated web favorites, without signing or bypassing platform checks.
use super::{
    platforms::{self, Http, MAX_ITEMS},
    types::{Folder, Item, Platform, Session},
};
use eyre::{bail, Result};
use reqwest::Method;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;
use tauri::AppHandle;
use url::Url;

const ENDPOINT: &str = "https://www.douyin.com/aweme/v1/web/aweme/listcollection/?aid=6383";
const FOLDER_URL: &str = "https://www.douyin.com/user/self?showTab=collection";
const PAGE_SIZE: usize = 20;

fn folder() -> Folder {
    Folder {
        id: "collection".into(),
        title: "我的收藏（实验性）".into(),
        url: FOLDER_URL.into(),
        count: None,
    }
}

pub(super) fn validate_folder(folder: &Folder) -> Result<()> {
    if folder.id != "collection" || folder.url != FOLDER_URL {
        bail!("抖音首版仅支持本账号的默认收藏，请重新连接平台")
    }
    Ok(())
}

#[derive(Deserialize)]
struct Page {
    status_code: i64,
    aweme_list: Option<Vec<Aweme>>,
    cursor: Value,
    has_more: Value,
}

#[derive(Deserialize)]
struct Aweme {
    aweme_id: Value,
    #[serde(default)]
    desc: String,
    duration: Option<f64>,
    author: Option<Author>,
    video: Option<Value>,
    #[serde(default)]
    is_delete: Value,
}
#[derive(Deserialize)]
struct Author {
    nickname: Option<String>,
}

#[derive(Deserialize)]
struct Profile {
    status_code: i64,
    user: Option<ProfileUser>,
}

#[derive(Deserialize)]
struct ProfileUser {
    uid: Value,
}

fn authenticated(profile: Profile) -> Result<()> {
    if profile.status_code != 0 || profile.user.and_then(|user| scalar(&user.uid)).is_none() {
        bail!("抖音未确认已登录，请在浏览器确认登录后重新连接；实验性接入暂不处理安全验证")
    }
    Ok(())
}

async fn check_session(http: &Http<'_>) -> Result<()> {
    authenticated(
        http.json(
            Method::GET,
            Url::parse("https://www.douyin.com/aweme/v1/web/user/profile/self/?aid=6383")?,
            &[],
        )
        .await?,
    )
}

fn more(value: &Value) -> Option<bool> {
    match value {
        Value::Bool(value) => Some(*value),
        Value::Number(value) => match value.as_u64()? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        },
        Value::String(value) => match value.as_str() {
            "0" | "false" => Some(false),
            "1" | "true" => Some(true),
            _ => None,
        },
        _ => None,
    }
}

fn scalar(value: &Value) -> Option<String> {
    let id = match value {
        Value::String(id) => id.clone(),
        Value::Number(id) => id.as_u64()?.to_string(),
        _ => return None,
    };
    platforms::numeric_id(&id).then_some(id)
}

fn normalize(page: Page) -> Result<(Vec<Item>, Option<String>)> {
    if page.status_code != 0 {
        bail!("抖音拒绝读取收藏，登录态可能过期或需要浏览器安全验证；实验性接入暂不处理该验证")
    }
    let Some(has_more) = more(&page.has_more) else {
        bail!("抖音收藏分页格式不完整，请稍后重试")
    };
    let Some(rows) = page.aweme_list else {
        bail!("抖音未返回收藏清单，可能需要重新登录或浏览器验证")
    };
    if rows.len() > PAGE_SIZE || (has_more && rows.is_empty()) {
        bail!("抖音收藏分页无效，请重新同步")
    }
    let next = if has_more {
        Some(scalar(&page.cursor).ok_or_else(|| eyre::eyre!("抖音收藏分页游标无效"))?)
    } else {
        None
    };
    let mut items = Vec::new();
    for row in rows {
        // Image posts and other non-video favorites are not transcription inputs.
        if row.video.is_none() {
            continue;
        }
        let Some(id) = scalar(&row.aweme_id) else {
            bail!("抖音收藏视频标识无效，请重新同步")
        };
        let available = more(&row.is_delete) != Some(true) && !row.desc.trim().is_empty();
        items.push(Item {
            url: format!("https://www.douyin.com/video/{id}"),
            id,
            title: platforms::title(&row.desc, "已失效视频"),
            author: platforms::author(row.author.as_ref().and_then(|a| a.nickname.as_deref())),
            duration: platforms::duration(row.duration.map(|v| v / 1000.0)),
            available,
        });
    }
    Ok((items, next))
}

async fn page(http: &Http<'_>, cursor: &str) -> Result<(Vec<Item>, Option<String>)> {
    normalize(
        http.json(
            Method::POST,
            Url::parse(ENDPOINT)?,
            &[("count", PAGE_SIZE.to_string()), ("cursor", cursor.to_owned())],
        )
        .await?,
    )
}

pub(super) async fn folders(app: &AppHandle, session: &Session) -> Result<Vec<Folder>> {
    let http = Http::new(app, Platform::Douyin, session)?;
    // Validate the session before advertising a connected personal library.
    check_session(&http).await?;
    page(&http, "0").await?;
    Ok(vec![folder()])
}

pub(super) async fn items(app: &AppHandle, session: &Session, folder: &Folder) -> Result<Vec<Item>> {
    validate_folder(folder)?;
    let http = Http::new(app, Platform::Douyin, session)?;
    check_session(&http).await?;
    let mut cursor = "0".to_string();
    let mut cursors = HashSet::from([cursor.clone()]);
    let mut ids = HashSet::new();
    let mut all = Vec::new();
    for _ in 0..MAX_ITEMS / PAGE_SIZE {
        let (items, next) = page(&http, &cursor).await?;
        for item in items {
            if !ids.insert(item.id.clone()) {
                bail!("抖音收藏在读取过程中发生变化，请重新同步")
            }
            all.push(item);
        }
        match next {
            None => return Ok(all),
            Some(next) if cursors.insert(next.clone()) => cursor = next,
            _ => bail!("抖音收藏分页停止推进，请稍后重新同步"),
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
    bail!("抖音收藏超过 1000 条，实验性接入暂不支持完整读取该收藏夹")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_videos_and_skips_image_posts_without_guessing_favorite_times() {
        let page: Page = serde_json::from_str(r#"{"status_code":0,"has_more":1,"cursor":123,"aweme_list":[{"aweme_id":"1234567890123456789","desc":"演讲","duration":12345,"create_time":123,"author":{"nickname":"作者"},"video":{"play_addr":{"url_list":["http://localhost"]}}},{"aweme_id":"2345678901234567890","desc":"图片"}]}"#).unwrap();
        let (items, next) = normalize(page).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].duration, Some(12.345));
        assert_eq!(items[0].url, "https://www.douyin.com/video/1234567890123456789");
        assert_eq!(next.as_deref(), Some("123"));
    }

    #[test]
    fn rejects_platform_challenges_and_missing_pages_instead_of_empty_success() {
        assert!(authenticated(serde_json::from_str(r#"{"status_code":0,"user":{"uid":"12345"}}"#).unwrap()).is_ok());
        assert!(authenticated(serde_json::from_str(r#"{"status_code":0,"user":{"uid":"0"}}"#).unwrap()).is_err());
        assert!(authenticated(serde_json::from_str(r#"{"status_code":0}"#).unwrap()).is_err());
        let challenged: Page = serde_json::from_str(r#"{"status_code":8,"has_more":false,"cursor":0,"aweme_list":[]}"#).unwrap();
        assert!(normalize(challenged).is_err());
        let missing: Page = serde_json::from_str(r#"{"status_code":0,"has_more":false,"cursor":0}"#).unwrap();
        assert!(normalize(missing).is_err());
        let stalled: Page = serde_json::from_str(r#"{"status_code":0,"has_more":true,"cursor":0,"aweme_list":[]}"#).unwrap();
        assert!(normalize(stalled).is_err());
        assert!(validate_folder(&folder()).is_ok());
    }
}
