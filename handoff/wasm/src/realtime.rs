//! Full duplex phone PCM transport. Dropping either side closes the QUIC
//! connection; no failed live session is retried or converted to a file job.
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use async_channel::Sender;
use js_sys::Uint8Array;
use n0_future::{future, task, time::timeout, FutureExt, StreamExt};
use serde_json::{json, Value};
use wasm_bindgen::JsCast;
use wasm_streams::{readable::sys::ReadableStream as JsReadableStream, ReadableStream};

use super::{connect, encode_header, into_js_readable_stream, parse_endpoint_id, write_header, Lines};
use iroh::{endpoint::Connection, Endpoint, EndpointId};

const SESSION_BYTES: usize = 16_000 * 2 * 3_600;
const FRAME_BYTES: usize = 6_400;

pub(super) fn start(
    endpoint: Endpoint,
    endpoint_id: String,
    token: String,
    lang: Option<String>,
    audio: JsReadableStream,
) -> Result<JsReadableStream> {
    let endpoint_id = parse_endpoint_id(&endpoint_id)?;
    let header = encode_header(&json!({
        "op": "realtime", "token": token, "lang": lang,
        "mime": "audio/pcm", "sampleRate": 16000, "channels": 1,
    }))?;
    // A stalled UI must not accumulate full transcript snapshots indefinitely.
    let (tx, rx) = async_channel::bounded::<Value>(2);
    task::spawn(async move {
        let work = transfer(endpoint, endpoint_id, header, audio, &tx);
        let abandoned = async {
            tx.closed().await;
            Ok(())
        };
        if let Err(err) = timeout(Duration::from_secs(3_660), work.or(abandoned))
            .await
            .map_err(|_| anyhow!("实时转录超过一小时，请开始新的录音"))
            .and_then(|result| result)
        {
            let _ = tx
                .send(json!({"type":"error", "code":"transport", "message":err.to_string()}))
                .await;
        }
        tx.close();
    });
    Ok(into_js_readable_stream(rx))
}

/// Closing on drop also covers cancellation while opening or writing streams.
struct CloseConnection(Connection);
impl Drop for CloseConnection {
    fn drop(&mut self) {
        self.0.close(0u32.into(), b"phone realtime ended");
    }
}

async fn transfer(
    endpoint: Endpoint,
    endpoint_id: EndpointId,
    header: Vec<u8>,
    audio: JsReadableStream,
    tx: &Sender<Value>,
) -> Result<()> {
    // Taking the reader before connecting makes every failure drop/cancel it.
    let mut audio = ReadableStream::from_raw(audio)
        .try_into_stream()
        .map_err(|_| anyhow!("无法读取麦克风音频流"))?;
    let conn = CloseConnection(
        timeout(Duration::from_secs(25), connect(&endpoint, endpoint_id))
            .await
            .context("连接电脑超时")??,
    );
    let (mut send, mut recv) = timeout(Duration::from_secs(10), conn.0.open_bi())
        .await
        .context("建立实时连接超时")?
        .context("无法建立实时连接")?;
    timeout(Duration::from_secs(10), write_header(&mut send, &header))
        .await
        .context("发送实时请求超时")??;

    let upload = async {
        let mut total = 0usize;
        while let Some(chunk) = timeout(Duration::from_secs(45), audio.next())
            .await
            .context("麦克风长时间没有发送音频")?
        {
            let raw = chunk.map_err(|_| anyhow!("麦克风音频流中断"))?;
            let raw = raw.dyn_into::<Uint8Array>().map_err(|_| anyhow!("音频帧必须为 Uint8Array"))?;
            let len = raw.length() as usize;
            anyhow::ensure!(len > 0 && len <= FRAME_BYTES && len % 2 == 0, "音频帧格式或大小无效");
            total += len;
            anyhow::ensure!(total <= SESSION_BYTES, "实时录音最多支持一小时");
            let bytes = raw.to_vec();
            timeout(Duration::from_secs(10), send.write_all(&bytes))
                .await
                .context("音频发送超时，请检查电脑连接")?
                .context("音频发送失败")?;
        }
        send.finish().context("无法结束音频发送")?;
        // EOF only closes our sending side. Keep reading the cloud's tail.
        future::pending::<Result<()>>().await
    };
    let receive = async {
        let mut lines = Lines::new(&mut recv);
        while let Some(value) = lines.next_line().await? {
            let terminal = matches!(value.get("type").and_then(Value::as_str), Some("done" | "error"));
            tx.send(value).await.map_err(|_| anyhow!("手机已关闭实时转录"))?;
            if terminal {
                return Ok(());
            }
        }
        Err(anyhow!("电脑连接中断，已收到的定稿仍可复制"))
    };
    upload.or(receive).await
}
