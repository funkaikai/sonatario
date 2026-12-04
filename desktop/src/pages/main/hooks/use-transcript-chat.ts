import { useCallback, useEffect, useRef, useState } from 'react'
import { AgentError, createClient } from '~/lib/ai/client'
import { hasConfiguredAgent, type AgentId } from '~/lib/ai/config'
import { readingSource } from '~/lib/ai/reading-draft'
import { articleUsageId } from '~/lib/article-identity'
import type { AiThreadEntry } from '~/lib/transcripts-store'
import { usePreferenceProvider } from '~/providers/preference'
import {
	answerTranscript, CHAT_QUESTION_LIMIT, transcriptChatSource, TranscriptChatError, type ChatProgress,
} from '../lib/transcript-chat'
import type { Job, TranscribeQueue } from './transcribe-queue-types'

export interface TranscriptChatRun {
	question: string
	draft: string
	agent?: AgentId
	progress?: ChatProgress
	error?: string
	pending: boolean
}

export interface TranscriptChat {
	runs: Record<string, TranscriptChatRun>
	send: (job: Job, question: string) => Promise<boolean>
	cancel: (id: string) => void
}

interface ActiveRun {
	controller: AbortController
	source: string
	draft: string
}

interface PendingHistory {
	/** Keep synchronous sends current until the queue publishes its new thread. */
	base: AiThreadEntry[] | undefined
	thread: AiThreadEntry[]
}

/** Explicit, per-document conversations, independent of the automatic summary switch. */
export function useTranscriptChat(queue: TranscribeQueue): TranscriptChat {
	const preference = usePreferenceProvider()
	const live = useRef({ queue, connection: preference.ai.connection })
	live.current = { queue, connection: preference.ai.connection }
	const mounted = useRef(true)
	const active = useRef(new Map<string, ActiveRun>())
	const history = useRef(new Map<string, PendingHistory>())
	const [runs, setRuns] = useState<TranscriptChat['runs']>({})

	useEffect(() => {
		mounted.current = true
		return () => {
			mounted.current = false
			for (const run of active.current.values()) run.controller.abort()
			active.current.clear()
			history.current.clear()
		}
	}, [])

	const stop = useCallback((id: string, error: string) => {
		const run = active.current.get(id)
		if (!run) return
		active.current.delete(id)
		run.controller.abort()
		if (mounted.current) setRuns((all) => all[id] ? { ...all, [id]: { ...all[id], pending: false, error } } : all)
	}, [])

	const cancel = useCallback((id: string) => stop(id, '已停止回答，可修改问题后重试。'), [stop])

	useEffect(() => {
		const jobs = new Map(queue.jobs.map((job) => [job.id, job]))
		for (const [id, run] of active.current) {
			const job = jobs.get(id)
			if (!job) {
				active.current.delete(id)
				run.controller.abort()
			} else if (readingSource(job.segments, job.speakerNames) !== run.source) {
				stop(id, '文稿已修改，已停止本次回答，请重新提问。')
			} else if (job.status !== 'done') {
				stop(id, '转录状态已变化，已停止本次回答。')
			}
		}
		for (const [id, value] of history.current) {
			if (!jobs.has(id) || jobs.get(id)?.thread !== value.base) history.current.delete(id)
		}
		setRuns((all) => {
			if (Object.keys(all).every((id) => jobs.has(id))) return all
			return Object.fromEntries(Object.entries(all).filter(([id]) => jobs.has(id)))
		})
	}, [queue.jobs, stop])

	const send = useCallback(async (job: Job, question: string): Promise<boolean> => {
		if (!mounted.current || active.current.has(job.id)) return false
		const current = live.current.queue.jobs.find((item) => item.id === job.id)
		const trimmed = question.trim()
		if (!current || !trimmed) return false
		const reject = (error: string) => {
			setRuns((all) => ({ ...all, [job.id]: { question: trimmed, draft: '', pending: false, error } }))
			return false
		}
		if (Array.from(trimmed).length > CHAT_QUESTION_LIMIT) return reject(`问题请控制在 ${CHAT_QUESTION_LIMIT} 字以内。`)
		if (current.status !== 'done') return reject('请等待转录完成后，再向当前文稿提问。')
		const original = readingSource(current.segments, current.speakerNames)
		if (!original.trim()) return reject('当前文稿还没有可供提问的转录文字。')
		const connection = structuredClone(live.current.connection)
		const { agent } = connection
		if (!agent || !hasConfiguredAgent(connection)) return reject('请先在设置 → AI 助手中选择并配置默认 Agent。')
		const source = transcriptChatSource(structuredClone(current))
		const pendingHistory = history.current.get(job.id)
		const previousThread = pendingHistory && pendingHistory.base === current.thread ? pendingHistory.thread : current.thread ?? []
		const run: ActiveRun = { controller: new AbortController(), source: original, draft: '' }
		active.current.set(job.id, run)
		setRuns((all) => ({ ...all, [job.id]: { question: trimmed, draft: '', agent, pending: true } }))
		const isCurrent = () => {
			const latest = live.current.queue.jobs.find((item) => item.id === job.id)
			return mounted.current && active.current.get(job.id) === run && !run.controller.signal.aborted
				&& latest?.status === 'done' && readingSource(latest.segments, latest.speakerNames) === run.source
		}
		try {
			const identity = articleUsageId(live.current.queue, current)
			const articleId = identity instanceof Promise ? await identity : identity
			if (!isCurrent()) return false
			const result = await answerTranscript({
				client: createClient(connection, articleId), source, question: trimmed, history: structuredClone(previousThread),
				contextTokens: connection.contextTokens, signal: run.controller.signal,
				onText: (text) => {
					if (!isCurrent()) return
					run.draft += text
					setRuns((all) => ({ ...all, [job.id]: { ...all[job.id], draft: run.draft } }))
				},
				onProgress: (progress) => {
					if (isCurrent()) setRuns((all) => ({ ...all, [job.id]: { ...all[job.id], progress: { ...progress } } }))
				},
			})
			if (!isCurrent()) return false
			const answer = result.trim()
			if (!answer) throw new AgentError('empty_result')
			const latest = live.current.queue.jobs.find((item) => item.id === job.id)!
			const pending = history.current.get(job.id)
			const latestThread = pending && pending.base === latest.thread ? pending.thread : latest.thread ?? []
			const thread = [...latestThread, { question: trimmed, answer }]
			live.current.queue.setJobThread(job.id, thread)
			history.current.set(job.id, { base: latest.thread, thread })
			setRuns((all) => { const next = { ...all }; delete next[job.id]; return next })
			return true
		} catch (error) {
			if (isCurrent()) {
				const message = error instanceof AgentError ? new AgentError(error.code).message
					: error instanceof TranscriptChatError ? new TranscriptChatError(error.code).message : '回答未完成，请检查 AI 助手配置或稍后重试。'
				setRuns((all) => ({ ...all, [job.id]: { ...all[job.id], pending: false, error: message } }))
			}
			return false
		} finally {
			if (active.current.get(job.id) === run) active.current.delete(job.id)
		}
	}, [])

	return { runs, send, cancel }
}
