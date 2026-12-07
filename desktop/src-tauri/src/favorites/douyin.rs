//! Read the current user's collection through the official Douyin CLI.
use super::{
    douyin_cli::{Cli, ACCESS},
    platforms::{self, MAX_ITEMS},
    types::{Folder, Item, Session},
};
use eyre::{bail, eyre, Result};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use tauri::AppHandle;
use url::Url;

const FOLDER_URL: &str = "https://www.douyin.com/user/self?showTab=collection";
const PAGE_SIZE: usize = 30;

pub(super) fn validate_folder(folder: &Folder) -> Result<()> {
    if folder.id != "collection" || folder.url != FOLDER_URL {
        bail!("抖音仅支持本账号的默认收藏，请重新读取收藏夹。")
    }
    Ok(())
}

pub(super) async fn folders(app: &AppHandle, session: &Session) -> Result<Vec<Folder>> {
    let _access = ACCESS.lock().await;
    let cli = Cli::new(app)?;
    cli.verify(&session.account_key).await?;
    Ok(vec![Folder {
        id: "collection".into(),
        title: "我的抖音收藏".into(),
        url: FOLDER_URL.into(),
        count: None,
    }])
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Page {
    items: Option<Vec<Row>>,
    item_ids: Option<Vec<Value>>,
    has_more: Value,
    cursor: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Row {
    item_info: ItemInfo,
    related_user_info: Option<BTreeMap<String, RelatedUser>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct ItemInfo {
    base_info: BaseInfo,
    share_info: Option<ShareInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct BaseInfo {
    id: Value,
    item_title: Option<String>,
    desc: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct ShareInfo {
    url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RelatedUser {
    base_info: Option<UserInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct UserInfo {
    nickname: Option<String>,
}

fn number(value: &Value) -> Option<u64> {
    match value {
        Value::String(s) if !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()) => s.parse().ok(),
        _ => value.as_u64(),
    }
}

fn id(value: &Value) -> Result<String> {
    number(value)
        .filter(|n| *n > 0)
        .map(|n| n.to_string())
        .ok_or_else(|| eyre!("抖音收藏中的作品标识无效。"))
}

fn more(value: &Value) -> Result<bool> {
    match (value.as_bool(), number(value), value.as_str()) {
        (Some(b), _, _) => Ok(b),
        (_, Some(1), _) | (_, _, Some("true")) => Ok(true),
        (_, Some(0), _) | (_, _, Some("false")) => Ok(false),
        _ => bail!("抖音收藏未返回有效的分页状态。"),
    }
}

fn item_url(id: &str, share: Option<&str>) -> String {
    let note = share.and_then(|s| Url::parse(s).ok()).is_some_and(|u| {
        u.host_str().is_some_and(|h| {
            h == "douyin.com" || h.ends_with(".douyin.com") || h == "iesdouyin.com" || h.ends_with(".iesdouyin.com")
        }) && matches!(u.path().trim_matches('/').split('/').collect::<Vec<_>>().as_slice(),
                ["note", key] | ["share", "note", key] if *key == id)
    });
    let kind = if note { "note" } else { "video" };
    format!("https://www.douyin.com/{kind}/{id}")
}

fn normalize(row: Row) -> Result<Item> {
    let info = row.item_info;
    let id = id(&info.base_info.id)?;
    let title = info
        .base_info
        .item_title
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or(info.base_info.desc.as_deref())
        .unwrap_or("");
    let author = row
        .related_user_info
        .as_ref()
        .filter(|users| users.len() == 1)
        .and_then(|users| users.values().next()?.base_info.as_ref()?.nickname.as_deref());
    Ok(Item {
        url: item_url(&id, info.share_info.as_ref().and_then(|s| s.url.as_deref())),
        id,
        title: platforms::title(title, "未命名作品"),
        author: platforms::author(author),
        available: true,
        duration: None,
    })
}

fn normalize_page(data: Value, before: Option<u64>) -> Result<(Vec<Item>, Option<u64>)> {
    let page: Page = serde_json::from_value(data).map_err(|_| eyre!("抖音收藏返回的清单格式不完整。"))?;
    if page.items.is_none() && page.item_ids.is_none() {
        bail!("抖音未返回作品清单。")
    }
    let rows = page.items.unwrap_or_default();
    let ids = page.item_ids.unwrap_or_default();
    if rows.len() > PAGE_SIZE || ids.len() > PAGE_SIZE {
        bail!("抖音收藏返回的条数超过分页上限。")
    }
    let mut output = Vec::new();
    let mut detailed_ids = HashSet::new();
    for row in rows {
        let item = normalize(row)?;
        if !detailed_ids.insert(item.id.clone()) {
            bail!("抖音收藏含有重复的作品标识。")
        }
        output.push(item);
    }
    // The platform can expose an ID without returning the filtered work's details.
    let mut listed_ids = HashSet::new();
    for raw_id in ids {
        let key = id(&raw_id)?;
        if !listed_ids.insert(key.clone()) {
            bail!("抖音收藏含有重复的作品标识。")
        }
        if !detailed_ids.contains(&key) {
            output.push(Item {
                url: item_url(&key, None),
                id: key,
                title: "暂不可查看的作品".into(),
                author: None,
                duration: None,
                available: false,
            });
        }
    }
    if output.len() > PAGE_SIZE {
        bail!("抖音收藏返回的条数超过分页上限。")
    }
    let cursor = if more(&page.has_more)? {
        let next = page
            .cursor
            .as_ref()
            .and_then(number)
            .filter(|n| *n > 0 && *n <= i64::MAX as u64 && before.is_none_or(|last| *n < last))
            .ok_or_else(|| eyre!("抖音收藏的翻页时间无效，请重新同步。"))?;
        Some(next)
    } else {
        None
    };
    Ok((output, cursor))
}

pub(super) async fn items(app: &AppHandle, session: &Session, folder: &Folder) -> Result<Vec<Item>> {
    validate_folder(folder)?;
    let _access = ACCESS.lock().await;
    let cli = Cli::new(app)?;
    read_collection(&cli, &session.account_key).await
}

pub(super) async fn read_collection(cli: &Cli, expected: &str) -> Result<Vec<Item>> {
    cli.verify(expected).await?;
    let count = PAGE_SIZE.to_string();
    let mut before: Option<u64> = None;
    let mut seen = HashSet::new();
    let mut all = Vec::new();
    for _ in 0..=MAX_ITEMS {
        let mut args = vec!["user", "favorites", "--count", count.as_str()];
        let timestamp = before.map(|n| n.to_string());
        if let Some(ts) = timestamp.as_deref() {
            args.extend(["--max-time", ts]);
        }
        let (rows, next) = normalize_page(cli.run(&args).await?, before)?;
        for item in rows {
            if !seen.insert(item.id.clone()) {
                bail!("抖音收藏在翻页过程中发生变化，请重新同步。")
            }
            all.push(item);
        }
        if all.len() > MAX_ITEMS {
            bail!("抖音收藏超过 1000 条，已保留上次清单。")
        }
        if next.is_none() {
            cli.verify(expected).await?;
            return Ok(all);
        }
        before = next;
    }
    bail!("抖音收藏翻页次数超过上限，请稍后重试。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preserves_ids_and_microseconds_and_recognizes_note_links() {
        let data = json!({
            "HasMore": "1", "Cursor": "1770013021000234",
            "Items": [{"ItemInfo": {
                "BaseInfo":{"Id": 7634098765432109876_u64, "ItemTitle": "", "Desc":"文章"},
                "ShareInfo":{"Url":"https://www.iesdouyin.com/share/note/7634098765432109876/?x=1"}
            }, "RelatedUserInfo":{"abc":{"BaseInfo":{"Nickname":"作者"}}}}],
            "ItemIds":["7634098765432109876","7634098765432109877"]
        });
        let (items, cursor) = normalize_page(data, None).unwrap();
        assert_eq!(cursor, Some(1770013021000234));
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].url, "https://www.douyin.com/note/7634098765432109876");
        assert_eq!(items[0].title, "文章");
        assert_eq!(items[0].author.as_deref(), Some("作者"));
        assert!(!items[1].available);
    }

    #[test]
    fn filtered_empty_intermediate_page_continues_and_final_empty_page_finishes() {
        assert_eq!(
            normalize_page(json!({"Items":[],"HasMore":true,"Cursor":11}), Some(12))
                .unwrap()
                .1,
            Some(11)
        );
        assert_eq!(normalize_page(json!({"Items":[],"HasMore":"false"}), None).unwrap().1, None);
    }

    #[test]
    fn rejects_incomplete_pages_without_replacing_the_previous_snapshot() {
        for page in [
            json!({"Items":[]}),
            json!({"HasMore":false}),
            json!({"Items":[],"HasMore":true,"Cursor":12}),
            json!({"Items":[],"HasMore":true,"Cursor":0}),
            json!({"Items":[],"HasMore":true}),
            json!({"ItemIds":[1,1],"HasMore":false}),
            json!({"ItemIds":[1.5],"HasMore":false}),
        ] {
            assert!(normalize_page(page.clone(), Some(12)).is_err(), "{page}");
        }
        assert_eq!(
            item_url("12", Some("https://example.com/note/12")),
            "https://www.douyin.com/video/12"
        );
    }
}
