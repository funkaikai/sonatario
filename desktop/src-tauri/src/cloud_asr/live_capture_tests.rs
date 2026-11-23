use super::*;

fn packet(source: usize, start: u64, rate: u32, channels: u16, samples: Vec<f32>) -> Packet {
    Packet {
        source,
        start,
        rate,
        channels,
        samples,
    }
}

fn samples(bytes: &[u8]) -> Vec<i16> {
    bytes
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
        .collect()
}

#[test]
fn resampling_is_independent_of_driver_callback_boundaries() {
    let input: Vec<_> = (0..48_000 * 2).map(|index| ((index / 2) as f32 * 0.03).sin()).collect();
    let mut full = Resampler::new(48_000, 2);
    let mut expected = full.push(&input);
    expected.extend(full.finish());
    let mut split = Resampler::new(48_000, 2);
    let mut actual = Vec::new();
    // Odd-sized chunks also carry an incomplete stereo frame into the next callback.
    for chunk in input.chunks(337) {
        actual.extend(split.push(chunk));
    }
    actual.extend(split.finish());
    assert_eq!(actual, expected);
    assert_eq!(actual.len(), 16_000);
}

#[test]
fn eight_kilohertz_is_upsampled_and_stereo_is_averaged() {
    let mut resampler = Resampler::new(8_000, 2);
    let mut output = resampler.push(&[0.0, 0.0, 1.0, 0.0, 1.0, 1.0]);
    output.extend(resampler.finish());
    assert_eq!(output, [0.0, 0.25, 0.5, 0.75, 1.0, 1.0]);
}

#[test]
fn downsampling_filters_high_frequencies_before_decimation() {
    let rms = |frequency: f32| {
        let input: Vec<_> = (0..48_000)
            .map(|index| (2.0 * std::f32::consts::PI * frequency * index as f32 / 48_000.0).sin())
            .collect();
        let mut resampler = Resampler::new(48_000, 1);
        let output = resampler.push(&input);
        (output[100..].iter().map(|value| value * value).sum::<f32>() / (output.len() - 100) as f32).sqrt()
    };
    assert!(rms(12_000.0) < rms(1_000.0) / 5.0);
}

#[test]
fn mixing_two_sources_preserves_duration_instead_of_interleaving_audio() {
    let mut mixer = Mixer::default();
    assert!(mixer.push(packet(0, 0, 16_000, 1, vec![0.5; 1_600])));
    assert!(mixer.push(packet(1, 0, 16_000, 1, vec![0.25; 1_600])));
    mixer.finish();
    let output = samples(&mixer.frame(mixer.end()));
    assert_eq!(output.len(), 1_600);
    assert!(output.iter().all(|sample| *sample == 12_288));
    assert_eq!(mixer.cursor, mixer.end());
}

#[test]
fn source_offsets_are_kept_on_the_same_timeline() {
    let mut mixer = Mixer::default();
    assert!(mixer.push(packet(0, 0, 16_000, 1, vec![0.5; 4])));
    assert!(mixer.push(packet(1, 2, 16_000, 1, vec![0.25; 4])));
    assert_eq!(
        samples(&mixer.frame(mixer.end())),
        [8_192, 8_192, 12_288, 12_288, 4_096, 4_096]
    );
}

#[test]
fn driver_stalls_are_reported_instead_of_time_shifting_late_audio() {
    let mut mixer = Mixer::default();
    assert!(mixer.push(packet(0, 0, 16_000, 1, vec![0.5; 4])));
    mixer.frame(10);
    assert!(!mixer.push(packet(0, 0, 16_000, 1, vec![0.5; 4])));
}

#[test]
fn bad_float_samples_cannot_poison_following_audio() {
    let mut mixer = Mixer::default();
    assert!(mixer.push(packet(0, 0, 16_000, 1, vec![f32::NAN, f32::INFINITY, 2.0, -2.0, 0.5])));
    assert_eq!(samples(&mixer.frame(mixer.end())), [0, 0, 32_767, -32_768, 16_384]);
}

fn capture(raw_queue: usize) -> (Arc<Capture>, Receiver<Packet>) {
    let (raw, receiver) = mpsc::sync_channel(raw_queue);
    (
        Arc::new(Capture {
            raw,
            stopped: AtomicBool::new(false),
            failed: AtomicBool::new(false),
            source_count: AtomicUsize::new(1),
            queued_samples: AtomicUsize::new(0),
            active_callbacks: AtomicUsize::new(0),
            created: Instant::now(),
            origin_ns: AtomicU64::new(u64::MAX),
        }),
        receiver,
    )
}

fn audio_tap(capture: Arc<Capture>) -> AudioTap {
    AudioTap {
        capture,
        source: 0,
        rate: 16_000,
        channels: 1,
        start: None,
    }
}

#[test]
fn stopping_drains_driver_buffers_and_flushes_a_short_tail() {
    let (capture, receiver) = capture(8);
    let mut tap = audio_tap(capture.clone());
    tap.push(&[16_384i16; 137]);
    capture.stopped.store(true, Ordering::Release);
    let (sender, mut output) = tokio::sync::mpsc::channel(8);
    mix_worker(capture.clone(), receiver, sender);
    let bytes = output.try_recv().unwrap();
    assert_eq!(samples(&bytes), [16_384; 137]);
    assert!(matches!(
        output.try_recv(),
        Err(tokio::sync::mpsc::error::TryRecvError::Disconnected)
    ));
    assert!(!capture.failed.load(Ordering::Acquire));
}

#[test]
fn full_driver_queue_fails_immediately_without_blocking_the_callback() {
    let (capture, _receiver) = capture(1);
    let mut tap = audio_tap(capture.clone());
    tap.push(&[0i16; 160]);
    tap.push(&[0i16; 160]);
    assert!(capture.failed.load(Ordering::Acquire));
    assert!(capture.stopped.load(Ordering::Acquire));
}

#[test]
fn slow_network_backpressure_ends_cloud_capture_instead_of_losing_samples() {
    let (capture, receiver) = capture(8);
    let mut tap = audio_tap(capture.clone());
    tap.push(&[0i16; 3_200]);
    capture.stopped.store(true, Ordering::Release);
    let (sender, _output) = tokio::sync::mpsc::channel(1);
    mix_worker(capture.clone(), receiver, sender);
    assert!(capture.failed.load(Ordering::Acquire));
}

#[test]
fn closed_cloud_session_does_not_mark_local_recording_as_a_capture_failure() {
    let (capture, receiver) = capture(8);
    let mut tap = audio_tap(capture.clone());
    drop(receiver);
    tap.push(&[0i16; 160]);
    assert!(!capture.failed.load(Ordering::Acquire));
    assert!(capture.stopped.load(Ordering::Acquire));
}

#[test]
fn one_abnormally_large_callback_cannot_allocate_unbounded_memory() {
    let (capture, _receiver) = capture(8);
    let mut tap = audio_tap(capture.clone());
    tap.push(&vec![0i16; 16_001]);
    assert!(capture.failed.load(Ordering::Acquire));
    assert_eq!(capture.queued_samples.load(Ordering::Acquire), 0);
}

#[test]
fn total_driver_queue_memory_has_a_separate_byte_budget() {
    let (capture, _receiver) = capture(64);
    let mut tap = audio_tap(capture.clone());
    tap.rate = 384_000;
    tap.channels = 32;
    tap.push(&vec![0i16; MAX_RAW_SAMPLES + 1]);
    assert!(capture.failed.load(Ordering::Acquire));
    assert_eq!(capture.queued_samples.load(Ordering::Acquire), 0);
}

#[test]
fn a_silent_source_does_not_compress_the_other_sources_clock() {
    let mut mixer = Mixer::default();
    assert!(mixer.push(packet(0, 0, 16_000, 1, vec![0.5; 3_200])));
    assert!(mixer.push(packet(1, 0, 16_000, 1, vec![0.0; 3_200])));
    let first = mixer.frame(mixer.end());
    let second = mixer.frame(mixer.end());
    assert_eq!(first.len() + second.len(), 6_400);
    assert_eq!(mixer.cursor, 3_200);
}

#[test]
fn stop_waits_for_an_already_running_callback_to_enqueue_its_tail() {
    let (capture, receiver) = capture(8);
    capture.origin_ns.store(0, Ordering::Release);
    capture.active_callbacks.store(1, Ordering::Release);
    capture.stopped.store(true, Ordering::Release);
    let (sender, mut output) = tokio::sync::mpsc::channel(8);
    let worker_capture = capture.clone();
    let worker = std::thread::spawn(move || mix_worker(worker_capture, receiver, sender));
    capture.queued_samples.store(37, Ordering::Release);
    capture.raw.try_send(packet(0, 0, 16_000, 1, vec![0.5; 37])).unwrap();
    capture.active_callbacks.store(0, Ordering::Release);
    worker.join().unwrap();
    assert_eq!(samples(&output.try_recv().unwrap()), [16_384; 37]);
    assert!(!capture.failed.load(Ordering::Acquire));
}
