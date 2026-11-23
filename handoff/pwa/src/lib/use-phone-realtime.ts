import { useCallback, useEffect, useRef, useState } from 'react'
import { getClient, normalizeEvent, resolvePeer, type Peer } from './handoff'
import { createPcmCapture, type PcmCapture } from './pcm-capture'
import { readLiveSnapshot, type LiveSegment } from './realtime-snapshot'
import { useWakeLock } from './use-wake-lock'

type Phase = 'idle' | 'connecting' | 'recording' | 'finalizing' | 'done' | 'error'
interface Running {
	abort: AbortController
	capture?: PcmCapture
	reader?: ReadableStreamDefaultReader<unknown>
	timer?: ReturnType<typeof setTimeout>
	started?: number
	stopping: boolean
}

/** One explicit tap creates one paid session. Errors never trigger a retry. */
export function usePhoneRealtime(peer: Peer | null, lang: string) {
	const [phase, setPhase] = useState<Phase>('idle')
	const [segments, setSegments] = useState<LiveSegment[]>([])
	const [partial, setPartial] = useState('')
	const [text, setText] = useState('')
	const [error, setError] = useState('')
	const [elapsed, setElapsed] = useState(0)
	const [savedPath, setSavedPath] = useState('')
	const active = useRef<Running | null>(null)
	const selectedPeer = useRef('')
	const mounted = useRef(true)
	const { acquire, release } = useWakeLock()
	const cleanup = useCallback(async (run: Running) => {
		if (active.current === run) active.current = null
		release()
		if (run.timer) clearTimeout(run.timer)
		run.abort.abort()
		await run.capture?.cancel()
		await run.reader?.cancel().catch(() => undefined)
	}, [release])
	const fail = useCallback((run: Running, reason: unknown) => {
		if (active.current !== run) return
		if (mounted.current) {
			setError(reason instanceof Error ? reason.message : String(reason))
			setPartial('')
			setPhase('error')
		}
		void cleanup(run)
	}, [cleanup])
	const stop = useCallback(async () => {
		const run = active.current
		if (!run || run.stopping) return
		if (!run.started) { fail(run, new Error('连接过程已取消，请保持页面在前台后重新录音')); return }
		run.stopping = true
		setPhase('finalizing')
		if (run.timer) clearTimeout(run.timer)
		run.timer = setTimeout(() => fail(run, new Error('电脑尚未返回最终结果；已收到的定稿仍可复制')), 35_000)
		try { await run.capture?.stop() } catch (reason) { fail(run, reason) }
	}, [fail])
	const start = useCallback(async () => {
		if (!peer || active.current) return
		const run: Running = { abort: new AbortController(), stopping: false }
		active.current = run
		setPhase('connecting')
		setError(''); setSegments([]); setPartial(''); setText(''); setSavedPath(''); setElapsed(0)
		run.timer = setTimeout(() => fail(run, new Error('连接电脑或百炼超时，请检查配置与网络后手动重试')), 30_000)
		try {
			run.capture = await createPcmCapture(run.abort.signal, (reason) => fail(run, reason), () => { void stop() })
			if (run.abort.signal.aborted) { await run.capture.cancel(); return }
			const client = await getClient()
			const authorized = await resolvePeer(client, peer)
			if (run.abort.signal.aborted) return
			if (typeof client.start_realtime !== 'function') throw new Error('手机网页组件版本过旧，请更新网页后重新连接')
			run.reader = client.start_realtime(authorized.endpointId, authorized.token, lang || null, run.capture.stream).getReader()
			let terminal = false
			while (!run.abort.signal.aborted) {
				const next = await run.reader.read()
				if (run.abort.signal.aborted) break
				if (next.done) break
				const event = normalizeEvent(next.value)
				if (!event) continue
				if (event.type === 'error') throw new Error(event.message)
				if (event.type === 'accepted' && !run.started && !run.stopping) {
					if (run.timer) clearTimeout(run.timer)
					run.started = Date.now()
					run.capture.start()
					setPhase('recording')
					void acquire()
					run.timer = setTimeout(() => { void stop() }, 3_600_000)
				}
				if (event.type === 'realtime') {
					const snapshot = readLiveSnapshot(event)
					if (!snapshot) throw new Error('电脑返回了无效的实时文字')
					setSegments(snapshot.segments)
					setText(snapshot.segments.map((part) => part.text).join('\n'))
					setPartial(snapshot.partial)
				}
				if (event.type === 'done') {
					terminal = true
					setText(event.text); setPartial(''); setSavedPath(event.savedPath ?? ''); setPhase('done')
					break
				}
			}
			if (!terminal && !run.abort.signal.aborted) throw new Error('电脑连接中断，已收到的定稿仍可复制')
			await cleanup(run)
		} catch (reason) { fail(run, reason) }
	}, [peer, lang, fail, acquire, cleanup, stop])
	const cancel = useCallback(() => {
		const run = active.current
		if (run) fail(run, new Error('实时录音已取消，已收到的定稿仍可复制'))
	}, [fail])
	useEffect(() => {
		mounted.current = true
		const background = () => {
			if (document.hidden && active.current) { void stop() }
		}
		const leaving = () => {
			const run = active.current
			if (run) fail(run, new Error('页面已离开，实时录音已停止；已收到的定稿仍可复制'))
		}
		document.addEventListener('visibilitychange', background)
		window.addEventListener('pagehide', leaving)
		const clock = setInterval(() => {
			const run = active.current
			if (run?.started && !run.stopping) setElapsed(Math.floor((Date.now() - run.started) / 1000))
		}, 500)
		return () => {
			mounted.current = false
			clearInterval(clock)
			document.removeEventListener('visibilitychange', background)
			window.removeEventListener('pagehide', leaving)
			leaving()
		}
	}, [fail, stop])
	// A new scan must never continue sending audio to the previous desktop.
	useEffect(() => {
		const key = peer ? `${peer.endpointId}:${peer.token}` : ''
		if (selectedPeer.current !== key && active.current) fail(active.current, new Error('电脑连接已切换，录音已停止'))
		selectedPeer.current = key
	}, [peer?.endpointId, peer?.token, fail])
	return { phase, segments, partial, text, error, elapsed, savedPath, start, stop, cancel, busy: phase === 'connecting' || phase === 'recording' || phase === 'finalizing' }
}
