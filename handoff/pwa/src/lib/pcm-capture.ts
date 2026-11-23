/** A bounded, mono PCM microphone stream. Nothing is retained on the phone. */
export interface PcmCapture {
	stream: ReadableStream<Uint8Array>
	start(): void
	stop(): Promise<void>
	cancel(reason?: Error): Promise<void>
}

export function canCapturePcm(): boolean {
	return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined'
}

export async function createPcmCapture(signal: AbortSignal, onFailure: (error: Error) => void, onLimit?: () => void): Promise<PcmCapture> {
	// Construct/resume during the tap gesture, before getUserMedia's async prompt.
	const context = new AudioContext()
	const resumed = context.resume()
	let media: MediaStream | undefined
	let source: MediaStreamAudioSourceNode | undefined
	let node: AudioWorkletNode | undefined
	let sink: GainNode | undefined
	let controller: ReadableStreamDefaultController<Uint8Array>
	let ended = false
	let stopping: Promise<void> | undefined
	let stopped: (() => void) | undefined
	const cleanup = async () => {
		ended = true
		signal.removeEventListener('abort', aborted)
		for (const track of media?.getTracks() ?? []) { track.onended = null; track.stop() }
		source?.disconnect()
		node?.disconnect()
		if (node) node.port.onmessage = null
		if (node) node.onprocessorerror = null
		sink?.disconnect()
		await context.close().catch(() => undefined)
	}
	const cancel = async (reason = new Error('录音已取消')) => {
		if (ended) return
		controller?.error(reason)
		stopped?.()
		await cleanup()
	}
	const aborted = () => { void cancel(new Error('实时连接已结束')) }
	const fail = (error: Error) => { if (!ended) { onFailure(error); void cancel(error) } }
	const stream = new ReadableStream<Uint8Array>({
		start(next) { controller = next },
		cancel() { return cleanup() },
	}, { highWaterMark: 64_000, size: (chunk) => chunk.byteLength })
	signal.addEventListener('abort', aborted, { once: true })
	try {
		await resumed
		if (signal.aborted) throw new Error('录音已取消')
		media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: true } })
		if (signal.aborted || ended) throw new Error('录音已取消')
		await context.audioWorklet.addModule(new URL(`${import.meta.env.BASE_URL}pcm-worklet.js`, document.baseURI).href)
		if (signal.aborted || ended) throw new Error('录音已取消')
		node = new AudioWorkletNode(context, 'vibe-phone-pcm', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] })
		node.onprocessorerror = () => fail(new Error('浏览器音频处理已中断，请重新录音'))
		node.port.onmessage = ({ data }: MessageEvent) => {
			if (ended) return
			if (data.type === 'stopped') { stopped?.(); return }
			if (data.type === 'limit') { onLimit?.(); return }
			if (data.type === 'error') { fail(new Error(String(data.message))); return }
			if (data.type !== 'pcm' || !(data.buffer instanceof ArrayBuffer)) return
			const bytes = new Uint8Array(data.buffer)
			if ((controller.desiredSize ?? 0) < bytes.byteLength) {
				fail(new Error('网络发送音频过慢，录音已停止；已收到的定稿仍可复制'))
				return
			}
			controller.enqueue(bytes)
			node?.port.postMessage({ type: 'ack' })
		}
		for (const track of media.getTracks()) track.onended = () => fail(new Error('麦克风已断开，实时录音已停止'))
		source = context.createMediaStreamSource(media)
		sink = context.createGain()
		sink.gain.value = 0
		source.connect(node).connect(sink).connect(context.destination)
		return {
			stream,
			start() { if (!ended) node?.port.postMessage({ type: 'start' }) },
			stop() {
				if (stopping) return stopping
				stopping = (async () => {
					if (ended) return
					await new Promise<void>((resolve, reject) => {
						const timer = setTimeout(() => reject(new Error('录音尾帧未能完成发送')), 1500)
						stopped = () => { clearTimeout(timer); resolve() }
						node?.port.postMessage({ type: 'stop' })
					})
					if (!ended) controller.close()
					await cleanup()
				})().catch(async (error: unknown) => { await cancel(error instanceof Error ? error : new Error(String(error))); throw error })
				return stopping
			},
			cancel,
		}
	} catch (error) {
		await cancel(error instanceof Error ? error : new Error(String(error)))
		// An unabortable permissions prompt may resolve after cleanup started.
		for (const track of media?.getTracks() ?? []) track.stop()
		throw error
	}
}
