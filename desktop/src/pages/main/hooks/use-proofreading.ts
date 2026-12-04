import { useCallback, useEffect, useRef, useState } from 'react'
import { AGENTS, AgentError, hasConfiguredAgent, type AiConnection } from '~/lib/ai'
import { proofreadTranscript, readingSource, validReadingDraft } from '~/lib/ai/reading-draft'
import { hasUnnamedSpeakers, identifyReadingSpeakers, isSpeakerAttributionSource } from '~/lib/ai/reading-speaker-attribution'
import { articleUsageId } from '~/lib/article-identity'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job, TranscribeQueue } from './transcribe-queue-types'

export interface Proofreading {
	pending: Record<string, boolean>
	skipped: Record<string, boolean>
	drafts: Record<string, string>
	progress: Record<string, { done: number; total: number }>
	errors: Record<string, string>
	generate: (job: Job) => Promise<boolean>
	cancel: (id: string) => void
	showReading: string | null
	clearShowReading: () => void
}

interface Run {
	controller: AbortController
	source: string
}

/** Runs the app's bundled editorial rules after ASR, independently of summary settings. */
export function useProofreading(queue: TranscribeQueue): Proofreading {
	const preference = usePreferenceProvider()
	const live = useRef({ queue, connection: preference.ai.connection })
	live.current = { queue, connection: preference.ai.connection }
	const active = useRef(true)
	const runs = useRef(new Map<string, Run>())
	const attempted = useRef(new Set<string>())
	const [pending, setPending] = useState<Record<string, boolean>>({})
	const [skipped, setSkipped] = useState<Record<string, boolean>>({})
	const [drafts, setDrafts] = useState<Record<string, string>>({})
	const [progress, setProgress] = useState<Proofreading['progress']>({})
	const [errors, setErrors] = useState<Record<string, string>>({})
	const [showReading, setShowReading] = useState<string | null>(null)
	const [, wake] = useState(0)

	useEffect(() => {
		active.current = true
		return () => {
			active.current = false
			for (const run of runs.current.values()) run.controller.abort()
			runs.current.clear()
			attempted.current.clear()
		}
	}, [])

	const generate = useCallback(async (job: Job): Promise<boolean> => {
		const current = live.current.queue.jobs.find((item) => item.id === job.id)
		if (!active.current || !current || current.status !== 'done' || !current.segments.length || runs.current.has(job.id)) return false
		const connection: AiConnection = structuredClone(live.current.connection)
		if (!hasConfiguredAgent(connection)) return false
		setSkipped((all) => { const next = { ...all }; delete next[job.id]; return next })
		setShowReading(job.id)
		const segments = structuredClone(current.segments)
		const names = current.speakerNames ? { ...current.speakerNames } : undefined
		const run: Run = { controller: new AbortController(), source: readingSource(segments, names) }
		runs.current.set(job.id, run)
		setPending((all) => ({ ...all, [job.id]: true }))
		setErrors((all) => ({ ...all, [job.id]: '' }))
		setDrafts((all) => ({ ...all, [job.id]: '' }))
		const isCurrent = () => {
			const latest = live.current.queue.jobs.find((item) => item.id === job.id)
			return active.current && runs.current.get(job.id) === run && !run.controller.signal.aborted && latest?.status === 'done'
				&& readingSource(latest.segments, latest.speakerNames) === run.source
		}
		try {
			const identity = articleUsageId(live.current.queue, current)
			const articleId = identity instanceof Promise ? await identity : identity
			if (!isCurrent()) return false
			const savedAttribution = current.readingDraft?.speakerAttribution
			const lookup = !savedAttribution && isSpeakerAttributionSource(current.sourceUrl) && hasUnnamedSpeakers(segments, names)
				? identifyReadingSpeakers(segments, names, current.sourceUrl, connection.agent === 'dsh', run.controller.signal, articleId).catch(() => undefined)
				: undefined
			if (!isCurrent()) return false
			const draft = await proofreadTranscript(connection, segments, names, run.controller.signal,
				(done, total) => { if (isCurrent()) setProgress((all) => ({ ...all, [job.id]: { done, total } })) },
				(text) => { if (isCurrent()) setDrafts((all) => ({ ...all, [job.id]: text })) }, articleId)
			const attribution = lookup ? await lookup : savedAttribution
			if (!isCurrent()) return false
			live.current.queue.setJobReadingDraft(job.id, attribution ? { ...draft, speakerAttribution: attribution } : draft)
			setShowReading(job.id)
			return true
		} catch (error) {
			if (isCurrent()) {
				const agent = AGENTS.find(({ id }) => id === connection.agent)?.name ?? 'CLI Agent'
				const detail = error instanceof AgentError ? error.message : '请检查助手状态后重试。'
				setErrors((all) => ({ ...all, [job.id]: `${agent} 校对未完成。${detail}原始转录已保留。` }))
			}
			return false
		} finally {
			run.controller.abort()
			if (runs.current.get(job.id) === run) {
				runs.current.delete(job.id)
				if (active.current) {
					setPending((all) => { const next = { ...all }; delete next[job.id]; return next })
					setProgress((all) => { const next = { ...all }; delete next[job.id]; return next })
					setDrafts((all) => { const next = { ...all }; delete next[job.id]; return next })
					wake((value) => value + 1)
				}
			}
		}
	}, [])

	const cancel = useCallback((id: string) => {
		const run = runs.current.get(id)
		if (!run) return
		run.controller.abort()
		runs.current.delete(id)
		setPending((all) => { const next = { ...all }; delete next[id]; return next })
		setProgress((all) => { const next = { ...all }; delete next[id]; return next })
		setDrafts((all) => { const next = { ...all }; delete next[id]; return next })
		setErrors((all) => ({ ...all, [id]: '校对已取消，原始转录已保留；可以重新整理。' }))
		wake((value) => value + 1)
	}, [])

	useEffect(() => {
		for (const [id, run] of runs.current) {
			const job = queue.jobs.find((item) => item.id === id)
			if (!job || job.status !== 'done' || readingSource(job.segments, job.speakerNames) !== run.source) cancel(id)
		}
		const eligible = queue.jobs.filter((job) => job.status === 'done' && !job.hydrated && job.segments.length > 0
			&& !attempted.current.has(job.id) && !validReadingDraft(job.readingDraft, job.segments, job.speakerNames))
		if (!hasConfiguredAgent(live.current.connection)) {
			// Do not send completed transcripts later just because the user configures a CLI.
			for (const job of eligible) attempted.current.add(job.id)
			if (eligible.length) setSkipped((all) => ({ ...all, ...Object.fromEntries(eligible.map((job) => [job.id, true])) }))
			return
		}
		// Sequential automatic work avoids flooding the CLI when a batch finishes quickly.
		if (runs.current.size) return
		const next = eligible[0]
		if (next) {
			attempted.current.add(next.id)
			void generate(next)
		}
	})

	return { pending, skipped, drafts, progress, errors, generate, cancel, showReading, clearShowReading: useCallback(() => setShowReading(null), []) }
}
