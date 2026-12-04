import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { appLanguageName, chunkLines, countBodyPlaceholders, createClient, fillPrompt, inputBudgetBytes, utf8Bytes } from '~/lib/ai'
import { articleUsageId } from '~/lib/article-identity'
import { asText } from '~/lib/transcript'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job, TranscribeQueue } from './use-transcribe-queue'

export interface SummaryProgress {
	/** Parts finished so far, out of `total`, when the transcript had to be summarized in parts. */
	done: number
	total: number
}

export interface Summaries {
	/** The summary task is switched on in settings. */
	enabled: boolean
	/** Job ids currently waiting on the model. */
	pending: Record<string, boolean>
	/** Text of a summary as it streams in, by job id, until it is saved. */
	drafts: Record<string, string>
	/** Part counts for transcripts too long for one request. */
	progress: Record<string, SummaryProgress>
	/** Last failure for a job; cleared as soon as a retry begins. */
	errors: Record<string, string>
	summarize: (job: Job, prompt?: string) => Promise<boolean>
	/** Ask a question about the transcript; the answer streams into `answerDrafts` and then the thread. */
	ask: (job: Job, question: string) => Promise<boolean>
	/** The answer being written for a job, while it streams. */
	answerDrafts: Record<string, string>
	/** Job ids waiting on an answer. */
	asking: Record<string, boolean>
	removeThreadEntry: (job: Job, index: number) => void
	/** Job whose summary just started or arrived, so the view can switch to it once. */
	showSummary: string | null
	clearShowSummary: () => void
}

export function shouldAutoSummarize(job: Pick<Job, 'status' | 'hydrated' | 'summary' | 'segments' | 'transcriptionSource'>, previousStatus?: Job['status']) {
	// Subtitle completion can be batched with enqueue, before React observes queued/running.
	const completedNow = previousStatus === undefined ? job.transcriptionSource?.provider === 'subtitle' : previousStatus !== 'done'
	return completedNow && job.status === 'done' && !job.hydrated && !job.summary && job.segments.length > 0
}

/** Summarize the partial summaries; the model sees them as the transcript so the user's prompt still applies. */
function joinParts(parts: string[]) {
	return parts.map((part, index) => `--- Part ${index + 1} of ${parts.length} ---\n${part}`).join('\n\n')
}

function clipUtf8(text: string, budget: number): string {
	let bytes = 0
	let result = ''
	for (const character of text) {
		const next = utf8Bytes(character)
		if (bytes + next > budget) break
		result += character
		bytes += next
	}
	return result
}

class QuestionTooLongError extends Error {
	constructor() {
		super('问题过长，请缩短问题后重试。')
	}
}

/** Reserve template/question bytes first, then share the remaining space between context and recent history. */
function questionPrompt(job: Job, question: string, transcript: string, contextTokens: number) {
	const budget = inputBudgetBytes(contextTokens)
	const label = utf8Bytes(transcript) > budget && job.summary ? 'Transcript (summary)' : 'Transcript'
	const source = label === 'Transcript (summary)' ? job.summary! : transcript
	const instruction = `Answer the question about this transcript in ${appLanguageName()}, using markdown. Be direct and specific; quote the transcript where it helps. If the transcript does not say, say so.`
	const assemble = (context: string, history: string) =>
		[instruction, `${label}:\n"""\n${context}\n"""`, history ? `Earlier questions:\n${history}` : '', `Question: ${question}`].filter(Boolean).join('\n\n')
	const remaining = budget - utf8Bytes(assemble('', ''))
	if (remaining < Math.min(256, utf8Bytes(source))) throw new QuestionTooLongError()
	const historyHeaderBytes = utf8Bytes('\n\nEarlier questions:\n')
	let historyRemaining = Math.max(0, Math.floor(remaining / 4) - historyHeaderBytes)
	const history: string[] = []
	for (const entry of [...(job.thread ?? [])].reverse()) {
		const separator = history.length ? 2 : 0
		if (historyRemaining <= separator) break
		const content = `Q: ${entry.question}\nA: ${entry.answer}`
		const clipped = clipUtf8(content, historyRemaining - separator)
		if (!clipped) break
		history.unshift(clipped)
		historyRemaining -= utf8Bytes(clipped) + separator
		if (clipped !== content) break
	}
	const earlier = history.join('\n\n')
	const contextBudget = budget - utf8Bytes(assemble('', earlier))
	return assemble(clipUtf8(source, contextBudget), earlier)
}

function useRecord<T>() {
	const [record, setRecord] = useState<Record<string, T>>({})
	const set = useCallback((id: string, value: T) => setRecord((previous) => ({ ...previous, [id]: value })), [])
	const clear = useCallback(
		(id: string) =>
			setRecord((previous) => {
				if (!(id in previous)) return previous
				const next = { ...previous }
				delete next[id]
				return next
			}),
		[],
	)
	return [record, set, clear] as const
}

/**
 * Runs the AI summary task over a finished transcript. A transcription made in this session is
 * summarized as soon as it finishes when the switch says so; transcripts opened from the store are
 * summarized on demand from the toolbar. Long transcripts are summarized in parts and the parts
 * summarized again, so a five-hour recording works on a small context.
 */
export function useSummaries(queue: TranscribeQueue): Summaries {
	const preference = usePreferenceProvider()
	const [pending, setPendingFor, clearPending] = useRecord<boolean>()
	const [drafts, setDraft, clearDraft] = useRecord<string>()
	const [progress, setProgressFor, clearProgress] = useRecord<SummaryProgress>()
	const [errors, setError, clearError] = useRecord<string>()
	const [answerDrafts, setAnswerDraft, clearAnswerDraft] = useRecord<string>()
	const [asking, setAskingFor, clearAsking] = useRecord<boolean>()
	const [showSummary, setShowSummary] = useState<string | null>(null)
	// State updates are not synchronous; these sets close the gap where two callers can start the
	// same job before `pending` renders.
	const inFlight = useRef<Set<string>>(new Set())
	const autoAttempted = useRef<Set<string>>(new Set())
	// Existing jobs at mount are never newly finished work, including already completed subtitles.
	const previousStatuses = useRef<Map<string, Job['status']>>(new Map(queue.jobs.map((job) => [job.id, job.status])))
	const controllers = useRef(new Map<string, AbortController>())
	const jobsRef = useRef(queue.jobs)
	const queueRef = useRef(queue)
	jobsRef.current = queue.jobs
	queueRef.current = queue
	useEffect(() => {
		const liveIds = new Set(queue.jobs.map((job) => job.id))
		for (const [key, controller] of controllers.current) {
			const id = key.startsWith('ask:') ? key.slice(4) : key
			if (!liveIds.has(id)) controller.abort()
		}
	}, [queue.jobs])
	useEffect(
		() => () => {
			for (const controller of controllers.current.values()) controller.abort()
			controllers.current.clear()
		},
		[],
	)

	const { connection, tasks } = preference.ai
	const task = tasks.summary
	const enabled = task.enabled

	const transcriptOf = useCallback((job: Job) => asText(job.segments, m.speakerPrefix(), job.speakerNames), [])
	const speakersOf = useCallback((job: Job) => Object.values(job.speakerNames ?? {}).join(', '), [])

	const summarize = useCallback(
		async (job: Job, prompt?: string) => {
			const template = prompt ?? task.prompt
			const current = jobsRef.current.find((candidate) => candidate.id === job.id)
			if (!current || !template.trim() || !current.segments.length || inFlight.current.has(job.id)) return false
			inFlight.current.add(job.id)
			const controller = new AbortController()
			controllers.current.set(job.id, controller)
			setPendingFor(job.id, true)
			clearError(job.id)
			setDraft(job.id, '')
			setShowSummary(job.id)
			try {
				const identity = articleUsageId(queueRef.current, current)
				const articleId = identity instanceof Promise ? await identity : identity
				if (controller.signal.aborted) return false
				const client = createClient(connection, articleId)
				const values = { language: appLanguageName(), speakers: speakersOf(current) }
				const frame = fillPrompt(template, { ...values, transcript: '' })
				const bodyCopies = countBodyPlaceholders(template)
				let source = transcriptOf(current)
				let chunks = chunkLines(source.split('\n'), frame, connection.contextTokens, bodyCopies)
				let round = 0
				while (chunks.length > 1) {
					if (round >= 5) throw new Error('摘要经过多轮汇总仍过长，请分开处理转写内容。')
					const parts: string[] = []
					for (const [index, chunk] of chunks.entries()) {
						if (controller.signal.aborted) return false
						setProgressFor(job.id, { done: index, total: chunks.length })
						const part = (await client.ask(fillPrompt(template, { ...values, transcript: chunk }), controller.signal)).trim()
						if (!part) throw new Error(m.summaryFailed())
						parts.push(part)
					}
					setProgressFor(job.id, { done: chunks.length, total: chunks.length })
					const next = joinParts(parts)
					const nextChunks = chunkLines(next.split('\n'), frame, connection.contextTokens, bodyCopies)
					if (nextChunks.length > 1 && utf8Bytes(next) >= utf8Bytes(source)) {
						throw new Error('CLI 返回的分段摘要没有缩短内容，请调整提示词后重试。')
					}
					source = next
					chunks = nextChunks
					round += 1
				}
				if (controller.signal.aborted) return false
				let text = ''
				const result = await client.stream(
					fillPrompt(template, { ...values, transcript: source }),
					(token) => {
						if (controller.signal.aborted) return
						text += token
						setDraft(job.id, text)
					},
					controller.signal,
				)
				text = result.trim()
				if (controller.signal.aborted || !jobsRef.current.some((candidate) => candidate.id === job.id)) return false
				if (!text) throw new Error(m.summaryFailed())
				queueRef.current.setJobSummary(job.id, text)
				return true
			} catch (error) {
				if (controller.signal.aborted) return false
				console.error('summarize failed:', error)
				setError(job.id, String(error instanceof Error ? error.message : error))
				toast.error(m.summaryFailed(), { position: 'bottom-center' })
				return false
			} finally {
				inFlight.current.delete(job.id)
				controllers.current.delete(job.id)
				clearPending(job.id)
				clearProgress(job.id)
				clearDraft(job.id)
			}
		},
		[
			task.prompt,
			connection,
			transcriptOf,
			speakersOf,
			setPendingFor,
			clearError,
			setDraft,
			setProgressFor,
			setError,
			clearPending,
			clearProgress,
			clearDraft,
		],
	)

	const ask = useCallback(
		async (job: Job, question: string) => {
			const trimmed = question.trim()
			const current = jobsRef.current.find((candidate) => candidate.id === job.id)
			if (!current || !trimmed || inFlight.current.has(`ask:${job.id}`)) return false
			inFlight.current.add(`ask:${job.id}`)
			const controller = new AbortController()
			controllers.current.set(`ask:${job.id}`, controller)
			setAskingFor(job.id, true)
			setAnswerDraft(job.id, '')
			try {
				const identity = articleUsageId(queueRef.current, current)
				const articleId = identity instanceof Promise ? await identity : identity
				if (controller.signal.aborted) return false
				const client = createClient(connection, articleId)
				const prompt = questionPrompt(current, trimmed, transcriptOf(current), connection.contextTokens)
				let text = ''
				const result = await client.stream(
					prompt,
					(token) => {
						if (controller.signal.aborted) return
						text += token
						setAnswerDraft(job.id, text)
					},
					controller.signal,
				)
				text = result.trim()
				if (controller.signal.aborted) return false
				if (!text) throw new Error(m.summaryFailed())
				const latest = jobsRef.current.find((candidate) => candidate.id === job.id)
				if (!latest) return false
				queueRef.current.setJobThread(job.id, [...(latest.thread ?? []), { question: trimmed, answer: text }])
				return true
			} catch (error) {
				if (controller.signal.aborted) return false
				console.error('ask failed:', error)
				toast.error(error instanceof QuestionTooLongError ? error.message : m.askFailed(), { position: 'bottom-center' })
				return false
			} finally {
				inFlight.current.delete(`ask:${job.id}`)
				controllers.current.delete(`ask:${job.id}`)
				clearAsking(job.id)
				clearAnswerDraft(job.id)
			}
		},
		[connection, transcriptOf, setAskingFor, setAnswerDraft, clearAsking, clearAnswerDraft],
	)

	const removeThreadEntry = useCallback((job: Job, index: number) => {
		const current = jobsRef.current.find((candidate) => candidate.id === job.id)
		if (!current) return
		const thread = (current.thread ?? []).filter((_, position) => position !== index)
		jobsRef.current = jobsRef.current.map((candidate) => (candidate.id === job.id ? { ...candidate, thread } : candidate))
		queueRef.current.setJobThread(job.id, thread)
	}, [])

	// Auto-run for newly completed session work. Turning the setting on later must not sweep over
	// already-finished work, and hydrated projects are always manual-only.
	useEffect(() => {
		const completed: Job[] = []
		const liveIds = new Set<string>()
		for (const job of queue.jobs) {
			liveIds.add(job.id)
			const previous = previousStatuses.current.get(job.id)
			if (shouldAutoSummarize(job, previous)) completed.push(job)
			previousStatuses.current.set(job.id, job.status)
		}
		for (const id of previousStatuses.current.keys()) {
			if (!liveIds.has(id)) previousStatuses.current.delete(id)
		}

		if (!enabled || !task.autoOnFinish) return
		for (const job of completed) {
			if (autoAttempted.current.has(job.id)) continue
			autoAttempted.current.add(job.id)
			void summarize(job)
		}
	}, [enabled, task.autoOnFinish, queue.jobs, summarize])

	const clearShowSummary = useCallback(() => setShowSummary(null), [])

	return { enabled, pending, drafts, progress, errors, summarize, ask, answerDrafts, asking, removeThreadEntry, showSummary, clearShowSummary }
}
