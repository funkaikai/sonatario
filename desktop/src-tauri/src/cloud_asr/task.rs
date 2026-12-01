use super::types::{CloudError, CloudResult, ProviderId};
use futures_util::StreamExt;
use serde::Serialize;
use std::time::Duration;
use tauri::Emitter;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    request_id: &'a str,
    provider: ProviderId,
    stage: &'a str,
    progress: Option<f64>,
}

pub struct TaskContext {
    pub request_id: String,
    pub provider: ProviderId,
    pub client: reqwest::Client,
    pub cancel: CancellationToken,
    pub app: Option<tauri::AppHandle>,
}

impl TaskContext {
    pub fn new(
        request_id: String,
        provider: ProviderId,
        app: Option<tauri::AppHandle>,
        cancel: CancellationToken,
    ) -> CloudResult<Self> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(300))
            .build()
            .map_err(|_| CloudError::network())?;
        Ok(Self {
            request_id,
            provider,
            client,
            cancel,
            app,
        })
    }
    pub fn check(&self) -> CloudResult<()> {
        if self.cancel.is_cancelled() {
            Err(CloudError::cancelled())
        } else {
            Ok(())
        }
    }
    pub fn emit(&self, stage: &str, progress: Option<f64>) {
        if self.check().is_err() {
            return;
        }
        if let Some(app) = &self.app {
            let _ = app.emit_to(
                "main",
                "cloud_asr_progress",
                Progress {
                    request_id: &self.request_id,
                    provider: self.provider,
                    stage,
                    progress,
                },
            );
        }
    }
    pub async fn send(&self, request: reqwest::RequestBuilder) -> CloudResult<reqwest::Response> {
        self.check()?;
        tokio::select! { _=self.cancel.cancelled()=>Err(CloudError::cancelled()), result=request.send()=>result.map_err(|_|CloudError::network()) }
    }
    pub async fn json(&self, response: reqwest::Response) -> CloudResult<serde_json::Value> {
        if !response.status().is_success() {
            return Err(CloudError::http(response.status().as_u16()));
        }
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        loop {
            let next = tokio::select! {_=self.cancel.cancelled()=>return Err(CloudError::cancelled()),value=stream.next()=>value};
            let Some(chunk) = next else { break };
            let chunk = chunk.map_err(|_| CloudError::network())?;
            if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
                return Err(CloudError::protocol());
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| CloudError::protocol())
    }
    pub async fn wait(&self, duration: Duration) -> CloudResult<()> {
        tokio::select! {_=self.cancel.cancelled()=>Err(CloudError::cancelled()),_=tokio::time::sleep(duration)=>Ok(())}
    }
}
