use super::{task::TaskContext, types::*};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};

fn audio_error(message: &str) -> CloudError {
    CloudError::new("cloud_invalid_audio", message)
}

pub fn limits(provider: ProviderId) -> (u64, u64) {
    match provider {
        ProviderId::Aliyun => (2 * 1024 * 1024 * 1024, 12 * 3600),
        ProviderId::Volcengine => (512 * 1024 * 1024, 5 * 3600),
        ProviderId::Tencent => (1024 * 1024 * 1024, 5 * 3600),
        ProviderId::Iflytek => (500 * 1024 * 1024, 5 * 3600),
    }
}

/// Stream conversion progress to obtain the decoded sample duration without loading audio in memory.
pub async fn prepare(ctx: &TaskContext, input: &Path, directory: &Path, ffmpeg: &Path) -> CloudResult<PreparedAudio> {
    ctx.check()?;
    let metadata = tokio::fs::metadata(input)
        .await
        .map_err(|_| audio_error("所选音视频文件不可读取。"))?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(audio_error("请选择非空的音视频文件。"));
    }
    let (max_bytes, max_seconds) = limits(ctx.provider);
    let output = directory.join("audio.mp3");
    let mut command = Command::new(ffmpeg);
    command
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i"])
        .arg(input)
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
            "-t",
        ])
        .arg((max_seconds + 1).to_string())
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(&output)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|_| audio_error("无法启动音频转换，请检查包内 FFmpeg。"))?;
    let stdout = child.stdout.take().ok_or_else(CloudError::protocol)?;
    let reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        let mut micros = 0u64;
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(value) = line.strip_prefix("out_time_us=") {
                micros = value.parse().unwrap_or(micros);
            }
        }
        micros
    });
    let status = tokio::select! {
        _=ctx.cancel.cancelled()=>{let _=child.kill().await;reader.abort();return Err(CloudError::cancelled());},
        _=tokio::time::sleep(Duration::from_secs(1800))=>{let _=child.kill().await;reader.abort();return Err(audio_error("音频准备超时，请选择较小文件。"));},
        result=child.wait()=>result.map_err(|_|audio_error("无法读取音频转换结果。"))?,
    };
    let duration_ms = reader.await.map_err(|_| audio_error("无法确定音频时长。"))? / 1000;
    ctx.check()?;
    let size = tokio::fs::metadata(&output)
        .await
        .map_err(|_| audio_error("音频转换未生成有效文件。"))?
        .len();
    if !status.success() || duration_ms == 0 || size == 0 {
        return Err(audio_error("无法读取可识别音轨，请检查文件格式或选择本地转录。"));
    }
    if duration_ms > max_seconds * 1000 || size > max_bytes {
        return Err(audio_error(
            "音频超过所选云服务的文件大小或时长上限，请选择较小文件或其他服务。",
        ));
    }
    Ok(PreparedAudio {
        path: output,
        duration_ms,
        size,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_util::sync::CancellationToken;
    #[tokio::test]
    async fn converts_real_audio_to_supported_compressed_mono_file() {
        let Some(ffmpeg) = crate::ffmpeg::find_ffmpeg_path() else {
            return;
        };
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source.wav");
        let mut writer = hound::WavWriter::create(
            &source,
            hound::WavSpec {
                channels: 1,
                sample_rate: 16000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for index in 0..16000 {
            writer
                .write_sample((((index as f32 * 440.0 * std::f32::consts::TAU / 16000.0).sin()) * 10000.0) as i16)
                .unwrap();
        }
        writer.finalize().unwrap();
        let ctx = TaskContext::new("audio-test".into(), ProviderId::Iflytek, None, CancellationToken::new()).unwrap();
        let audio = prepare(&ctx, &source, directory.path(), &ffmpeg).await.unwrap();
        assert!(audio.duration_ms >= 1000 && audio.duration_ms < 1200);
        assert!(audio.size > 0);
        assert_eq!(audio.path.extension().unwrap(), "mp3");
    }
}
