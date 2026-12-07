//! Account-scoped favorites snapshots. Synchronization never downloads media.
use super::{auth, platforms, storage, types::*};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};
use tauri::AppHandle;

const FILE: &str = "catalog.json";
const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_SOURCES: usize = 60;
const MAX_SELECTED: usize = 20;
const MAX_ITEMS: usize = 1000;
const PLATFORMS: [Platform; 3] = [Platform::Bilibili, Platform::Youtube, Platform::Douyin];
static FILE_LOCK: Mutex<()> = Mutex::new(());
static SYNC_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Storage,
    Auth,
    ChangedAccount,
    Selection,
    Source,
    Items,
    Sync,
}

impl Error {
    pub fn code(self) -> &'static str {
        match self {
            Self::Storage => "favorites_storage_error",
            Self::Auth => "favorites_auth_required",
            Self::ChangedAccount => "favorites_account_changed",
            Self::Selection => "favorites_selection_invalid",
            Self::Source => "favorites_source_invalid",
            Self::Items => "favorites_items_invalid",
            Self::Sync => "favorites_sync_failed",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::Storage => "无法读取或保存本机收藏清单，请重试；已有转录不受影响。",
            Self::Auth => "请在设置中打开对应平台的收藏菜单，连接本人账号。",
            Self::ChangedAccount => "账号已退出或切换，本次结果未保存，请重新同步。",
            Self::Selection => "收藏范围无效或已变化；最多启用 20 个来源，请刷新后重新选择。",
            Self::Source => "收藏来源不存在或不属于当前账号，请刷新清单。",
            Self::Items => "所选收藏条目已变化，请刷新清单后重试。",
            Self::Sync => "收藏读取失败，旧清单已保留；请检查网络或重新连接账号后重试。",
        }
    }
}

type Result<T> = std::result::Result<T, Error>;

fn source_id(platform: Platform, account: &str, folder: &str) -> String {
    let mut hash = Sha256::new();
    for part in [platform.key(), account, folder] {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    format!("favorites:{}:{:x}", platform.key(), hash.finalize())
}

fn bounded(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}

fn valid_item(platform: Platform, item: &Item) -> bool {
    if !bounded(&item.id, 256)
        || !bounded(&item.title, 4096)
        || item.url.len() > 4096
        || item.author.as_ref().is_some_and(|author| author.len() > 2048)
        || item.duration.is_some_and(|value| !value.is_finite() || value < 0.0)
    {
        return false;
    }
    let Ok(url) = url::Url::parse(&item.url) else {
        return false;
    };
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match platform {
        Platform::Bilibili => {
            matches!(url.host_str(), Some("www.bilibili.com" | "bilibili.com")) && url.path().starts_with("/video/")
        }
        Platform::Youtube => {
            matches!(url.host_str(), Some("www.youtube.com" | "youtube.com"))
                && url.path() == "/watch"
                && url.query_pairs().any(|(key, value)| key == "v" && !value.is_empty())
        }
        Platform::Douyin => {
            let id = url
                .path()
                .strip_prefix("/video/")
                .or_else(|| url.path().strip_prefix("/note/"));
            matches!(url.host_str(), Some("www.douyin.com" | "douyin.com"))
                && id.is_some_and(|id| id == item.id && platforms::numeric_id(id))
        }
    }
}

fn read(app: &AppHandle) -> Result<Catalog> {
    let Some(bytes) = storage::read(app, FILE).map_err(|_| Error::Storage)? else {
        return Ok(Catalog::default());
    };
    if bytes.len() > MAX_BYTES {
        return Err(Error::Storage);
    }
    let catalog: Catalog = serde_json::from_slice(&bytes).map_err(|_| Error::Storage)?;
    if catalog.sources.len() > MAX_SOURCES {
        return Err(Error::Storage);
    }
    let mut ids = HashSet::new();
    for source in &catalog.sources {
        if !bounded(&source.account_key, 256)
            || source.id != source_id(source.platform, &source.account_key, &source.folder.id)
            || !ids.insert(&source.id)
            || source.items.len() > MAX_ITEMS
            || platforms::validate_folder(source.platform, &source.folder).is_err()
            || !bounded(&source.folder.title, 4096)
            || source.items.iter().any(|item| !valid_item(source.platform, &item.media))
        {
            return Err(Error::Storage);
        }
    }
    Ok(catalog)
}

fn write(app: &AppHandle, catalog: &Catalog) -> Result<()> {
    let bytes = serde_json::to_vec(catalog).map_err(|_| Error::Storage)?;
    if bytes.len() > MAX_BYTES {
        return Err(Error::Storage);
    }
    storage::write(app, FILE, &bytes).map_err(|_| Error::Storage)
}

fn statuses(app: &AppHandle) -> Result<Vec<AuthStatus>> {
    PLATFORMS
        .into_iter()
        .map(|platform| {
            Ok(auth::status(app, platform).unwrap_or(AuthStatus {
                platform,
                connected: false,
                account_key: None,
            }))
        })
        .collect()
}

fn visible(catalog: &Catalog, statuses: &[AuthStatus]) -> Catalog {
    Catalog {
        sources: catalog
            .sources
            .iter()
            .filter(|source| {
                statuses.iter().any(|status| {
                    status.platform == source.platform
                        && status.connected
                        && status.account_key.as_deref() == Some(source.account_key.as_str())
                })
            })
            .cloned()
            .collect(),
    }
}

fn disable_other_accounts(catalog: &mut Catalog, accounts: &[AuthStatus]) -> bool {
    let mut changed = false;
    for source in &mut catalog.sources {
        let current = accounts.iter().any(|status| {
            status.platform == source.platform
                && status.connected
                && status.account_key.as_deref() == Some(source.account_key.as_str())
        });
        if source.enabled && !current {
            source.enabled = false;
            changed = true;
        }
    }
    changed
}

fn verify_account(app: &AppHandle, platform: Platform, expected: &str) -> Result<()> {
    let status = auth::status(app, platform).map_err(|_| Error::Auth)?;
    if status.connected && status.account_key.as_deref() == Some(expected) {
        Ok(())
    } else {
        Err(Error::ChangedAccount)
    }
}

pub fn load(app: &AppHandle) -> Result<Catalog> {
    let _guard = FILE_LOCK.lock().map_err(|_| Error::Storage)?;
    let accounts = statuses(app)?;
    let mut catalog = read(app)?;
    if disable_other_accounts(&mut catalog, &accounts) {
        write(app, &catalog)?;
    }
    Ok(visible(&catalog, &accounts))
}

/// Disable old-account sources without exposing their metadata to a new account.
pub fn account_changed(app: &AppHandle, platform: Platform, account: Option<&str>) -> Result<()> {
    let _guard = FILE_LOCK.lock().map_err(|_| Error::Storage)?;
    let mut catalog = read(app)?;
    for source in &mut catalog.sources {
        if source.platform == platform && account != Some(source.account_key.as_str()) {
            source.enabled = false;
        }
    }
    write(app, &catalog)
}

fn select(catalog: &mut Catalog, platform: Platform, account: &str, folders: Vec<Folder>, selected: &[String]) -> Result<()> {
    let selected: HashSet<_> = selected.iter().map(String::as_str).collect();
    if selected.len() > MAX_SELECTED || selected.iter().any(|id| !folders.iter().any(|folder| folder.id == *id)) {
        return Err(Error::Selection);
    }
    let other_enabled = catalog
        .sources
        .iter()
        .filter(|source| source.enabled && source.platform != platform)
        .count();
    if other_enabled + selected.len() > MAX_SELECTED {
        return Err(Error::Selection);
    }
    for source in &mut catalog.sources {
        if source.platform == platform {
            source.enabled = false;
        }
    }
    for folder in folders.into_iter().filter(|folder| selected.contains(folder.id.as_str())) {
        let id = source_id(platform, account, &folder.id);
        if let Some(source) = catalog.sources.iter_mut().find(|source| source.id == id) {
            source.enabled = true;
            source.folder = folder;
        } else {
            catalog.sources.push(Source {
                id,
                platform,
                account_key: account.to_owned(),
                folder,
                enabled: true,
                synced_at: None,
                error: None,
                items: Vec::new(),
            });
        }
    }
    while catalog.sources.len() > MAX_SOURCES {
        let index = catalog
            .sources
            .iter()
            .position(|source| !source.enabled)
            .ok_or(Error::Selection)?;
        catalog.sources.remove(index);
    }
    Ok(())
}

pub async fn select_sources(app: &AppHandle, platform: Platform, folder_ids: Vec<String>, expected_account_key: Option<&str>) -> Result<Catalog> {
    if folder_ids.len() > MAX_SELECTED || folder_ids.iter().any(|id| !bounded(id, 256)) {
        return Err(Error::Selection);
    }
    let _sync = SYNC_LOCK.lock().await;
    let session = auth::session(app, platform).map_err(|_| Error::Auth)?;
    if expected_account_key.is_some_and(|expected| expected != session.account_key) {
        return Err(Error::ChangedAccount);
    }
    let folders = platforms::folders(app, platform, &session).await.map_err(|_| Error::Sync)?;
    if folders.len() > MAX_ITEMS
        || folders.iter().any(|folder| {
            platforms::validate_folder(platform, folder).is_err() || !bounded(&folder.id, 256) || !bounded(&folder.title, 4096)
        })
    {
        return Err(Error::Selection);
    }
    let _guard = FILE_LOCK.lock().map_err(|_| Error::Storage)?;
    verify_account(app, platform, &session.account_key)?;
    let mut catalog = read(app)?;
    disable_other_accounts(&mut catalog, &statuses(app)?);
    select(&mut catalog, platform, &session.account_key, folders, &folder_ids)?;
    write(app, &catalog)?;
    Ok(visible(&catalog, &statuses(app)?))
}

fn apply_sync(source: &mut Source, items: std::result::Result<Vec<Item>, ()>, now: String) -> Result<()> {
    let items = match items {
        Ok(items) if items.len() <= MAX_ITEMS && items.iter().all(|item| valid_item(source.platform, item)) => items,
        _ => {
            source.error = Some(Error::Sync.message().to_owned());
            return Ok(());
        }
    };
    let baseline = source.synced_at.is_none();
    let previous: HashMap<_, _> = source.items.iter().map(|item| (item.media.id.as_str(), item)).collect();
    let mut seen = HashSet::new();
    let merged = items
        .into_iter()
        .filter(|item| seen.insert(item.id.clone()))
        .map(|media| {
            let old = previous.get(media.id.as_str());
            CatalogItem {
                is_new: old.map_or(!baseline, |item| item.is_new),
                state: old.map_or(ItemState::Pending, |item| item.state),
                media,
            }
        })
        .collect();
    source.items = merged;
    source.synced_at = Some(now);
    source.error = None;
    Ok(())
}

pub async fn sync(app: &AppHandle, source_id: Option<String>) -> Result<Catalog> {
    let _sync = SYNC_LOCK.lock().await;
    let sources = {
        let catalog = load(app)?;
        if let Some(id) = source_id.as_deref() {
            vec![catalog
                .sources
                .into_iter()
                .find(|source| source.id == id && source.enabled)
                .ok_or(Error::Source)?]
        } else {
            catalog.sources.into_iter().filter(|source| source.enabled).collect()
        }
    };
    for source in sources.into_iter().take(MAX_SELECTED) {
        let session = auth::session(app, source.platform).map_err(|_| Error::Auth)?;
        if session.account_key != source.account_key {
            return Err(Error::ChangedAccount);
        }
        let result = platforms::items(app, source.platform, &session, &source.folder).await;
        // Only the CLI adapter exposes sanitized, actionable errors. Keep other adapters' private details native.
        let reason = if source.platform == Platform::Douyin {
            result.as_ref().err().map(|error| error.to_string())
        } else {
            None
        };
        let _guard = FILE_LOCK.lock().map_err(|_| Error::Storage)?;
        verify_account(app, source.platform, &source.account_key)?;
        let mut catalog = read(app)?;
        // Item state can change during the network request; merge into the latest snapshot.
        if let Some(current) = catalog
            .sources
            .iter_mut()
            .find(|current| current.id == source.id && current.enabled)
        {
            apply_sync(current, result.map_err(|_| ()), chrono::Utc::now().to_rfc3339())?;
            if let Some(reason) = reason {
                current.error = Some(reason);
            }
            write(app, &catalog)?;
        }
    }
    load(app)
}

fn set_state(catalog: &mut Catalog, id: &str, item_ids: &[String], state: ItemState) -> Result<()> {
    if item_ids.is_empty() || item_ids.len() > MAX_ITEMS {
        return Err(Error::Items);
    }
    let source = catalog
        .sources
        .iter_mut()
        .find(|source| source.id == id)
        .ok_or(Error::Source)?;
    let ids: HashSet<_> = item_ids.iter().map(String::as_str).collect();
    if ids.iter().any(|id| !source.items.iter().any(|item| item.media.id == *id)) {
        return Err(Error::Items);
    }
    for item in source.items.iter_mut().filter(|item| ids.contains(item.media.id.as_str())) {
        item.state = state;
        if state != ItemState::Pending {
            item.is_new = false;
        }
    }
    Ok(())
}

pub fn set_item_state(app: &AppHandle, id: String, item_ids: Vec<String>, state: ItemState) -> Result<Catalog> {
    let _guard = FILE_LOCK.lock().map_err(|_| Error::Storage)?;
    let accounts = statuses(app)?;
    let mut catalog = read(app)?;
    if !visible(&catalog, &accounts).sources.iter().any(|source| source.id == id) {
        return Err(Error::Source);
    }
    set_state(&mut catalog, &id, &item_ids, state)?;
    write(app, &catalog)?;
    Ok(visible(&catalog, &accounts))
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
