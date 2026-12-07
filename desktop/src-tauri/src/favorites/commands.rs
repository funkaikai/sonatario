use super::{auth, catalog, douyin_cli, platforms, types::*};
use crate::cmd::CommandError;
use tauri::AppHandle;

type Result<T> = std::result::Result<T, CommandError>;

fn error(error: catalog::Error) -> CommandError {
    CommandError {
        code: error.code().to_owned(),
        message: error.message().to_owned(),
    }
}

fn platform_error(platform: Platform, cause: eyre::Report, fallback: catalog::Error) -> CommandError {
    let mut result = error(fallback);
    if platform == Platform::Douyin {
        result.message = cause.to_string();
    }
    result
}

#[tauri::command]
pub fn favorites_status(app: AppHandle) -> Result<Vec<AuthStatus>> {
    [Platform::Bilibili, Platform::Youtube, Platform::Douyin]
        .into_iter()
        .map(|platform| {
            Ok(auth::status(&app, platform).unwrap_or(AuthStatus {
                platform,
                connected: false,
                account_key: None,
            }))
        })
        .collect()
}

#[tauri::command]
pub async fn favorites_start_login(app: AppHandle, platform: Platform) -> Result<Option<douyin_cli::LoginChallenge>> {
    if platform == Platform::Douyin {
        return douyin_cli::begin(&app)
            .await
            .map(Some)
            .map_err(|e| platform_error(platform, e, catalog::Error::Auth));
    }
    tauri::async_runtime::spawn_blocking(move || auth::start_login(&app, platform).map_err(|_| error(catalog::Error::Auth)))
        .await
        .map_err(|_| error(catalog::Error::Auth))??;
    Ok(None)
}

#[tauri::command]
pub async fn favorites_finish_login(app: AppHandle, platform: Platform) -> Result<AuthStatus> {
    if platform == Platform::Douyin {
        return douyin_cli::finish(&app)
            .await
            .map_err(|e| platform_error(platform, e, catalog::Error::Auth));
    }
    let status = tauri::async_runtime::spawn_blocking(move || {
        let status = auth::finish_login(&app, platform).map_err(|_| error(catalog::Error::Auth))?;
        catalog::account_changed(&app, platform, status.account_key.as_deref()).map_err(error)?;
        Ok(status)
    })
    .await
    .map_err(|_| error(catalog::Error::Auth))?;
    status
}

#[tauri::command]
pub async fn favorites_import_cookies(app: AppHandle, platform: Platform) -> Result<Option<AuthStatus>> {
    let status = auth::import_cookies(&app, platform)
        .await
        .map_err(|e| platform_error(platform, e, catalog::Error::Auth))?;
    if let Some(status) = &status {
        catalog::account_changed(&app, platform, status.account_key.as_deref()).map_err(error)?;
    }
    Ok(status)
}

#[tauri::command]
pub async fn favorites_disconnect(app: AppHandle, platform: Platform) -> Result<()> {
    if platform == Platform::Douyin {
        return douyin_cli::disconnect(&app)
            .await
            .map_err(|e| platform_error(platform, e, catalog::Error::Auth));
    }
    auth::clear(&app, platform).map_err(|_| error(catalog::Error::Auth))?;
    catalog::account_changed(&app, platform, None).map_err(error)
}

#[tauri::command]
pub async fn favorites_folders(app: AppHandle, platform: Platform) -> Result<Vec<Folder>> {
    let session = auth::session(&app, platform).map_err(|_| error(catalog::Error::Auth))?;
    let folders = platforms::folders(&app, platform, &session)
        .await
        .map_err(|e| platform_error(platform, e, catalog::Error::Sync))?;
    let status = auth::status(&app, platform).map_err(|_| error(catalog::Error::Auth))?;
    if !status.connected || status.account_key.as_deref() != Some(session.account_key.as_str()) {
        return Err(error(catalog::Error::ChangedAccount));
    }
    if folders.len() > 1000
        || folders
            .iter()
            .any(|folder| platforms::validate_folder(platform, folder).is_err())
    {
        return Err(error(catalog::Error::Selection));
    }
    Ok(folders)
}

#[tauri::command]
pub fn favorites_catalog(app: AppHandle) -> Result<Catalog> {
    catalog::load(&app).map_err(error)
}

#[tauri::command]
pub async fn favorites_select_sources(app: AppHandle, platform: Platform, folder_ids: Vec<String>, expected_account_key: Option<String>) -> Result<Catalog> {
    catalog::select_sources(&app, platform, folder_ids, expected_account_key.as_deref()).await.map_err(error)
}

#[tauri::command]
pub async fn favorites_sync(app: AppHandle, source_id: Option<String>) -> Result<Catalog> {
    catalog::sync(&app, source_id).await.map_err(error)
}

#[tauri::command]
pub fn favorites_set_item_state(app: AppHandle, source_id: String, item_ids: Vec<String>, state: ItemState) -> Result<Catalog> {
    catalog::set_item_state(&app, source_id, item_ids, state).map_err(error)
}
