//! Authenticated phone PCM is proxied through the same cloud driver as desktop recording.
use super::{
    protocol::{HandoffCompletion, HandoffEvent, HandoffHeader},
    transfer::{reserve_recording_file, HandoffHandler, TransferError},
};
use crate::{
    cloud_asr::live::{self, ExternalSnapshot, MAX_PCM_FRAME_BYTES},
    transcript::Segment,
};
use std::{io::BufWriter, path::PathBuf, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::{mpsc, watch},
    time::{timeout, Instant},
};

const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const WRITE_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_DURATION: Duration = Duration::from_secs(4 * 3600);
pub(super) const MAX_PCM_BYTES: u64 = 4 * 3600 * 16000 * 2;

pub(super) fn capabilities() -> HandoffEvent {
    HandoffEvent::Capabilities {
        model_loaded: true,
        model_name: Some(live::REALTIME_MODEL.into()),
        languages: live::realtime_languages(),
        language_detection: true,
        translation: false,
        max_audio_bytes: MAX_PCM_BYTES,
        realtime: true,
    }
}

fn validate_header(header: &HandoffHeader) -> Result<(), TransferError> {
    if header.mime.as_deref() != Some("audio/pcm") || header.sample_rate != Some(16000) || header.channels != Some(1) {
        return Err(TransferError::new(
            "invalid_request",
            "实时录音需要 16 kHz、单声道、小端 PCM16 音频，请更新手机网页。",
        ));
    }
    if header.translate == Some(true) {
        return Err(TransferError::new("invalid_request", "手机实时转录不支持翻译。"));
    }
    Ok(())
}

impl HandoffHandler {
    pub(super) async fn handle_realtime(
        &self,
        send: &mut iroh::endpoint::SendStream,
        recv: &mut iroh::endpoint::RecvStream,
        header: HandoffHeader,
    ) -> Result<(), TransferError> {
        // This operation is reached only inside transfer's authorization / revocation guard.
        validate_header(&header)?;
        self.emit_activity("loading_model", Some("正在连接百炼实时转录…".into()));
        let mut session = live::start_external(self.app_handle.clone(), header.lang.clone())
            .await
            .map_err(|error| TransferError::new(&error.code, error.message))?;
        let audio = session
            .audio
            .take()
            .ok_or_else(|| TransferError::new("internal_error", "实时音频通道未就绪。"))?;
        let (path, file) = reserve_recording_file(Some("phone.wav"))?;
        let mut recording = Recording::new(path, file, Some(self.clone()), header.lang)?;
        recording.updates = Some(session.updates.clone());
        self.emit_activity("transcribing", Some("手机实时转录中".into()));
        let started = Instant::now();
        let outcome = relay(send, recv, audio, &mut session.updates, &mut recording, IDLE_TIMEOUT).await;
        // Dropping ExternalSession cancels cloud work even if revocation drops this future.
        drop(session);
        recording.finalize()?;
        outcome?;
        let text = recording
            .segments
            .iter()
            .map(|segment| segment.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        let event = HandoffEvent::Done {
            text,
            processing_time_sec: started.elapsed().as_secs(),
            saved_path: Some(recording.path.to_string_lossy().into_owned()),
        };
        // Persist on the desktop even if the final phone write fails.
        recording.complete = true;
        self.emit_done(recording.completion(false));
        send_event(send, &event).await
    }
}

/// A drop guard seals the WAV and preserves confirmed text when revoke/stop cancels the future.
struct Recording {
    path: PathBuf,
    writer: Option<hound::WavWriter<BufWriter<std::fs::File>>>,
    handler: Option<HandoffHandler>,
    language: Option<String>,
    segments: Vec<Segment>,
    total: u64,
    pending: Option<u8>,
    complete: bool,
    save_failed: bool,
    updates: Option<watch::Receiver<ExternalSnapshot>>,
}

impl Recording {
    fn new(
        path: PathBuf,
        file: std::fs::File,
        handler: Option<HandoffHandler>,
        language: Option<String>,
    ) -> Result<Self, TransferError> {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let writer = hound::WavWriter::new(BufWriter::new(file), spec)
            .map_err(|_| TransferError::new("recording_write", "无法保存手机录音。"))?;
        Ok(Self {
            path,
            writer: Some(writer),
            handler,
            language,
            segments: Vec::new(),
            total: 0,
            pending: None,
            complete: false,
            save_failed: false,
            updates: None,
        })
    }

    // TCP/QUIC reads need not end on sample boundaries; retain one odd byte for the next read.
    fn append(&mut self, bytes: &[u8]) -> Result<Vec<u8>, TransferError> {
        if self.total.saturating_add(bytes.len() as u64) > MAX_PCM_BYTES {
            return Err(TransferError::new(
                "payload_too_large",
                "手机实时录音达到 4 小时音频上限，请结束后重新录音。",
            ));
        }
        self.total += bytes.len() as u64;
        let mut frame = Vec::with_capacity(bytes.len() + 1);
        if let Some(byte) = self.pending.take() {
            frame.push(byte);
        }
        frame.extend_from_slice(bytes);
        if frame.len() % 2 != 0 {
            self.pending = frame.pop();
        }
        let writer = self
            .writer
            .as_mut()
            .ok_or_else(|| TransferError::new("recording_write", "手机录音文件已关闭。"))?;
        for sample in frame.chunks_exact(2) {
            writer
                .write_sample(i16::from_le_bytes([sample[0], sample[1]]))
                .map_err(|_| TransferError::new("recording_write", "无法保存手机录音，请检查可用空间。"))?;
        }
        Ok(frame)
    }

    fn eof(&self) -> Result<(), TransferError> {
        if self.total == 0 || self.pending.is_some() {
            return Err(TransferError::new("invalid_request", "手机音频为空或 PCM 样本不完整。"));
        }
        Ok(())
    }

    fn finalize(&mut self) -> Result<(), TransferError> {
        if let Some(writer) = self.writer.take() {
            if writer.finalize().is_err() {
                self.save_failed = true;
            }
        }
        if self.save_failed {
            return Err(TransferError::new(
                "recording_write",
                "手机录音文件保存未完成，请检查可用空间。",
            ));
        }
        Ok(())
    }

    fn completion(&self, interrupted: bool) -> HandoffCompletion {
        HandoffCompletion {
            name: if interrupted {
                "手机录音（未完成）"
            } else {
                "手机录音"
            }
            .into(),
            saved_path: self.path.to_string_lossy().into_owned(),
            segments: self.segments.clone(),
            language: self.language.clone(),
            model_path: None,
            transcription_source: Some(serde_json::json!({
                "provider": "aliyun", "model": live::REALTIME_MODEL, "region": "cn-beijing"
            })),
        }
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        // Revocation can cancel a pending audio/write await before relay observes the next snapshot.
        if let Some(updates) = &self.updates {
            self.segments = updates.borrow().segments.clone();
        }
        // Synchronous finalization is small and cancellation-safe, including runtime shutdown.
        let saved = self.finalize().is_ok();
        if saved && !self.complete && self.total > 0 {
            if let Some(handler) = &self.handler {
                handler.emit_done(self.completion(true));
            }
        }
    }
}

async fn send_event<W: AsyncWrite + Unpin>(send: &mut W, event: &HandoffEvent) -> Result<(), TransferError> {
    timeout(WRITE_TIMEOUT, send.write_all(event.to_line().as_bytes()))
        .await
        .map_err(|_| TransferError::new("transport_timeout", "手机接收文字超时，录音和定稿已保留。"))?
        .map_err(|_| TransferError::new("transport", "手机连接已断开，录音和定稿已保留。"))
}

async fn relay<R: AsyncRead + Unpin, W: AsyncWrite + Unpin>(
    send: &mut W,
    recv: &mut R,
    audio: mpsc::Sender<Vec<u8>>,
    updates: &mut watch::Receiver<ExternalSnapshot>,
    recording: &mut Recording,
    idle_timeout: Duration,
) -> Result<(), TransferError> {
    let mut audio = Some(audio);
    let mut buffer = [0; MAX_PCM_FRAME_BYTES];
    let idle = tokio::time::sleep(idle_timeout);
    let lifetime = tokio::time::sleep(MAX_DURATION);
    tokio::pin!(idle, lifetime);
    send_event(send, &HandoffEvent::Accepted).await?;
    let mut publish = true;
    loop {
        if publish {
            let snapshot = updates.borrow_and_update().clone();
            let completed = publish_snapshot(send, snapshot, recording).await?;
            if completed {
                if audio.is_some() {
                    return Err(TransferError::new("cloud_protocol", "实时识别提前结束，请重新录音。"));
                }
                return Ok(());
            }
            publish = false;
        }
        // Read audio concurrently with result updates. Bounded send waits enforce backpressure.
        tokio::select! {
            biased;
            changed = updates.changed() => {
                changed.map_err(|_| TransferError::new("cloud_network", "实时识别连接已关闭。"))?;
                publish = true;
            }
            _ = &mut lifetime => return Err(TransferError::new("duration_limit", "手机实时录音达到 4 小时，请结束后重新录音。")),
            _ = &mut idle => return Err(TransferError::new("transport_timeout", "等待手机音频或最终结果超时，录音和定稿已保留。")),
            read = recv.read(&mut buffer), if audio.is_some() => {
                let read = read.map_err(|_| TransferError::new("transport", "手机音频传输中断，已接收的录音和定稿会保留。"))?;
                idle.as_mut().reset(Instant::now() + idle_timeout);
                if read == 0 {
                    recording.eof()?;
                    drop(audio.take());
                    send_event(send, &HandoffEvent::status("finalizing")).await?;
                } else {
                    let frame = recording.append(&buffer[..read])?;
                    if !frame.is_empty() {
                        let sender = audio.as_ref().expect("read branch requires an open sender");
                        timeout(WRITE_TIMEOUT, sender.send(frame)).await
                            .map_err(|_| TransferError::new("cloud_backpressure", "实时音频发送超时，录音已保留。"))?
                            .map_err(|_| TransferError::new("cloud_network", "百炼实时连接已关闭，录音已保留。"))?;
                    }
                }
            }
        }
    }
}

async fn publish_snapshot<W: AsyncWrite + Unpin>(
    send: &mut W,
    snapshot: ExternalSnapshot,
    recording: &mut Recording,
) -> Result<bool, TransferError> {
    recording.segments = snapshot.segments;
    if snapshot.stage == "error" {
        send_event(
            send,
            &HandoffEvent::Realtime {
                segments: recording.segments.clone(),
                partial: String::new(),
            },
        )
        .await?;
        return Err(TransferError::new(
            snapshot
                .failure
                .as_ref()
                .map(|error| error.code.as_str())
                .unwrap_or("cloud_network"),
            snapshot
                .error
                .unwrap_or_else(|| "百炼实时转录已中断，录音和定稿已保留。".into()),
        ));
    }
    let completed = snapshot.stage == "completed";
    send_event(
        send,
        &HandoffEvent::Realtime {
            segments: recording.segments.clone(),
            partial: if completed { String::new() } else { snapshot.partial },
        },
    )
    .await?;
    Ok(completed)
}

#[cfg(test)]
#[path = "realtime_tests.rs"]
mod tests;
