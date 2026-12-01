//! Non-blocking capture taps. A bounded worker mixes sources on one clock before PCM encoding.
use super::types::{CloudError, CloudResult};
use cpal::{FromSample, Sample};
use once_cell::sync::Lazy;
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc::{self, Receiver, SyncSender, TrySendError},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

const SAMPLE_RATE: u32 = 16_000;
const FRAME_SAMPLES: usize = 1_600;
const RAW_QUEUE: usize = 64;
const PCM_QUEUE: usize = 32;
const MAX_BUFFER_SAMPLES: usize = SAMPLE_RATE as usize * 2;
const MAX_RAW_SAMPLES: usize = 1_048_576;
const ALIGN_DELAY: Duration = Duration::from_millis(200);

static SESSIONS: Lazy<Mutex<HashMap<String, Arc<Capture>>>> = Lazy::new(|| Mutex::new(HashMap::new()));

struct Capture {
    raw: SyncSender<Packet>,
    stopped: AtomicBool,
    failed: AtomicBool,
    source_count: AtomicUsize,
    queued_samples: AtomicUsize,
    active_callbacks: AtomicUsize,
    created: Instant,
    origin_ns: AtomicU64,
}

impl Capture {
    fn fail(&self) {
        self.failed.store(true, Ordering::Release);
        self.stopped.store(true, Ordering::Release);
    }
}

struct Packet {
    source: usize,
    rate: u32,
    channels: u16,
    start: u64,
    samples: Vec<f32>,
}

/// Created only after the cloud session is accepted. No audio is collected here.
pub(crate) fn create(session_id: &str) -> CloudResult<tokio::sync::mpsc::Receiver<Vec<u8>>> {
    let mut sessions = SESSIONS.lock().map_err(|_| CloudError::protocol())?;
    if !sessions.is_empty() {
        return Err(CloudError::new("realtime_busy", "已有实时转录会话，请先结束当前录音。"));
    }
    let (raw, receiver) = mpsc::sync_channel(RAW_QUEUE);
    let (pcm, output) = tokio::sync::mpsc::channel(PCM_QUEUE);
    let capture = Arc::new(Capture {
        raw,
        stopped: AtomicBool::new(false),
        failed: AtomicBool::new(false),
        source_count: AtomicUsize::new(0),
        queued_samples: AtomicUsize::new(0),
        active_callbacks: AtomicUsize::new(0),
        created: Instant::now(),
        origin_ns: AtomicU64::new(u64::MAX),
    });
    let worker_capture = capture.clone();
    std::thread::Builder::new()
        .name("vibe-realtime-pcm".into())
        .spawn(move || mix_worker(worker_capture, receiver, pcm))
        .map_err(|_| CloudError::new("realtime_capture", "无法启动实时音频处理，请稍后重试。"))?;
    sessions.insert(session_id.into(), capture);
    Ok(output)
}

/// Stops accepting samples; the worker drains already accepted packets and flushes its tail.
pub(crate) fn stop(session_id: &str) {
    if let Ok(sessions) = SESSIONS.lock() {
        if let Some(capture) = sessions.get(session_id) {
            capture.stopped.store(true, Ordering::Release);
        }
    }
}

pub(crate) fn failed(session_id: &str) -> bool {
    SESSIONS
        .lock()
        .ok()
        .and_then(|sessions| sessions.get(session_id).map(|capture| capture.failed.load(Ordering::Acquire)))
        .unwrap_or(false)
}

/// Called by the network session after observing the failure flag and consuming its result.
pub(crate) fn release(session_id: &str) {
    if let Ok(mut sessions) = SESSIONS.lock() {
        if let Some(capture) = sessions.remove(session_id) {
            capture.stopped.store(true, Ordering::Release);
        }
    }
}

pub(crate) struct AudioTap {
    capture: Arc<Capture>,
    source: usize,
    rate: u32,
    channels: u16,
    start: Option<u64>,
}

pub(crate) struct CaptureError(Arc<Capture>);

impl CaptureError {
    pub(crate) fn fail(&self) {
        self.0.fail();
    }
}

pub(crate) fn tap(session_id: &str, sample_rate: u32, channels: u16) -> CloudResult<AudioTap> {
    if !(8_000..=384_000).contains(&sample_rate) || !(1..=32).contains(&channels) {
        return Err(CloudError::new("realtime_format", "该录音设备的采样格式暂不支持实时转录。"));
    }
    let capture = SESSIONS
        .lock()
        .map_err(|_| CloudError::protocol())?
        .get(session_id)
        .filter(|capture| !capture.stopped.load(Ordering::Acquire))
        .cloned()
        .ok_or_else(|| CloudError::new("realtime_session", "实时转录尚未准备就绪，请重新开始录音。"))?;
    let source = capture.source_count.fetch_add(1, Ordering::AcqRel);
    if source >= 2 {
        capture.fail();
        return Err(CloudError::new(
            "realtime_sources",
            "实时转录最多同时采集麦克风和一个系统声音设备。",
        ));
    }
    Ok(AudioTap {
        capture,
        source,
        rate: sample_rate,
        channels,
        start: None,
    })
}

impl AudioTap {
    /// This runs on cpal's callback: no network, global lock, wait, mixing or resampling.
    pub(crate) fn push<T>(&mut self, input: &[T])
    where
        T: Sample,
        f32: FromSample<T>,
    {
        struct CallbackGuard<'a>(&'a AtomicUsize);
        impl Drop for CallbackGuard<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::AcqRel);
            }
        }
        self.capture.active_callbacks.fetch_add(1, Ordering::AcqRel);
        let _callback = CallbackGuard(&self.capture.active_callbacks);
        if input.is_empty() || self.capture.stopped.load(Ordering::Acquire) {
            return;
        }
        // Cap an individual driver callback to one second, independent of channel count.
        if input.len() > self.rate as usize * usize::from(self.channels) {
            self.capture.fail();
            return;
        }
        let start = *self.start.get_or_insert_with(|| {
            let elapsed = self.capture.created.elapsed().as_nanos() as u64;
            let duration = input.len() as u64 * 1_000_000_000 / (u64::from(self.rate) * u64::from(self.channels));
            let beginning = elapsed.saturating_sub(duration);
            let origin = match self
                .capture
                .origin_ns
                .compare_exchange(u64::MAX, beginning, Ordering::AcqRel, Ordering::Acquire)
            {
                Ok(_) => beginning,
                Err(origin) => origin,
            };
            beginning.saturating_sub(origin) * u64::from(SAMPLE_RATE) / 1_000_000_000
        });
        let previous = self.capture.queued_samples.fetch_add(input.len(), Ordering::AcqRel);
        if previous.saturating_add(input.len()) > MAX_RAW_SAMPLES {
            self.capture.queued_samples.fetch_sub(input.len(), Ordering::AcqRel);
            self.capture.fail();
            return;
        }
        let samples = input.iter().map(|&sample| f32::from_sample(sample)).collect();
        let packet = Packet {
            source: self.source,
            rate: self.rate,
            channels: self.channels,
            start,
            samples,
        };
        match self.capture.raw.try_send(packet) {
            Ok(()) => (),
            Err(TrySendError::Full(packet)) => {
                self.capture.queued_samples.fetch_sub(packet.samples.len(), Ordering::AcqRel);
                self.capture.fail();
            }
            // Closing the cloud session must not stop or fail the local WAV recording.
            Err(TrySendError::Disconnected(packet)) => {
                self.capture.queued_samples.fetch_sub(packet.samples.len(), Ordering::AcqRel);
                self.capture.stopped.store(true, Ordering::Release);
            }
        }
    }

    pub(crate) fn error_flag(&self) -> CaptureError {
        CaptureError(self.capture.clone())
    }
}

/// Two cascaded Butterworth sections suppress high-frequency aliasing before downsampling.
struct LowPass {
    sections: [(f32, f32); 2],
    coefficients: [[f32; 5]; 2],
}

impl LowPass {
    fn new(rate: u32) -> Self {
        let omega = 2.0 * std::f64::consts::PI * 7_000.0 / f64::from(rate);
        let coefficients = [0.541_196_1, 1.306_563].map(|q| {
            let alpha = omega.sin() / (2.0 * q);
            let divisor = 1.0 + alpha;
            [
                ((1.0 - omega.cos()) / 2.0 / divisor) as f32,
                ((1.0 - omega.cos()) / divisor) as f32,
                ((1.0 - omega.cos()) / 2.0 / divisor) as f32,
                (-2.0 * omega.cos() / divisor) as f32,
                ((1.0 - alpha) / divisor) as f32,
            ]
        });
        Self {
            sections: [(0.0, 0.0); 2],
            coefficients,
        }
    }

    fn push(&mut self, mut sample: f32) -> f32 {
        for ((first, second), [b0, b1, b2, a1, a2]) in self.sections.iter_mut().zip(self.coefficients) {
            let output = b0 * sample + *first;
            *first = b1 * sample - a1 * output + *second;
            *second = b2 * sample - a2 * output;
            sample = output;
        }
        sample
    }
}

struct Resampler {
    rate: u32,
    channels: u16,
    channel_sum: f32,
    channel_count: u16,
    frames: u64,
    produced: u64,
    previous: f32,
    low_pass: Option<LowPass>,
}

impl Resampler {
    fn new(rate: u32, channels: u16) -> Self {
        Self {
            rate,
            channels,
            channel_sum: 0.0,
            channel_count: 0,
            frames: 0,
            produced: 0,
            previous: 0.0,
            low_pass: (rate > SAMPLE_RATE).then(|| LowPass::new(rate)),
        }
    }

    fn push(&mut self, input: &[f32]) -> Vec<f32> {
        let mut output =
            Vec::with_capacity(input.len() / usize::from(self.channels) * SAMPLE_RATE as usize / self.rate as usize + 2);
        for &sample in input {
            self.channel_sum += if sample.is_finite() { sample.clamp(-1.0, 1.0) } else { 0.0 };
            self.channel_count += 1;
            if self.channel_count != self.channels {
                continue;
            }
            let mut mono = self.channel_sum / f32::from(self.channels);
            self.channel_sum = 0.0;
            self.channel_count = 0;
            if let Some(filter) = &mut self.low_pass {
                mono = filter.push(mono);
            }
            if self.frames == 0 {
                output.push(mono);
                self.produced = 1;
            } else {
                while self.produced * u64::from(self.rate) <= self.frames * u64::from(SAMPLE_RATE) {
                    let numerator = self.produced * u64::from(self.rate) - (self.frames - 1) * u64::from(SAMPLE_RATE);
                    let fraction = numerator as f32 / SAMPLE_RATE as f32;
                    output.push(self.previous + (mono - self.previous) * fraction);
                    self.produced += 1;
                }
            }
            self.frames += 1;
            self.previous = mono;
        }
        output
    }

    fn finish(&mut self) -> Vec<f32> {
        let mut output = Vec::new();
        while self.produced * u64::from(self.rate) < self.frames * u64::from(SAMPLE_RATE) {
            output.push(self.previous);
            self.produced += 1;
        }
        output
    }
}

struct Source {
    resampler: Resampler,
    start: u64,
    written: u64,
    queued: VecDeque<f32>,
}

#[derive(Default)]
struct Mixer {
    sources: HashMap<usize, Source>,
    cursor: u64,
}

impl Mixer {
    fn push(&mut self, packet: Packet) -> bool {
        let source = self.sources.entry(packet.source).or_insert_with(|| Source {
            resampler: Resampler::new(packet.rate, packet.channels),
            start: packet.start,
            written: packet.start,
            queued: VecDeque::new(),
        });
        if source.start < self.cursor
            || source.start > source.written
            || source.resampler.rate != packet.rate
            || source.resampler.channels != packet.channels
        {
            return false;
        }
        let samples = source.resampler.push(&packet.samples);
        source.written += samples.len() as u64;
        source.queued.extend(samples);
        source.queued.len() <= MAX_BUFFER_SAMPLES
    }

    fn finish(&mut self) {
        for source in self.sources.values_mut() {
            let tail = source.resampler.finish();
            source.written += tail.len() as u64;
            source.queued.extend(tail);
        }
    }

    fn end(&self) -> u64 {
        self.sources
            .values()
            .map(|source| source.start + source.queued.len() as u64)
            .max()
            .unwrap_or(self.cursor)
    }

    fn frame(&mut self, end: u64) -> Vec<u8> {
        let count = (end.saturating_sub(self.cursor) as usize).min(FRAME_SAMPLES);
        let mut output = Vec::with_capacity(count * 2);
        for index in self.cursor..self.cursor + count as u64 {
            let mut sum = 0.0;
            for source in self.sources.values_mut() {
                if source.start == index {
                    sum += source.queued.pop_front().unwrap_or(0.0);
                    source.start += 1;
                }
            }
            let mixed = sum / self.sources.len().max(1) as f32;
            let sample = (mixed.clamp(-1.0, 1.0) * 32_768.0).round().clamp(-32_768.0, 32_767.0) as i16;
            output.extend_from_slice(&sample.to_le_bytes());
        }
        self.cursor += count as u64;
        output
    }
}

fn mix_worker(capture: Arc<Capture>, receiver: Receiver<Packet>, output: tokio::sync::mpsc::Sender<Vec<u8>>) {
    let mut mixer = Mixer::default();
    loop {
        let stopped = capture.stopped.load(Ordering::Acquire);
        if capture.failed.load(Ordering::Acquire) {
            return;
        }
        if !stopped {
            if let Ok(packet) = receiver.recv_timeout(Duration::from_millis(10)) {
                capture.queued_samples.fetch_sub(packet.samples.len(), Ordering::AcqRel);
                if !mixer.push(packet) {
                    capture.fail();
                    return;
                }
            }
        }
        while let Ok(packet) = receiver.try_recv() {
            capture.queued_samples.fetch_sub(packet.samples.len(), Ordering::AcqRel);
            if !mixer.push(packet) {
                capture.fail();
                return;
            }
        }
        let origin = capture.origin_ns.load(Ordering::Acquire);
        let drained = stopped && capture.active_callbacks.load(Ordering::Acquire) == 0;
        if stopped && !drained {
            std::thread::yield_now();
            continue;
        }
        // A callback may have enqueued its last packet after the first drain, just before
        // decrementing active_callbacks. Capture stop must flush that packet as well.
        if drained {
            while let Ok(packet) = receiver.try_recv() {
                capture.queued_samples.fetch_sub(packet.samples.len(), Ordering::AcqRel);
                if !mixer.push(packet) {
                    capture.fail();
                    return;
                }
            }
        }
        let end = if drained {
            mixer.finish();
            mixer.end()
        } else if origin != u64::MAX {
            let elapsed = capture
                .created
                .elapsed()
                .saturating_sub(Duration::from_nanos(origin))
                .saturating_sub(ALIGN_DELAY);
            (elapsed.as_nanos() * u128::from(SAMPLE_RATE) / 1_000_000_000) as u64
        } else {
            0
        };
        while end.saturating_sub(mixer.cursor) >= if drained { 1 } else { FRAME_SAMPLES as u64 } {
            if let Err(error) = output.try_send(mixer.frame(end)) {
                if matches!(error, tokio::sync::mpsc::error::TrySendError::Full(_)) {
                    capture.fail();
                }
                return;
            }
        }
        if drained {
            return;
        }
    }
}

#[cfg(test)]
#[path = "live_capture_tests.rs"]
mod tests;
