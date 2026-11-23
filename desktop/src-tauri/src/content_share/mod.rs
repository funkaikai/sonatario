//! App-owned connection to the separately installed Wechatsync browser extension.
mod bridge;
mod configuration;
mod protocol;

use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Arc};
use tauri::{AppHandle, Manager, State};
use tokio::{net::TcpListener, sync::Mutex, task::JoinHandle};

pub type ShareResult<T> = Result<T, ShareError>;

#[derive(Clone, Debug, Serialize)]
pub struct ShareError {
    pub code: &'static str,
    pub message: &'static str,
}

impl ShareError {
    fn new(code: &'static str, message: &'static str) -> Self {
        Self { code, message }
    }

    fn disconnected() -> Self {
        Self::new(
            "share_disconnected",
            "浏览器扩展尚未连接，请在 Wechatsync 设置中启用同步桥接并填写本页连接地址。",
        )
    }

    fn uncertain() -> Self {
        Self::new(
            "share_result_uncertain",
            "草稿保存结果尚未确认。请先查看对应平台的草稿箱，确认是否已保存，再决定是否重试，以免重复创建。",
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionView {
    pub server_url: String,
    pub has_token: bool,
    pub connected: bool,
}

#[derive(Serialize)]
pub struct CsdnAuthView {
    pub authenticated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SharePlatform {
    Csdn,
    Zhihu,
    Juejin,
}

impl SharePlatform {
    fn id(self) -> &'static str {
        match self {
            Self::Csdn => "csdn",
            Self::Zhihu => "zhihu",
            Self::Juejin => "juejin",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftArticle {
    pub title: String,
    pub text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftView {
    pub draft_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DraftStatus {
    Saved,
    Failed,
    Uncertain,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformDraftView {
    pub platform: SharePlatform,
    pub status: DraftStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ShareError>,
}

impl PlatformDraftView {
    fn failed(platform: SharePlatform, error: ShareError) -> Self {
        Self {
            platform,
            status: if error.code == "share_result_uncertain" {
                DraftStatus::Uncertain
            } else {
                DraftStatus::Failed
            },
            draft_url: None,
            error: Some(error),
        }
    }
}

#[derive(Serialize)]
pub struct BatchDraftView {
    pub results: Vec<PlatformDraftView>,
}

struct Running {
    config: configuration::ConnectionConfig,
    root: PathBuf,
    bridge: Arc<bridge::Bridge>,
    server: JoinHandle<()>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.server.abort();
        self.bridge.stop();
    }
}

#[derive(Default)]
pub struct ContentShareState {
    running: Mutex<Option<Running>>,
    saving: Mutex<()>,
}

impl ContentShareState {
    async fn initialize(&self, app: &AppHandle) -> ShareResult<ConnectionView> {
        let mut running = self.running.lock().await;
        if running.is_none() {
            let root = app
                .path()
                .app_config_dir()
                .map_err(|_| configuration::io_error())?
                .join("content-share");
            let config = configuration::load(&root)?;
            let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 19527)).await.map_err(|_| {
                ShareError::new(
                    "share_port_unavailable",
                    "本机连接端口 19527 不可用，请关闭其他 Sonatario 实例后重试。",
                )
            })?;
            let bridge = Arc::new(bridge::Bridge::new(config.token.clone()));
            let server = tokio::spawn(bridge::serve(listener, bridge.clone(), config.path.clone()));
            *running = Some(Running {
                config,
                root,
                bridge,
                server,
            });
        }
        Ok(view(running.as_ref().unwrap()).await)
    }

    async fn bridge(&self) -> ShareResult<Arc<bridge::Bridge>> {
        self.running
            .lock()
            .await
            .as_ref()
            .map(|running| running.bridge.clone())
            .ok_or_else(ShareError::disconnected)
    }
}

async fn view(running: &Running) -> ConnectionView {
    ConnectionView {
        server_url: format!("ws://127.0.0.1:19527{}", running.config.path),
        has_token: !running.config.token.is_empty(),
        connected: running.bridge.connected().await,
    }
}

/// Resume only an existing opted-in connection; do not create configuration on startup.
pub fn restore_saved_connection(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let saved = app
            .path()
            .app_config_dir()
            .ok()
            .and_then(|root| configuration::load_existing(&root.join("content-share")).ok().flatten());
        if !saved.is_some_and(|config| !config.token.is_empty()) {
            return;
        }
        if let Err(error) = app.state::<ContentShareState>().initialize(&app).await {
            // The code is static; neither the Token nor connection path belongs in logs.
            tracing::warn!(code = error.code, "could not restore content-share connection");
        }
    });
}

#[tauri::command]
pub async fn share_connection_status(app: AppHandle, state: State<'_, ContentShareState>) -> ShareResult<ConnectionView> {
    state.initialize(&app).await
}

#[tauri::command]
pub async fn share_connection_save(
    app: AppHandle,
    state: State<'_, ContentShareState>,
    token: String,
) -> ShareResult<ConnectionView> {
    let token = token.trim();
    configuration::validate_token(token)?;
    state.initialize(&app).await?;
    let mut running = state.running.lock().await;
    let running = running.as_mut().unwrap();
    if !token.is_empty() {
        let updated = configuration::ConnectionConfig {
            path: running.config.path.clone(),
            token: token.into(),
        };
        configuration::save(&running.root, &updated)?;
        running.bridge.set_token(updated.token.clone()).await;
        running.config = updated;
    }
    Ok(view(running).await)
}

#[tauri::command]
pub async fn share_csdn_auth(state: State<'_, ContentShareState>) -> ShareResult<CsdnAuthView> {
    let result = state.bridge().await?.request(protocol::auth_request(), false).await?;
    protocol::auth_result(result)
}

#[tauri::command]
pub async fn share_platform_auth(
    app: AppHandle,
    state: State<'_, ContentShareState>,
    platform: SharePlatform,
) -> ShareResult<CsdnAuthView> {
    state.initialize(&app).await?;
    protocol::auth_result(
        state
            .bridge()
            .await?
            .request(protocol::platform_auth_request(platform), false)
            .await?,
    )
}

#[tauri::command]
pub async fn share_save_drafts(
    app: AppHandle,
    state: State<'_, ContentShareState>,
    platforms: Vec<SharePlatform>,
    article: DraftArticle,
) -> ShareResult<BatchDraftView> {
    protocol::validate_platforms(&platforms)?;
    let _guard = state
        .saving
        .try_lock()
        .map_err(|_| ShareError::new("share_busy", "已有草稿正在保存，请等待本次结果。"))?;
    state.initialize(&app).await?;
    let bridge = state.bridge().await?;
    save_drafts(&bridge, platforms, article).await
}

/// Authenticate independently, then make one write for all signed-in destinations.
async fn save_drafts(
    bridge: &bridge::Bridge,
    platforms: Vec<SharePlatform>,
    article: DraftArticle,
) -> ShareResult<BatchDraftView> {
    let mut request = protocol::drafts_request(article, platforms.clone())?;
    let mut ready = Vec::new();
    let mut results = Vec::new();
    for platform in &platforms {
        let auth = match bridge.request(protocol::platform_auth_request(*platform), false).await {
            Ok(value) => protocol::auth_result(value),
            Err(error) => Err(error),
        };
        match auth {
            Ok(auth) if auth.authenticated => ready.push(*platform),
            Ok(_) => results.push(PlatformDraftView::failed(
                *platform,
                ShareError::new(
                    "share_not_authenticated",
                    "请先在连接扩展的浏览器中登录该平台，再重新检查账号。",
                ),
            )),
            Err(error) => results.push(PlatformDraftView::failed(*platform, error)),
        }
    }
    if !ready.is_empty() {
        if let protocol::Params::Draft { platforms, .. } = &mut request {
            platforms.clone_from(&ready);
        }
        match bridge.request(request, true).await {
            Ok(value) => results.extend(protocol::drafts_result(value, &ready)),
            Err(error) => results.extend(
                ready
                    .iter()
                    .map(|platform| PlatformDraftView::failed(*platform, error.clone())),
            ),
        }
    }
    results.sort_by_key(|result| platforms.iter().position(|platform| *platform == result.platform));
    Ok(BatchDraftView { results })
}

#[tauri::command]
pub async fn share_save_csdn_draft(state: State<'_, ContentShareState>, article: DraftArticle) -> ShareResult<DraftView> {
    let request = protocol::draft_request(article)?;
    let _guard = state
        .saving
        .try_lock()
        .map_err(|_| ShareError::new("share_busy", "已有草稿正在保存，请等待本次结果。"))?;
    let bridge = state.bridge().await?;
    let auth = protocol::auth_result(bridge.request(protocol::auth_request(), false).await?)?;
    if !auth.authenticated {
        return Err(ShareError::new(
            "share_not_authenticated",
            "请先在连接扩展的浏览器中登录 CSDN，再重新检查账号。",
        ));
    }
    protocol::draft_result(bridge.request(request, true).await?)
}

#[cfg(test)]
mod tests;
