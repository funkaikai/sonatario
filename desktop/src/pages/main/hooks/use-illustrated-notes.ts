import { listen } from '@tauri-apps/api/event'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createIllustratedNote, loadIllustratedNote, saveIllustratedNote, type IllustratedNote, type IllustratedProgress } from '~/lib/illustrated-notes'
import { cancelMediaDownload } from '~/lib/media-download'
import { KEEP_AWAKE, startKeepAwake, stopKeepAwake } from '~/lib/keep-awake'
import { videoExtensions } from '~/lib/config'
import type { Job, TranscribeQueue } from './transcribe-queue-types'

export interface IllustratedNotes {
	notes: Record<string, IllustratedNote>
	pending: Record<string, boolean>
	progress: Record<string, IllustratedProgress>
	errors: Record<string, string>
	generate: (job: Job) => Promise<boolean>
	cancel: (id: string) => void
}
interface Run { requestId: string; cancelled: boolean }
const stages = ['downloading', 'scanning', 'extracting', 'saving']

function publicError(cause: unknown, fallback: string): string {
	const message = typeof cause === 'string' ? cause : cause && typeof cause === 'object' && 'message' in cause ? cause.message : undefined
	// Native errors are fixed messages. Never expose arbitrary transport URLs, local paths or credentials.
	return typeof message === 'string' && message.length > 0 && message.length <= 180 && /^[\p{Script=Han}\s，。；：、（）！？，0-9A-Za-z-]+$/u.test(message)
		&& !/cookie|sessdata|token|ticket|secret|signature|authorization/iu.test(message) ? message : fallback
}
function removeKey<T>(values: Record<string, T>, id: string): Record<string, T> {
	if (!(id in values)) return values
	const next = { ...values }; delete next[id]; return next
}

/** Attach screenshots beside a project without changing its transcript or invoking a recognizer. */
export function useIllustratedNotes(queue: TranscribeQueue): IllustratedNotes {
	const live = useRef(queue)
	live.current = queue
	const active = useRef(true)
	const runs = useRef(new Map<string, Run>())
	const notesRef = useRef<Record<string, IllustratedNote>>({})
	const savedPaths = useRef(new Map<string, string>())
	const loaded = useRef(new Set<string>())
	const loadTokens = useRef(new Map<string, symbol>())
	const saveAttempted = useRef(new Set<string>())
	const autoAttempted = useRef(new Set<string>())
	const [notes, setNotes] = useState<IllustratedNotes['notes']>({})
	const [pending, setPending] = useState<IllustratedNotes['pending']>({})
	const [progress, setProgress] = useState<IllustratedNotes['progress']>({})
	const [errors, setErrors] = useState<IllustratedNotes['errors']>({})
	const ready = useRef<Promise<unknown>>(Promise.resolve())
	const remember = useCallback((id: string, note: IllustratedNote, savedPath?: string) => {
		notesRef.current = { ...notesRef.current, [id]: note }
		if (savedPath) savedPaths.current.set(id, savedPath)
		else savedPaths.current.delete(id)
		setNotes(notesRef.current)
	}, [])
	const finish = useCallback((id: string, run: Run) => {
		if (runs.current.get(id) !== run) return
		runs.current.delete(id)
		if (!runs.current.size) void stopKeepAwake(KEEP_AWAKE.illustrations)
		if (active.current) {
			setPending((all) => removeKey(all, id))
			setProgress((all) => removeKey(all, id))
		}
	}, [])
	const isCurrent = (id: string, run: Run) => active.current && runs.current.get(id) === run && !run.cancelled
		&& live.current.jobs.some((job) => job.id === id && job.status === 'done')
	const begin = (id: string): Run => {
		const run = { requestId: `illustrated-${crypto.randomUUID()}`, cancelled: false }
		loadTokens.current.delete(id)
		if (!runs.current.size) void startKeepAwake(KEEP_AWAKE.illustrations, { idle: true })
		runs.current.set(id, run)
		setPending((all) => ({ ...all, [id]: true }))
		setErrors((all) => removeKey(all, id))
		return run
	}
	const persist = async (id: string, run: Run, initial: IllustratedNote) => {
		// A project can finish saving, or be renamed, while frames are being generated/copied.
		for (let attempt = 0; attempt < 3; attempt++) {
			const recordPath = live.current.jobs.find((job) => job.id === id)?.savedPath
			if (!recordPath) return { note: initial, recordPath: undefined }
			setProgress((all) => ({ ...all, [id]: { requestId: run.requestId, stage: 'saving', progress: null, frames: initial.frames.length } }))
			try {
				// Keep the original cache source: a successful attachment may itself be moved
				// by the rename before its response arrives, so its old path is not reusable.
				const note = await saveIllustratedNote(initial.directory, recordPath, run.requestId)
				if (!isCurrent(id, run)) return null
				if (live.current.jobs.find((job) => job.id === id)?.savedPath === recordPath) return { note, recordPath }
			} catch (cause) {
				if (!isCurrent(id, run)) return null
				if (live.current.jobs.find((job) => job.id === id)?.savedPath === recordPath) throw cause
			}
		}
		throw new Error('项目位置已变化，请重新打开项目后重试。')
	}

	useEffect(() => {
		active.current = true
		const subscription = listen<IllustratedProgress>('illustrated-note-progress', ({ payload }) => {
			if (!active.current || !payload || !stages.includes(payload.stage) || !Number.isInteger(payload.frames) || payload.frames < 0 || payload.frames > 240
				|| payload.progress !== null && (!Number.isFinite(payload.progress) || payload.progress < 0 || payload.progress > 100)) return
			for (const [id, run] of runs.current) {
				if (run.requestId === payload.requestId && !run.cancelled) setProgress((all) => ({ ...all, [id]: { ...payload } }))
			}
		})
		ready.current = subscription.catch(() => undefined)
		return () => {
			active.current = false
			for (const run of runs.current.values()) {
				run.cancelled = true
				void cancelMediaDownload(run.requestId).catch(() => undefined)
			}
			runs.current.clear()
			loadTokens.current.clear()
			void subscription.then((stop) => stop()).catch(() => undefined)
			void stopKeepAwake(KEEP_AWAKE.illustrations)
		}
	}, [])

	const cancel = useCallback((id: string) => {
		const run = runs.current.get(id)
		if (!run) return
		run.cancelled = true
		void cancelMediaDownload(run.requestId).catch(() => undefined)
		finish(id, run)
		if (active.current) setErrors((all) => ({ ...all, [id]: '图文生成已取消，现有文稿和图文笔记已保留。' }))
	}, [finish])
	const generate = useCallback(async (job: Job): Promise<boolean> => {
		const current = live.current.jobs.find((candidate) => candidate.id === job.id)
		if (!active.current || !current || current.status !== 'done' || current.savingMedia || !current.path || !current.segments.length || runs.current.has(job.id)) return false
		autoAttempted.current.add(job.id)
		const run = begin(job.id)
		setProgress((all) => ({ ...all, [job.id]: { requestId: run.requestId, stage: 'scanning', progress: null, frames: 0 } }))
		try {
			await ready.current
			if (!isCurrent(job.id, run)) return false
			const note = await createIllustratedNote(current.path, current.sourceUrl, run.requestId)
			if (!isCurrent(job.id, run)) return false
			const saved = await persist(job.id, run, note)
			if (!saved || !isCurrent(job.id, run)) return false
			remember(job.id, saved.note, saved.recordPath)
			return true
		} catch (cause) {
			if (isCurrent(job.id, run)) setErrors((all) => ({ ...all, [job.id]: publicError(cause, '图文笔记未生成，请检查视频来源后重试；现有文稿和图文笔记已保留。') }))
			return false
		} finally { finish(job.id, run) }
	}, [finish, remember])

	useEffect(() => {
		for (const job of queue.jobs) {
			if (!job.generateIllustrations || job.hydrated || job.status !== 'done' || job.savingMedia || !job.segments.length
				|| autoAttempted.current.has(job.id) || notesRef.current[job.id] || runs.current.has(job.id)) continue
			// Local audio has no pictures. Network submissions already kept the original video.
			if (!job.sourceUrl && !videoExtensions.includes(job.path.split('.').pop()?.toLowerCase() ?? '')) continue
			autoAttempted.current.add(job.id)
			void generate(job)
		}
	}, [queue.jobs, generate])

	useEffect(() => {
		for (const [id, run] of runs.current) {
			if (!queue.jobs.some((job) => job.id === id && job.status === 'done')) {
				run.cancelled = true
				void cancelMediaDownload(run.requestId).catch(() => undefined)
				finish(id, run)
			}
		}
		for (const id of Object.keys(notesRef.current)) {
			if (!queue.jobs.some((job) => job.id === id)) {
				notesRef.current = removeKey(notesRef.current, id)
				savedPaths.current.delete(id)
				loadTokens.current.delete(id)
				setNotes(notesRef.current)
			}
		}
		// Unsaved session notes become durable as soon as their project is saved.
		for (const job of queue.jobs) {
			const note = notesRef.current[job.id]
			const key = `${job.id}:${job.savedPath}:${note?.directory}`
			if (!note || !job.savedPath || savedPaths.current.has(job.id) || runs.current.has(job.id) || saveAttempted.current.has(key)) continue
			saveAttempted.current.add(key)
			const run = begin(job.id)
			void persist(job.id, run, note).then((saved) => {
				if (saved && isCurrent(job.id, run)) remember(job.id, saved.note, saved.recordPath)
			}).catch((cause) => {
				if (isCurrent(job.id, run)) setErrors((all) => ({ ...all, [job.id]: publicError(cause, '截图已生成，但未能保存到项目。当前会话仍可阅读和导出。') }))
			}).finally(() => finish(job.id, run))
		}
		const selected = queue.jobs.find((job) => job.id === queue.selectedId)
		if (!selected?.savedPath || runs.current.has(selected.id) || savedPaths.current.get(selected.id) === selected.savedPath) return
		const { id, savedPath } = selected
		const key = `${id}:${savedPath}`
		if (loaded.current.has(key)) return
		loaded.current.add(key)
		const token = Symbol(key)
		loadTokens.current.set(id, token)
		void loadIllustratedNote(savedPath).then((note) => {
			if (!active.current || loadTokens.current.get(id) !== token || runs.current.has(id)
				|| live.current.jobs.find((job) => job.id === id)?.savedPath !== savedPath) return
			if (note) remember(id, note, savedPath)
			else if (savedPaths.current.has(id)) {
				notesRef.current = removeKey(notesRef.current, id)
				savedPaths.current.delete(id)
				setNotes(notesRef.current)
			}
		}).catch((cause) => {
			if (active.current && loadTokens.current.get(id) === token && !runs.current.has(id)
				&& live.current.jobs.find((job) => job.id === id)?.savedPath === savedPath) {
				setErrors((all) => ({ ...all, [id]: publicError(cause, '无法读取已保存的图文笔记，可以重新生成；原始文稿未受影响。') }))
			}
		})
	}, [queue.jobs, queue.selectedId, finish, remember])

	return { notes, pending, progress, errors, generate, cancel }
}
