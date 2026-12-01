import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
	abortRealtimeAsr,
	finishRealtimeAsr,
	getErrorMessage,
	REALTIME_EVENT,
	startRealtimeAsr,
	type RealtimeEvent,
	type RealtimeResult,
	type RealtimeStage,
} from '~/lib/realtime-asr'

interface RealtimeState extends RealtimeResult {
	sessionId: string | null
	stage: RealtimeStage
	partial: string
	starting: boolean
	finalizing: boolean
}
interface ActiveSession {
	id: string
	stage: RealtimeStage
	segments: RealtimeResult['segments']
	partial: string
	error?: string
	starting: boolean
	aborted: boolean
	unlisten?: UnlistenFn
	finishPromise?: Promise<RealtimeResult | null>
	abortPromise?: Promise<void>
}

const initialState = (): RealtimeState => ({ sessionId: null, stage: 'idle', segments: [], partial: '', starting: false, finalizing: false })

function detach(session: ActiveSession) {
	session.unlisten?.()
	session.unlisten = undefined
}
function release(session: ActiveSession): Promise<void> {
	detach(session)
	// Abort is idempotent on the native side, including sessions not yet registered by start.
	return session.abortPromise ??= abortRealtimeAsr(session.id).catch(() => undefined)
}

/** One live session for manual recording, shortcuts and the result-saving path to share. */
export function useRealtimeAsr() {
	const [state, setState] = useState<RealtimeState>(initialState)
	const active = useRef<ActiveSession | null>(null)
	const releasing = useRef<Promise<void> | null>(null)
	const mounted = useRef(true)
	const publish = useCallback((session: ActiveSession) => {
		if (!mounted.current || active.current !== session) return
		setState({ sessionId: session.id, stage: session.stage, segments: session.segments, partial: session.partial,
			error: session.error, starting: session.starting, finalizing: session.stage === 'finalizing' })
	}, [])

	useEffect(() => {
		mounted.current = true
		return () => {
			mounted.current = false
			const session = active.current
			active.current = null
			if (session) {
				session.aborted = true
				void release(session)
			}
		}
	}, [])

	const start = useCallback(async (language?: string): Promise<string | null> => {
		if (!mounted.current) return null
		const previous = active.current
		if (previous && (previous.starting || previous.stage === 'listening' || previous.stage === 'finalizing')) return null
		const session: ActiveSession = { id: `live-${crypto.randomUUID()}`, stage: 'connecting', segments: [], partial: '', starting: true, aborted: false }
		active.current = session
		publish(session)
		const isCurrent = () => mounted.current && active.current === session && !session.aborted
		try {
			if (previous) await release(previous)
			else if (releasing.current) await releasing.current
			if (!isCurrent()) return null
			const unlisten = await listen<RealtimeEvent>(REALTIME_EVENT, ({ payload }) => {
				if (!isCurrent() || payload.sessionId !== session.id) return
				if (session.stage === 'completed' || session.stage === 'error') return
				session.segments = payload.segments
				session.partial = payload.stage === 'error' || payload.stage === 'completed' ? '' : payload.partial
				session.error = payload.error || session.error
				// Finishing cannot be reversed by a last in-flight recognition event.
				session.stage = session.stage === 'finalizing' && payload.stage === 'listening' ? 'finalizing' : payload.stage
				publish(session)
			})
			if (!isCurrent()) {
				unlisten()
				return null
			}
			session.unlisten = unlisten
			await startRealtimeAsr(session.id, language)
			if (!isCurrent()) return null
			if (session.error || session.stage === 'error' || session.stage === 'completed') {
				await release(session)
				return null
			}
			session.stage = 'listening'
			return session.id
		} catch (cause) {
			if (isCurrent()) {
				session.stage = 'error'
				session.partial = ''
				session.error = getErrorMessage(cause)
				await release(session)
			}
			return null
		} finally {
			session.starting = false
			publish(session)
		}
	}, [publish])

	const finish = useCallback((): Promise<RealtimeResult | null> => {
		const session = active.current
		if (!session) return Promise.resolve(null)
		if (session.finishPromise) return session.finishPromise
		if (session.aborted || session.abortPromise) return Promise.resolve({ segments: session.segments, error: session.error })
		session.stage = 'finalizing'
		publish(session)
		session.finishPromise = (async () => {
			let final: RealtimeResult
			try {
				const result = await finishRealtimeAsr(session.id)
				final = { segments: result.segments, ...(result.error || session.error ? { error: result.error || session.error } : {}) }
			} catch (cause) {
				// Finalized event snapshots remain useful even if the finish RPC itself fails.
				final = { segments: session.segments, error: session.error || getErrorMessage(cause) }
				await release(session)
			}
			if (!mounted.current || active.current !== session || session.aborted) return null
			detach(session)
			session.segments = final.segments
			session.partial = ''
			session.error = final.error
			session.starting = false
			session.stage = final.error ? 'error' : 'completed'
			publish(session)
			return final
		})()
		return session.finishPromise
	}, [publish])

	const abort = useCallback(async () => {
		const session = active.current
		if (!session) return
		session.aborted = true
		session.starting = false
		session.stage = 'error'
		session.partial = ''
		session.error ||= getErrorMessage({ code: 'cancelled' })
		publish(session)
		await release(session)
	}, [publish])

	const reset = useCallback(() => {
		const session = active.current
		active.current = null
		if (session) {
			session.aborted = true
			releasing.current = release(session)
		}
		if (mounted.current) setState(initialState())
	}, [])

	return { ...state, start, finish, abort, reset }
}
