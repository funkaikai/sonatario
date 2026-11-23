use crate::error::LogError;
use crate::server::ServerEvent;
use crate::setup::ServerState;
use crate::transcript::{Segment, Transcript};
use eyre::Result;
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex as StdMutex,
};
use std::time::{Duration, Instant};
use tauri::{Emitter, Listener, State};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use super::{ui::set_progress_bar, CommandError};

#[allow(dead_code)]
#[derive(Deserialize, Serialize, Clone)]
pub struct FfmpegOptions {
    pub normalize_loudness: bool,
    pub custom_command: Option<String>,
}

impl Default for FfmpegOptions {
    fn default() -> Self {
        Self {
            normalize_loudness: true,
            custom_command: None,
        }
    }
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct TranscribeOptions {
    pub path: String,
    pub lang: Option<String>,
    pub verbose: Option<bool>,
    pub n_threads: Option<i32>,
    pub init_prompt: Option<String>,
    pub temperature: Option<f32>,
    pub translate: Option<bool>,
    pub max_text_ctx: Option<i32>,
    pub word_timestamps: Option<bool>,
    pub max_sentence_len: Option<i32>,
    pub sampling_strategy: Option<String>,
    pub best_of: Option<i32>,
    pub beam_size: Option<i32>,
    pub diarize_model: Option<String>,
    pub stable_timestamps: Option<bool>,
    pub vad_model: Option<String>,
}

pub(crate) const SERVER_DIED: &str = "vibe-server process died during transcription";
static LOCAL_TASKS: Lazy<StdMutex<LocalTasks>> = Lazy::new(|| StdMutex::new(LocalTasks::default()));

#[derive(Clone, Default)]
struct LocalCancellation {
    aborted: Arc<AtomicBool>,
    token: CancellationToken,
}

impl LocalCancellation {
    fn cancel(&self) {
        self.aborted.store(true, Ordering::Release);
        self.token.cancel();
    }
}

#[derive(Default)]
struct LocalTasks {
    active: HashMap<String, LocalCancellation>,
    pre_cancelled: HashMap<String, Instant>,
}

impl LocalTasks {
    fn begin(&mut self, id: &str) -> Result<LocalCancellation, CommandError> {
        if self.active.contains_key(id) {
            return Err(CommandError {
                code: "busy".into(),
                message: "该本地转录任务正在运行。".into(),
            });
        }
        let cancel = LocalCancellation::default();
        self.pre_cancelled.retain(|_, time| time.elapsed() < Duration::from_secs(60));
        if self.pre_cancelled.remove(id).is_some() {
            cancel.cancel();
        }
        self.active.insert(id.into(), cancel.clone());
        Ok(cancel)
    }

    fn cancel(&mut self, id: String) {
        if let Some(cancel) = self.active.get(&id) {
            cancel.cancel();
        } else {
            self.pre_cancelled.retain(|_, time| time.elapsed() < Duration::from_secs(60));
            if self.pre_cancelled.len() < 64 {
                self.pre_cancelled.insert(id, Instant::now());
            }
        }
    }
}

fn validate_request_id(request_id: Option<&str>) -> Result<(), CommandError> {
    if request_id.is_some_and(|id| {
        id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    }) {
        return Err(CommandError {
            code: "invalid_request".into(),
            message: "本地转录任务标识无效。".into(),
        });
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_local_transcription(request_id: String) -> Result<(), CommandError> {
    validate_request_id(Some(&request_id))?;
    LOCAL_TASKS
        .lock()
        .map_err(|_| CommandError {
            code: "internal_error".into(),
            message: "无法取消本地转录任务。".into(),
        })?
        .cancel(request_id);
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScopedProgress<'a> {
    request_id: &'a str,
    progress: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScopedSegment<'a> {
    request_id: &'a str,
    segment: &'a Segment,
}

/// Legacy callers keep their existing events; the main queue receives task-scoped copies.
pub(crate) struct TranscriptionEvents {
    app: tauri::AppHandle,
    request_id: Option<String>,
}

impl TranscriptionEvents {
    pub(crate) fn new(app: tauri::AppHandle, request_id: Option<String>) -> Result<Self, CommandError> {
        validate_request_id(request_id.as_deref())?;
        Ok(Self { app, request_id })
    }

    fn abort_event(&self) -> String {
        abort_event(self.request_id.as_deref())
    }

    pub(crate) fn listen_for_abort(&self) -> Result<TranscriptionAbort, CommandError> {
        let cancel = if let Some(id) = self.request_id.as_deref() {
            LOCAL_TASKS
                .lock()
                .map_err(|_| CommandError {
                    code: "internal_error".into(),
                    message: "无法注册本地转录任务。".into(),
                })?
                .begin(id)?
        } else {
            LocalCancellation::default()
        };
        let cancel_event = cancel.clone();
        let listener = self.app.listen(self.abort_event(), move |_| {
            cancel_event.cancel();
        });
        Ok(TranscriptionAbort {
            app: self.app.clone(),
            listener,
            request_id: self.request_id.clone(),
            aborted: cancel.aborted,
            cancelled: cancel.token,
        })
    }

    pub(crate) fn progress(&self, progress: f64) {
        let _ = set_progress_bar(&self.app, Some(progress));
        if let Some(request_id) = self.request_id.as_deref() {
            self.app
                .emit_to("main", "local_transcribe_progress", ScopedProgress { request_id, progress })
                .log_error();
        }
    }

    pub(crate) fn segment(&self, segment: &Segment) {
        self.app.emit_to("main", "new_segment", segment).log_error();
        if let Some(request_id) = self.request_id.as_deref() {
            self.app
                .emit_to("main", "local_transcribe_segment", ScopedSegment { request_id, segment })
                .log_error();
        }
    }

    pub(crate) fn clear_progress(&self) {
        let _ = set_progress_bar(&self.app, None);
    }
}

fn abort_event(request_id: Option<&str>) -> String {
    request_id.map_or_else(|| "abort_transcribe".into(), |id| format!("abort_transcribe:{id}"))
}

fn cancelled_error() -> CommandError {
    CommandError {
        code: "cancelled".into(),
        message: "本地转录已取消。".into(),
    }
}

pub(crate) struct TranscriptionAbort {
    app: tauri::AppHandle,
    listener: tauri::EventId,
    request_id: Option<String>,
    pub(crate) aborted: Arc<AtomicBool>,
    cancelled: CancellationToken,
}

impl Drop for TranscriptionAbort {
    fn drop(&mut self) {
        self.app.unlisten(self.listener);
        if let Some(id) = self.request_id.as_deref() {
            if let Ok(mut tasks) = LOCAL_TASKS.lock() {
                tasks.active.remove(id);
            }
        }
    }
}

/// Turn a transcription failure into something diagnosable: a send failure or a
/// mid-stream decode error is usually the sidecar dying, and only the child
/// itself knows the exit code, the signal, and what it printed on the way out.
async fn transcribe_error(server_state: &State<'_, Mutex<ServerState>>, error: eyre::Error) -> CommandError {
    if let Some(api_error) = error.downcast_ref::<crate::server::ServerApiError>() {
        return CommandError {
            code: api_error.code.clone(),
            message: api_error.message.clone(),
        };
    }
    match crate::server::death_report(server_state, SERVER_DIED).await {
        Some(message) => CommandError {
            code: "internal_error".to_string(),
            message,
        },
        None => {
            let mut command_error = CommandError::from(error);
            let stderr = crate::server::recent_stderr(server_state).await;
            if !stderr.is_empty() {
                command_error.message.push_str(&format!("\n\nvibe-server stderr: {stderr}"));
            }
            command_error
        }
    }
}

#[tauri::command]
pub async fn transcribe(
    app_handle: tauri::AppHandle,
    options: TranscribeOptions,
    request_id: Option<String>,
    server_state: State<'_, Mutex<ServerState>>,
) -> Result<Transcript, CommandError> {
    validate_request_id(request_id.as_deref())?;
    // Validate file exists before attempting transcription
    let audio_path = PathBuf::from(&options.path);
    if !audio_path.exists() {
        return Err(CommandError {
            code: "invalid_request".to_string(),
            message: format!("Audio file not found: {}", options.path),
        });
    }
    if !audio_path.is_file() {
        return Err(CommandError {
            code: "invalid_request".to_string(),
            message: format!("Path is not a file: {}", options.path),
        });
    }

    let events = TranscriptionEvents::new(app_handle.clone(), request_id)?;
    let abort = events.listen_for_abort()?;
    let state = tokio::select! {
        biased;
        _ = abort.cancelled.cancelled() => return Err(cancelled_error()),
        state = server_state.lock() => state,
    };
    let qwen_model = state.qwen_model.clone();
    drop(state);
    if let Some(model_path) = qwen_model {
        return crate::qwen::transcribe(app_handle, options, model_path, events, abort).await;
    }

    let (client, base_url) = {
        let state = tokio::select! {
            biased;
            _ = abort.cancelled.cancelled() => return Err(cancelled_error()),
            state = server_state.lock() => state,
        };
        let process = state.process.as_ref().ok_or_else(|| CommandError {
            code: "no_model".to_string(),
            message: "Please load model first".to_string(),
        })?;
        (process.client(), process.base_url())
    }; // lock released here, before any I/O

    let start = std::time::Instant::now();

    let stream_result = tokio::select! {
        biased;
        _ = abort.cancelled.cancelled() => {
            events.clear_progress();
            return Ok(Transcript { processing_time_sec: start.elapsed().as_secs(), segments: Vec::new() });
        }
        result = crate::server::ServerProcess::transcribe_stream(&client, &base_url, &options) => result,
    };
    let stream = match stream_result {
        Ok(stream) => stream,
        Err(e) => return Err(transcribe_error(&server_state, e).await),
    };

    tokio::pin!(stream);

    let mut segments = Vec::new();
    let mut completed = false;

    loop {
        let event_result = tokio::select! {
            biased;
            _ = abort.cancelled.cancelled() => {
                tracing::debug!("transcription aborted by user");
                break;
            }
            next = stream.next() => match next {
                Some(event) => event,
                None => break,
            },
        };

        match event_result {
            Ok(event) => match event {
                ServerEvent::Progress { progress } => {
                    events.progress(progress.into());
                }
                ServerEvent::Segment {
                    start,
                    end,
                    text,
                    speaker,
                } => {
                    let segment = Segment {
                        start: (start * 100.0) as i64,
                        stop: (end * 100.0) as i64,
                        text,
                        speaker,
                    };
                    events.segment(&segment);
                    segments.push(segment);
                }
                ServerEvent::Result { .. } => {
                    tracing::debug!("transcription complete");
                    completed = true;
                }
                ServerEvent::Error { code, message } => {
                    tracing::error!("vibe-server transcription error: {}", message);
                    events.clear_progress();
                    return Err(CommandError {
                        code: code.unwrap_or_else(|| "internal_error".to_string()),
                        message,
                    });
                }
            },
            Err(e) => {
                tracing::error!("stream error: {:?}", e);
                events.clear_progress();
                return Err(transcribe_error(&server_state, e).await);
            }
        }
    }

    events.clear_progress();

    if !abort.aborted.load(Ordering::Acquire) && !completed {
        // A stream that just stops is almost always the sidecar dying under it;
        // say how it died rather than reporting a truncated stream.
        let message = crate::server::death_report(&server_state, SERVER_DIED)
            .await
            .unwrap_or_else(|| "vibe-server transcription stream ended before completion".to_string());
        return Err(CommandError {
            code: "internal_error".to_string(),
            message,
        });
    }

    let elapsed = start.elapsed();
    let transcript = Transcript {
        processing_time_sec: elapsed.as_secs(),
        segments,
    };

    Ok(transcript)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn request_ids_are_bounded_event_identifiers_and_legacy_abort_is_preserved() {
        assert!(validate_request_id(None).is_ok());
        for id in ["job-1", "job-123", "recording_job-2"] {
            validate_request_id(Some(id)).unwrap();
            assert_eq!(abort_event(Some(id)), format!("abort_transcribe:{id}"));
        }
        assert_eq!(abort_event(None), "abort_transcribe");
        for id in ["", "job:1", "../job", "job\n1", "job 1", "任务", &"a".repeat(129)] {
            assert_eq!(validate_request_id(Some(id)).unwrap_err().code, "invalid_request");
        }
        validate_request_id(Some(&"a".repeat(128))).unwrap();
    }

    #[test]
    fn scoped_payloads_keep_the_request_identity_beside_each_progress_and_segment() {
        let progress = serde_json::to_value(ScopedProgress {
            request_id: "job-2",
            progress: 42.5,
        })
        .unwrap();
        assert_eq!(progress, json!({"requestId": "job-2", "progress": 42.5}));
        let segment = Segment {
            start: 10,
            stop: 20,
            text: "第二个任务".into(),
            speaker: None,
        };
        let event = serde_json::to_value(ScopedSegment {
            request_id: "job-2",
            segment: &segment,
        })
        .unwrap();
        assert_eq!(
            event,
            json!({"requestId": "job-2", "segment": {"start": 10, "stop": 20, "text": "第二个任务"}})
        );
    }

    #[test]
    fn cancellation_before_and_after_registration_is_scoped_and_consumed_once() {
        let mut tasks = LocalTasks::default();
        tasks.cancel("job-1".into());
        let first = tasks.begin("job-1").unwrap();
        let second = tasks.begin("job-2").unwrap();
        assert!(first.token.is_cancelled());
        assert!(first.aborted.load(Ordering::Acquire));
        assert!(!second.token.is_cancelled());
        assert_eq!(tasks.begin("job-1").err().unwrap().code, "busy");
        tasks.active.remove("job-1");
        let replacement = tasks.begin("job-1").unwrap();
        assert!(!replacement.token.is_cancelled());
        tasks.cancel("job-2".into());
        assert!(second.token.is_cancelled());
        assert!(!replacement.token.is_cancelled());
    }

    #[test]
    fn unmatched_early_cancellations_expire_and_have_a_fixed_memory_bound() {
        let mut tasks = LocalTasks::default();
        tasks
            .pre_cancelled
            .insert("job-old".into(), Instant::now() - Duration::from_secs(61));
        assert!(!tasks.begin("job-old").unwrap().token.is_cancelled());
        for index in 0..100 {
            tasks.cancel(format!("job-{index}"));
        }
        assert_eq!(tasks.pre_cancelled.len(), 64);
    }
}
