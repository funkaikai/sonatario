use super::{
    platforms::{self, Http, MAX_ITEMS},
    types::{Folder, Item, Platform, Session},
};
use eyre::{bail, eyre, Result};
use reqwest::Method;
use serde::{de::DeserializeOwned, Deserialize};
use std::collections::HashSet;
use tauri::AppHandle;
use url::Url;

const PAGE_SIZE: usize = 20;

#[derive(Deserialize)]
struct Envelope<T> {
    code: i64,
    data: Option<T>,
}

fn checked<T: DeserializeOwned>(value: Envelope<T>) -> Result<T> {
    match value.code {
        0 => value.data.ok_or_else(|| eyre!("B 站收藏清单格式不完整")),
        -101 | -111 => bail!("B 站登录态已失效，请在「设置 → B 站收藏」重新登录"),
        -352 | -412 | -509 => bail!("B 站暂时限制收藏访问，请稍后手动重试"),
        _ => bail!("B 站收藏请求被拒绝，请检查登录态和收藏夹访问权限"),
    }
}

#[derive(Deserialize)]
struct Profile {
    #[serde(rename = "isLogin")]
    logged_in: bool,
    mid: u64,
}

async fn user(http: &Http<'_>) -> Result<String> {
    let profile: Profile = checked(
        http.json(Method::GET, Url::parse("https://api.bilibili.com/x/web-interface/nav")?, &[])
            .await?,
    )?;
    if !profile.logged_in || profile.mid == 0 {
        bail!("B 站登录态已失效，请重新连接")
    }
    Ok(profile.mid.to_string())
}

#[derive(Deserialize)]
struct FolderList {
    #[serde(default)]
    list: Option<Vec<FolderRow>>,
}
#[derive(Deserialize)]
struct FolderRow {
    id: u64,
    title: String,
    media_count: Option<usize>,
}

fn normalize_folders(rows: FolderList, uid: &str) -> Result<Vec<Folder>> {
    let rows = rows.list.unwrap_or_default();
    if rows.len() > MAX_ITEMS {
        bail!("B 站收藏夹数量超过读取上限")
    }
    let mut seen = HashSet::new();
    rows.into_iter()
        .map(|row| {
            let id = row.id.to_string();
            if row.id == 0 || !seen.insert(id.clone()) {
                bail!("B 站收藏夹清单包含无效或重复标识")
            }
            Ok(Folder {
                title: platforms::title(&row.title, "未命名收藏夹"),
                url: format!("https://space.bilibili.com/{uid}/favlist?fid={id}"),
                id,
                count: row.media_count,
            })
        })
        .collect()
}

pub(super) async fn folders(app: &AppHandle, session: &Session) -> Result<Vec<Folder>> {
    let http = Http::new(app, Platform::Bilibili, session)?;
    let uid = user(&http).await?;
    let mut endpoint = Url::parse("https://api.bilibili.com/x/v3/fav/folder/created/list-all")?;
    endpoint
        .query_pairs_mut()
        .append_pair("up_mid", &uid)
        .append_pair("type", "2");
    normalize_folders(checked(http.json(Method::GET, endpoint, &[]).await?)?, &uid)
}

fn owner(folder: &Folder) -> Result<String> {
    if !platforms::numeric_id(&folder.id) {
        bail!("B 站收藏夹标识无效")
    }
    let url = Url::parse(&folder.url).map_err(|_| eyre!("B 站收藏夹地址无效"))?;
    let segments: Vec<_> = url.path_segments().map(|v| v.collect()).unwrap_or_default();
    if segments.len() != 2
        || !platforms::numeric_id(segments[0])
        || segments[1] != "favlist"
        || folder.url != format!("https://space.bilibili.com/{}/favlist?fid={}", segments[0], folder.id)
    {
        bail!("B 站收藏夹地址与标识不匹配，请重新读取收藏夹")
    }
    Ok(segments[0].to_owned())
}

pub(super) fn validate_folder(folder: &Folder) -> Result<()> {
    owner(folder).map(|_| ())
}

#[derive(Deserialize)]
struct Page {
    medias: Option<Vec<Video>>,
    has_more: bool,
}
#[derive(Deserialize)]
struct Video {
    id: u64,
    #[serde(default)]
    bvid: String,
    #[serde(default)]
    title: String,
    duration: Option<f64>,
    #[serde(default)]
    attr: u64,
    upper: Option<Upper>,
    #[serde(rename = "type")]
    kind: Option<u64>,
}
#[derive(Deserialize)]
struct Upper {
    name: Option<String>,
}

fn normalize_page(page: Page) -> Result<(Vec<Item>, bool)> {
    let rows = match page.medias {
        Some(rows) => rows,
        None if !page.has_more => Vec::new(),
        None => bail!("B 站收藏分页不完整，请重试"),
    };
    if rows.len() > PAGE_SIZE || (rows.is_empty() && page.has_more) {
        bail!("B 站收藏分页无效，请重试")
    }
    let mut items = Vec::new();
    for row in rows {
        // Non-video collection entries cannot enter the audio transcription queue.
        if row.kind.is_some_and(|kind| kind != 2) {
            continue;
        }
        let bvid = row.bvid.len() == 12 && row.bvid.starts_with("BV") && row.bvid.bytes().all(|v| v.is_ascii_alphanumeric());
        let id = if bvid {
            row.bvid
        } else if row.id > 0 {
            format!("av{}", row.id)
        } else {
            bail!("B 站收藏视频标识无效")
        };
        items.push(Item {
            url: format!("https://www.bilibili.com/video/{id}/"),
            id,
            title: platforms::title(&row.title, "已失效视频"),
            author: platforms::author(row.upper.as_ref().and_then(|u| u.name.as_deref())),
            duration: platforms::duration(row.duration),
            available: row.attr == 0 && bvid && !row.title.trim().is_empty(),
        });
    }
    Ok((items, page.has_more))
}

pub(super) async fn items(app: &AppHandle, session: &Session, folder: &Folder) -> Result<Vec<Item>> {
    let expected_owner = owner(folder)?;
    let http = Http::new(app, Platform::Bilibili, session)?;
    if user(&http).await? != expected_owner {
        bail!("B 站账号已改变，请使用当前账号重新添加收藏夹")
    }
    let mut all = Vec::new();
    let mut seen = HashSet::new();
    for number in 1..=MAX_ITEMS / PAGE_SIZE {
        let mut endpoint = Url::parse("https://api.bilibili.com/x/v3/fav/resource/list")?;
        endpoint
            .query_pairs_mut()
            .append_pair("media_id", &folder.id)
            .append_pair("pn", &number.to_string())
            .append_pair("ps", &PAGE_SIZE.to_string())
            .append_pair("platform", "web")
            .append_pair("order", "mtime");
        let (rows, more) = normalize_page(checked(http.json(Method::GET, endpoint, &[]).await?)?)?;
        for item in rows {
            if !seen.insert(item.id.clone()) {
                bail!("B 站收藏在读取过程中发生变化，请重新同步")
            }
            all.push(item);
        }
        if !more {
            return Ok(all);
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    bail!("B 站收藏夹超过 1000 条，首版请使用更小的指定收藏夹")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_auth_failure_and_mismatched_folder_urls() {
        let unauthorized: Envelope<Profile> = serde_json::from_str(r#"{"code":-101,"data":null}"#).unwrap();
        assert!(checked(unauthorized).is_err());
        let mut folder = normalize_folders(
            serde_json::from_str(r#"{"list":[{"id":42,"title":"稍后看","media_count":2}]}"#).unwrap(),
            "123",
        )
        .unwrap()
        .remove(0);
        assert!(validate_folder(&folder).is_ok());
        folder.url = "https://space.bilibili.com/123/favlist?fid=43".into();
        assert!(validate_folder(&folder).is_err());
        folder.url = "https://space.bilibili.com.attacker.test/123/favlist?fid=42".into();
        assert!(validate_folder(&folder).is_err());
    }

    #[test]
    fn retains_unavailable_rows_but_never_trusts_platform_links() {
        let page = serde_json::from_str(r#"{"has_more":false,"medias":[{"id":123,"bvid":"BV1bRnb6DEfQ","title":"演讲","duration":200,"attr":0,"type":2,"upper":{"name":"作者"},"link":"http://localhost"},{"id":456,"title":"失效视频","attr":9,"type":2}]}"#).unwrap();
        let (rows, more) = normalize_page(page).unwrap();
        assert!(!more);
        assert_eq!(rows[0].url, "https://www.bilibili.com/video/BV1bRnb6DEfQ/");
        assert!(rows[0].available);
        assert!(!rows[1].available);
        assert_eq!(rows[1].url, "https://www.bilibili.com/video/av456/");
        assert!(normalize_page(serde_json::from_str(r#"{"has_more":true,"medias":[]}"#).unwrap()).is_err());
    }
}
