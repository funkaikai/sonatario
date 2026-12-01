use super::{
    audio, credentials,
    journal::{self, Record},
    providers, storage,
    task::TaskContext,
    types::*,
};
use crate::transcript::Transcript;
use once_cell::sync::Lazy;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

static ACTIVE: Lazy<Mutex<HashMap<String, CancellationToken>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static PRE_CANCELLED: Lazy<Mutex<HashMap<String, Instant>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static MAINTENANCE: Lazy<Mutex<HashSet<String>>> = Lazy::new(|| Mutex::new(HashSet::new()));
static CLEANUP_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const TASK_TIMEOUT: Duration = Duration::from_secs(2 * 3600);
const MAX_ACTIVE_TASKS: usize = 8;
struct ActiveGuard {
    id: String,
    maintenance: bool,
}
impl ActiveGuard {
    fn begin(id: &str) -> CloudResult<(Self, CancellationToken)> {
        journal::validate_id(id)?;
        // Match storage object keys and never let an IPC caller choose an arbitrary object path.
        if !id
            .strip_prefix("cloud-")
            .is_some_and(|value| uuid::Uuid::parse_str(value).is_ok_and(|uuid| uuid.to_string() == value))
        {
            return Err(CloudError::new("cloud_invalid_request", "云任务标识必须为新生成的 UUID。"));
        }
        let mut active = ACTIVE.lock().map_err(|_| CloudError::protocol())?;
        if active.contains_key(id) || MAINTENANCE.lock().map_err(|_| CloudError::protocol())?.contains(id) {
            return Err(CloudError::new("cloud_busy", "该云任务正在运行或清理，请稍后重试。"));
        }
        if active.len() >= MAX_ACTIVE_TASKS {
            return Err(CloudError::new(
                "cloud_busy",
                "同时运行的云转录任务已达上限，请等待或取消部分任务后重试。",
            ));
        }
        let token = CancellationToken::new();
        let mut cancelled = PRE_CANCELLED.lock().map_err(|_| CloudError::protocol())?;
        cancelled.retain(|_, time| time.elapsed() < Duration::from_secs(60));
        if cancelled.remove(id).is_some() {
            token.cancel();
        }
        active.insert(id.into(), token.clone());
        Ok((
            Self {
                id: id.into(),
                maintenance: false,
            },
            token,
        ))
    }
    fn maintenance(id: &str) -> CloudResult<Self> {
        journal::validate_id(id)?;
        let active = ACTIVE.lock().map_err(|_| CloudError::protocol())?;
        let mut maintenance = MAINTENANCE.lock().map_err(|_| CloudError::protocol())?;
        if active.contains_key(id) || !maintenance.insert(id.into()) {
            return Err(CloudError::new("cloud_busy", "该云任务正在查询或清理，请稍后重试。"));
        }
        Ok(Self {
            id: id.into(),
            maintenance: true,
        })
    }
}
impl Drop for ActiveGuard {
    fn drop(&mut self) {
        if self.maintenance {
            if let Ok(mut maintenance) = MAINTENANCE.lock() {
                maintenance.remove(&self.id);
            }
            return;
        }
        if let Ok(mut active) = ACTIVE.lock() {
            active.remove(&self.id);
        }
    }
}
pub fn cancel_all() {
    if let Ok(active) = ACTIVE.lock() {
        for token in active.values() {
            token.cancel();
        }
    }
}

#[tauri::command]
pub fn cloud_asr_settings(app: AppHandle) -> CloudResult<CloudSettingsView> {
    Ok(credentials::view(&credentials::load(&credentials::root(&app)?)?))
}
#[tauri::command]
pub fn cloud_asr_save_provider(app: AppHandle, update: ProviderUpdate) -> CloudResult<CloudSettingsView> {
    credentials::save_provider(&credentials::root(&app)?, update)
}
#[tauri::command]
pub fn cloud_asr_save_storage(app: AppHandle, update: StorageUpdate) -> CloudResult<CloudSettingsView> {
    credentials::save_storage(&credentials::root(&app)?, update)
}
#[tauri::command]
pub fn cloud_asr_cancel(request_id: String) -> CloudResult<()> {
    journal::validate_id(&request_id)?;
    if let Some(token) = ACTIVE.lock().map_err(|_| CloudError::protocol())?.get(&request_id) {
        token.cancel();
    } else {
        let mut cancelled = PRE_CANCELLED.lock().map_err(|_| CloudError::protocol())?;
        cancelled.retain(|_, time| time.elapsed() < Duration::from_secs(60));
        if cancelled.len() < 64 {
            cancelled.insert(request_id, Instant::now());
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverableTask {
    request_id: String,
    config: ProviderConfig,
    created_at: i64,
}
#[tauri::command]
pub async fn cloud_asr_recoverable_tasks(app: AppHandle) -> CloudResult<Vec<RecoverableTask>> {
    let root = credentials::root(&app)?;
    let tasks = journal::list(&root)?
        .into_iter()
        .filter(|record| record.remote.is_some() && (!record.terminal || record.result_ready))
        .map(|record| RecoverableTask {
            request_id: record.request_id,
            config: record.config,
            created_at: record.created_at,
        })
        .collect();
    schedule_sweep(root);
    Ok(tasks)
}

fn schedule_sweep(root: std::path::PathBuf) {
    tokio::spawn(async move {
        if let (Ok(configuration), Ok(ctx)) = (
            credentials::load(&root),
            TaskContext::new("cloud-cleanup".into(), ProviderId::Aliyun, None, CancellationToken::new()),
        ) {
            sweep(&ctx, &root, &configuration).await;
        }
    });
}

#[tauri::command]
pub async fn cloud_asr_acknowledge(app: AppHandle, request_id: String) -> CloudResult<()> {
    let _active_guard = ActiveGuard::maintenance(&request_id)?;
    let _cleanup_guard = CLEANUP_LOCK.lock().await;
    let root = credentials::root(&app)?;
    let mut record = journal::load(&root, &request_id)?;
    if !record.result_ready {
        return Ok(());
    }
    record.result_ready = false;
    journal::save(&root, &record)?;
    let configuration = credentials::load(&root)?;
    let ctx = TaskContext::new(request_id, record.config.provider, None, CancellationToken::new())?;
    // The UI has durably consumed the result; storage cleanup can continue later.
    let _ = cleanup_locked(&ctx, &root, &mut record, &configuration).await;
    Ok(())
}

fn provider_entry(configuration: &CloudConfiguration, config: &ProviderConfig) -> CloudResult<ProviderSecrets> {
    credentials::validate_provider(config)?;
    let entry = configuration
        .providers
        .iter()
        .find(|entry| entry.config.provider == config.provider)
        .ok_or_else(|| CloudError::new("cloud_not_configured", "请先在设置 → 云端识别引擎中填写该云服务凭据。"))?;
    if !credentials::has_provider_credentials(config, &entry.secrets) {
        return Err(CloudError::new("cloud_not_configured", "该云服务凭据不完整，请检查设置。"));
    }
    Ok(entry.secrets.clone())
}

async fn poll_until_complete(
    ctx: &TaskContext,
    config: &ProviderConfig,
    secrets: &ProviderSecrets,
    remote: &RemoteTask,
) -> CloudResult<Vec<crate::transcript::Segment>> {
    poll_with_retry(ctx, || providers::poll(ctx, config, secrets, remote), Duration::from_secs(3)).await
}

// Querying an accepted task is safe to retry; task submission deliberately does not use this loop.
async fn poll_with_retry<F, Fut>(
    ctx: &TaskContext,
    mut poll: F,
    interval: Duration,
) -> CloudResult<Vec<crate::transcript::Segment>>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = CloudResult<PollResult>>,
{
    let mut failures = 0u32;
    loop {
        ctx.check()?;
        match poll().await {
            Ok(PollResult::Pending(stage)) => {
                failures = 0;
                ctx.emit(stage, None);
                ctx.wait(interval).await?;
            }
            Ok(PollResult::Complete(segments)) => return Ok(segments),
            Err(error)
                if ["cloud_network", "cloud_service", "cloud_rate_limited"].contains(&error.code.as_str()) && failures < 3 =>
            {
                failures += 1;
                ctx.wait(interval * 2u32.pow(failures)).await?;
            }
            Err(error) => return Err(error),
        }
    }
}

async fn cleanup(ctx: &TaskContext, root: &Path, record: &mut Record, configuration: &CloudConfiguration) -> CloudResult<()> {
    let _guard = CLEANUP_LOCK.lock().await;
    // A background sweep can overlap with acknowledgement; always use the latest record.
    *record = journal::load(root, &record.request_id)?;
    cleanup_locked(ctx, root, record, configuration).await
}

async fn cleanup_locked(
    ctx: &TaskContext,
    root: &Path,
    record: &mut Record,
    configuration: &CloudConfiguration,
) -> CloudResult<()> {
    if let (Some(config), Some(key)) = (&record.storage, &record.object_key) {
        // Changed storage credentials may no longer own this bucket. Keep the cleanup record.
        let entry = configuration
            .storage
            .as_ref()
            .filter(|entry| entry.config == *config)
            .ok_or_else(|| CloudError::new("cloud_cleanup_pending", "临时音频等待原存储配置恢复后清理。"))?;
        let cleanup_ctx = TaskContext::new(ctx.request_id.clone(), ctx.provider, None, CancellationToken::new())?;
        tokio::time::timeout(
            Duration::from_secs(30),
            storage::delete(&cleanup_ctx, config, &entry.secrets, key),
        )
        .await
        .map_err(|_| CloudError::network())??;
        record.storage = None;
        record.object_key = None;
        journal::save(root, record)?;
    }
    if !record.result_ready {
        journal::remove(root, &record.request_id)?;
    }
    Ok(())
}

async fn sweep(ctx: &TaskContext, root: &Path, configuration: &CloudConfiguration) {
    let now = chrono::Utc::now().timestamp();
    if let Ok(records) = journal::list(root) {
        for mut record in records
            .into_iter()
            .filter(|record| (record.terminal && !record.result_ready) || record.created_at < now - 2 * 24 * 3600)
            .take(4)
        {
            let Ok(_active_guard) = ActiveGuard::maintenance(&record.request_id) else {
                continue;
            };
            let _cleanup_guard = CLEANUP_LOCK.lock().await;
            let Ok(latest) = journal::load(root, &record.request_id) else {
                continue;
            };
            record = latest;
            if !((record.terminal && !record.result_ready) || record.created_at < now - 2 * 24 * 3600) {
                continue;
            }
            if record.created_at < now - 2 * 24 * 3600 {
                record.result_ready = false;
                if journal::save(root, &record).is_err() {
                    continue;
                }
            }
            let _ = cleanup_locked(ctx, root, &mut record, configuration).await;
        }
    }
}

#[tauri::command]
pub async fn cloud_asr_transcribe(app: AppHandle, options: CloudTranscribeOptions) -> CloudResult<Transcript> {
    let (_guard, cancel) = ActiveGuard::begin(&options.request_id)?;
    let root = credentials::root(&app)?;
    if journal::load(&root, &options.request_id).is_ok() {
        return Err(CloudError::new(
            "cloud_duplicate_task",
            "此任务已提交过，请恢复任务或使用新的任务标识。",
        ));
    }
    let configuration = credentials::load(&root)?;
    let secrets = provider_entry(&configuration, &options.config)?;
    let ctx = TaskContext::new(options.request_id.clone(), options.config.provider, Some(app.clone()), cancel)?;
    ctx.check()?;
    schedule_sweep(root.clone());
    let started = Instant::now();
    let ffmpeg = crate::cmd::server_cmd::resolve_ffmpeg_path(&app)
        .or_else(crate::ffmpeg::find_ffmpeg_path)
        .ok_or_else(|| CloudError::new("cloud_ffmpeg_missing", "未找到包内 FFmpeg，请重新安装应用。"))?;
    let directory = tempfile::tempdir().map_err(|_| credentials::io_error())?;
    ctx.emit("preparing", None);
    let operation = async {
        let audio = audio::prepare(&ctx, Path::new(&options.path), directory.path(), &ffmpeg).await?;
        let needs_storage = matches!(options.config.provider, ProviderId::Aliyun | ProviderId::Volcengine)
            || (options.config.provider == ProviderId::Tencent && audio.size > 5 * 1024 * 1024);
        let mut record = Record {
            request_id: options.request_id.clone(),
            config: options.config.clone(),
            remote: None,
            storage: None,
            object_key: None,
            created_at: chrono::Utc::now().timestamp(),
            terminal: false,
            result_ready: false,
        };
        let source_url = if needs_storage {
            let entry = configuration.storage.as_ref().ok_or_else(|| {
                CloudError::new(
                    "cloud_storage_required",
                    "此文件需要私有临时存储，请先在设置 → 音频对象存储中配置 OSS 或 TOS。",
                )
            })?;
            if entry.secrets.access_key_id.is_empty() || entry.secrets.access_key_secret.is_empty() {
                return Err(CloudError::new("cloud_storage_required", "临时存储凭据不完整，请检查设置。"));
            }
            record.storage = Some(entry.config.clone());
            record.object_key = Some(storage::object_key(&entry.config, &ctx.request_id)?);
            journal::save(&root, &record)?;
            ctx.emit("uploading", Some(0.0));
            let object = storage::upload(&ctx, &entry.config, &entry.secrets, &audio).await?;
            if record.object_key.as_deref() != Some(object.key.as_str()) {
                return Err(CloudError::protocol());
            }
            Some(object.url)
        } else {
            None
        };
        ctx.check()?;
        ctx.emit("submitting", None);
        journal::save(&root, &record)?; // Record before submission: transport failure must not resubmit.
        let remote = providers::submit(&ctx, &options.config, &secrets, &audio, source_url.as_deref()).await?;
        record.remote = Some(remote.clone());
        journal::save(&root, &record)?;
        ctx.emit("queued", None);
        let result = poll_until_complete(&ctx, &options.config, &secrets, &remote).await;
        if result.is_ok() {
            record.terminal = true;
            record.result_ready = true;
            journal::save(&root, &record)?;
            let _ = cleanup(&ctx, &root, &mut record, &configuration).await;
        } else if result
            .as_ref()
            .err()
            .is_some_and(|error| ["cloud_task_failed", "cloud_audio_rejected"].contains(&error.code.as_str()))
        {
            record.terminal = true;
            journal::save(&root, &record)?;
            let _ = cleanup(&ctx, &root, &mut record, &configuration).await;
        }
        result
    };
    let result = tokio::time::timeout(TASK_TIMEOUT, operation)
        .await
        .map_err(|_| CloudError::new("cloud_timeout", "云转录等待超时；已提交任务可稍后恢复查询。"))?;
    match result {
        Ok(segments) => {
            ctx.check()?;
            ctx.emit("completed", Some(100.0));
            Ok(Transcript {
                processing_time_sec: started.elapsed().as_secs(),
                segments,
            })
        }
        Err(error) => {
            tracing::warn!(request_id=%ctx.request_id,provider=ctx.provider.as_str(),code=%error.code,"cloud_asr_failed");
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn cloud_asr_resume(app: AppHandle, request_id: String) -> CloudResult<Transcript> {
    let (_guard, cancel) = ActiveGuard::begin(&request_id)?;
    let root = credentials::root(&app)?;
    let mut record = journal::load(&root, &request_id)?;
    let remote = record
        .remote
        .clone()
        .filter(|_| !record.terminal || record.result_ready)
        .ok_or_else(|| CloudError::new("cloud_task_missing", "任务没有可恢复的远端标识，请检查云服务控制台。"))?;
    let configuration = credentials::load(&root)?;
    let secrets = provider_entry(&configuration, &record.config)?;
    let ctx = TaskContext::new(request_id, record.config.provider, Some(app), cancel)?;
    let started = Instant::now();
    ctx.emit("recognizing", None);
    let result = tokio::time::timeout(TASK_TIMEOUT, poll_until_complete(&ctx, &record.config, &secrets, &remote))
        .await
        .map_err(|_| CloudError::new("cloud_timeout", "云任务查询超时，请稍后恢复查询。"))?;
    if result
        .as_ref()
        .err()
        .is_some_and(|error| ["cloud_task_failed", "cloud_audio_rejected"].contains(&error.code.as_str()))
    {
        record.terminal = true;
        record.result_ready = false;
        journal::save(&root, &record)?;
        let _ = cleanup(&ctx, &root, &mut record, &configuration).await;
    }
    let segments = result?;
    record.terminal = true;
    record.result_ready = true;
    journal::save(&root, &record)?;
    let _ = cleanup(&ctx, &root, &mut record, &configuration).await;
    ctx.check()?;
    ctx.emit("completed", Some(100.0));
    Ok(Transcript {
        processing_time_sec: started.elapsed().as_secs(),
        segments,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_identity_and_cancellation_are_scoped() {
        let id = format!("cloud-{}", uuid::Uuid::new_v4());
        let (guard, token) = ActiveGuard::begin(&id).unwrap();
        let other = format!("cloud-{}", uuid::Uuid::new_v4());
        let (other_guard, other_token) = ActiveGuard::begin(&other).unwrap();
        assert_eq!(ActiveGuard::begin(&id).err().unwrap().code, "cloud_busy");
        assert!(ActiveGuard::maintenance(&id).is_err());
        cloud_asr_cancel(format!("cloud-{}", uuid::Uuid::new_v4())).unwrap();
        assert!(!token.is_cancelled());
        cloud_asr_cancel(id.clone()).unwrap();
        assert!(token.is_cancelled());
        assert!(!other_token.is_cancelled());
        drop(guard);
        let maintenance = ActiveGuard::maintenance(&id).unwrap();
        assert!(ActiveGuard::begin(&id).is_err());
        assert!(ActiveGuard::maintenance(&id).is_err());
        drop(maintenance);
        let (guard, token) = ActiveGuard::begin(&id).unwrap();
        assert!(!token.is_cancelled(), "a completed attempt must not cancel its replacement");
        drop((guard, other_guard));
        let early = format!("cloud-{}", uuid::Uuid::new_v4());
        cloud_asr_cancel(early.clone()).unwrap();
        let (guard, token) = ActiveGuard::begin(&early).unwrap();
        assert!(token.is_cancelled());
        drop(guard);
        assert!(ActiveGuard::begin("../../escape").is_err());

        // Test the safety bound as a small state transition, without spawning network requests.
        let mut slots: Vec<_> = (0..MAX_ACTIVE_TASKS)
            .map(|_| ActiveGuard::begin(&format!("cloud-{}", uuid::Uuid::new_v4())).unwrap())
            .collect();
        let waiting = format!("cloud-{}", uuid::Uuid::new_v4());
        assert_eq!(ActiveGuard::begin(&waiting).err().unwrap().code, "cloud_busy");
        let maintenance_id = format!("cloud-{}", uuid::Uuid::new_v4());
        let maintenance = ActiveGuard::maintenance(&maintenance_id).unwrap();
        drop(slots.pop());
        slots.push(ActiveGuard::begin(&waiting).unwrap());
        cancel_all();
        assert!(slots.iter().all(|(_, token)| token.is_cancelled()));
        assert!(
            ActiveGuard::begin(&waiting).is_err(),
            "a cancelled task retains its slot until it exits"
        );
        drop((slots, maintenance));
        assert!(ActiveGuard::begin(&waiting).is_ok());
    }

    fn context() -> TaskContext {
        TaskContext::new(
            format!("cloud-{}", uuid::Uuid::new_v4()),
            ProviderId::Aliyun,
            None,
            CancellationToken::new(),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn accepted_task_queries_retry_only_transient_errors_with_a_finite_budget() {
        use std::{cell::Cell, future::ready};
        for code in ["cloud_network", "cloud_service", "cloud_rate_limited"] {
            let calls = Cell::new(0);
            let error = poll_with_retry(
                &context(),
                || {
                    calls.set(calls.get() + 1);
                    ready(Err(CloudError::new(code, "transient query failure")))
                },
                Duration::from_millis(1),
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, code);
            assert_eq!(calls.get(), 4, "one initial query plus three bounded retries");
        }
        for code in [
            "cloud_auth",
            "cloud_quota",
            "cloud_task_failed",
            "cloud_audio_rejected",
            "cloud_invalid_response",
        ] {
            let calls = Cell::new(0);
            let error = poll_with_retry(
                &context(),
                || {
                    calls.set(calls.get() + 1);
                    ready(Err(CloudError::new(code, "permanent query failure")))
                },
                Duration::from_millis(1),
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, code);
            assert_eq!(
                calls.get(),
                1,
                "credentials, balance and terminal failures must not be retried"
            );
        }
    }

    #[tokio::test]
    async fn a_successful_pending_query_resets_the_transient_failure_budget() {
        use std::{collections::VecDeque, future::ready};
        let transient = || Err(CloudError::new("cloud_rate_limited", "query limited"));
        let mut responses = VecDeque::from([
            transient(),
            transient(),
            transient(),
            Ok(PollResult::Pending("recognizing")),
            transient(),
            transient(),
            transient(),
            Ok(PollResult::Complete(vec![])),
        ]);
        let segments = poll_with_retry(
            &context(),
            || ready(responses.pop_front().expect("query must stop at the completed result")),
            Duration::from_millis(1),
        )
        .await
        .unwrap();
        assert!(segments.is_empty());
        assert!(responses.is_empty());
    }

    #[tokio::test]
    async fn cancelling_one_task_interrupts_its_backoff_without_touching_another_task() {
        use std::{cell::Cell, future::ready};
        let ctx = context();
        let other = context();
        let calls = Cell::new(0);
        let result = poll_with_retry(
            &ctx,
            || {
                calls.set(calls.get() + 1);
                ready(Err(CloudError::new("cloud_rate_limited", "query limited")))
            },
            Duration::from_secs(3),
        );
        tokio::pin!(result);
        assert!(tokio::time::timeout(Duration::from_millis(10), &mut result).await.is_err());
        assert_eq!(calls.get(), 1);
        ctx.cancel.cancel();
        let error = tokio::time::timeout(Duration::from_secs(1), result)
            .await
            .expect("cancellation must interrupt the backoff immediately")
            .unwrap_err();
        assert_eq!(error.code, "cancelled");
        assert_eq!(calls.get(), 1);
        assert!(!other.cancel.is_cancelled());
    }

    #[tokio::test]
    async fn cleanup_keeps_unconsumed_results_available_for_recovery() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let mut record = Record {
            request_id: format!("cloud-{}", uuid::Uuid::new_v4()),
            config: ProviderConfig::default_for(ProviderId::Tencent),
            remote: Some(RemoteTask {
                id: "1234".into(),
                extra: serde_json::Value::Null,
            }),
            storage: None,
            object_key: None,
            created_at: chrono::Utc::now().timestamp(),
            terminal: true,
            result_ready: true,
        };
        journal::save(&root, &record).unwrap();
        let ctx = TaskContext::new(
            record.request_id.clone(),
            record.config.provider,
            None,
            CancellationToken::new(),
        )
        .unwrap();
        cleanup(&ctx, &root, &mut record, &CloudConfiguration::default())
            .await
            .unwrap();
        assert!(journal::load(&root, &record.request_id).unwrap().result_ready);
        record.result_ready = false;
        journal::save(&root, &record).unwrap();
        cleanup(&ctx, &root, &mut record, &CloudConfiguration::default())
            .await
            .unwrap();
        assert!(journal::load(&root, &record.request_id).is_err());
    }
}
