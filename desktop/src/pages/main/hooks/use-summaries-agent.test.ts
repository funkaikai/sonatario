// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI, inputBudgetBytes, utf8Bytes } from '~/lib/ai'
import { useSummaries } from './use-summaries'
import type { Job, TranscribeQueue } from './use-transcribe-queue'

const mocks = vi.hoisted(() => ({ stream: vi.fn(), ask: vi.fn(), client: vi.fn(), preference: vi.fn(), toastError: vi.fn() }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))
vi.mock('~/lib/ai', async (original) => ({
	...(await original<typeof import('~/lib/ai')>()),
	createClient: (connection: unknown, articleId?: string) => { mocks.client(connection, articleId); return { stream: mocks.stream, ask: mocks.ask } },
}))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

const job = { id: 'job-1', status: 'done', segments: [{ start: 0, stop: 1, text: 'The meeting is Thursday.' }] } as Job

function makeQueue(jobs = [job]) {
	return { jobs, setJobSummary: vi.fn(), setJobThread: vi.fn() } as unknown as TranscribeQueue
}

function useSmallContext() {
	mocks.preference.mockReturnValue({
		ai: {
			...DEFAULT_AI,
			connection: { ...DEFAULT_AI.connection, agent: 'claude', contextTokens: 4096 },
			tasks: { ...DEFAULT_AI.tasks, summary: { ...DEFAULT_AI.tasks.summary, prompt: '{transcript}' } },
		},
	})
}

beforeEach(() => {
	vi.resetAllMocks()
	mocks.preference.mockReturnValue({ ai: { ...DEFAULT_AI, connection: { ...DEFAULT_AI.connection, agent: 'claude' } } })
})
afterEach(() => {
	cleanup()
	vi.restoreAllMocks()
})

describe('CLI Agent results in summaries and questions', () => {
	it('uses the article identity for every chunk and the final summary call', async () => {
		useSmallContext()
		mocks.ask.mockResolvedValue('短摘要')
		mocks.stream.mockResolvedValue('最终摘要')
		const articleId = '11111111-1111-4111-8111-111111111111'
		const current = { ...job, articleId, segments: [{ start: 0, stop: 1, text: '长篇转录内容。'.repeat(2500) }] }
		const value = makeQueue([current])
		const { result } = renderHook(() => useSummaries(value))
		await act(async () => { expect(await result.current.summarize(current)).toBe(true) })
		expect(mocks.ask.mock.calls.length).toBeGreaterThan(1)
		expect(mocks.stream).toHaveBeenCalledOnce()
		expect(mocks.client).toHaveBeenCalledExactlyOnceWith(mocks.preference().ai.connection, articleId)
	})

	it('saves the final native reply even when streamed chunks are partial', async () => {
		mocks.stream.mockImplementation(async (_prompt, onText) => {
			onText('Partial draft')
			return 'Final confirmed answer'
		})
		const queue = makeQueue()
		const { result } = renderHook(() => useSummaries(queue))
		await act(async () => {
			expect(await result.current.summarize(job)).toBe(true)
		})
		expect(queue.setJobSummary).toHaveBeenCalledExactlyOnceWith(job.id, 'Final confirmed answer')
		await act(async () => {
			expect(await result.current.ask(job, 'When?')).toBe(true)
		})
		expect(queue.setJobThread).toHaveBeenCalledExactlyOnceWith(job.id, [{ question: 'When?', answer: 'Final confirmed answer' }])
	})

	it('does not persist streamed text when the process ultimately fails', async () => {
		mocks.stream.mockImplementation(async (_prompt, onText) => {
			onText('Unfinished result')
			throw new Error('CLI 调用失败')
		})
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const queue = makeQueue()
		const { result } = renderHook(() => useSummaries(queue))
		await act(async () => {
			expect(await result.current.summarize(job)).toBe(false)
		})
		expect(queue.setJobSummary).not.toHaveBeenCalled()
		expect(result.current.pending).toEqual({})
		vi.restoreAllMocks()
	})

	it('aborts a running CLI request on unmount and rejects a late reply', async () => {
		let signal: AbortSignal | undefined
		let finish!: (text: string) => void
		mocks.stream.mockImplementation((_prompt, _onText, current: AbortSignal) => {
			signal = current
			return new Promise<string>((resolve) => {
				finish = resolve
			})
		})
		const queue = makeQueue()
		const { result, unmount } = renderHook(() => useSummaries(queue))
		let pending!: Promise<boolean>
		act(() => {
			pending = result.current.summarize(job)
		})
		unmount()
		expect(signal?.aborted).toBe(true)
		finish('Late reply')
		expect(await pending).toBe(false)
		expect(queue.setJobSummary).not.toHaveBeenCalled()
	})

	it('fits Chinese and emoji context plus the newest history within the UTF-8 prompt budget', async () => {
		useSmallContext()
		mocks.stream.mockResolvedValue('Thursday')
		const current = {
			...job,
			segments: [{ start: 0, stop: 1, text: '中文🙂'.repeat(5000) }],
			thread: [
				{ question: 'old-history-marker', answer: '早'.repeat(3000) },
				{ question: 'newest-history-marker', answer: '答🙂'.repeat(3000) },
			],
		}
		const queue = makeQueue([current])
		const { result } = renderHook(() => useSummaries(queue))
		await act(async () => {
			expect(await result.current.ask(current, '请解释一下🙂'.repeat(60))).toBe(true)
		})
		const prompt = mocks.stream.mock.calls[0][0] as string
		expect(utf8Bytes(prompt)).toBeLessThanOrEqual(inputBudgetBytes(4096))
		expect(prompt).toContain('newest-history-marker')
		expect(prompt).not.toContain('old-history-marker')
		expect(prompt).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u)
	})

	it('rejects an oversized question explicitly before invoking the CLI', async () => {
		useSmallContext()
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const queue = makeQueue()
		const { result } = renderHook(() => useSummaries(queue))
		await act(async () => {
			expect(await result.current.ask(job, '🙂'.repeat(3000))).toBe(false)
		})
		expect(mocks.stream).not.toHaveBeenCalled()
		expect(queue.setJobThread).not.toHaveBeenCalled()
		expect(mocks.toastError).toHaveBeenCalledWith('问题过长，请缩短问题后重试。', { position: 'bottom-center' })
		expect(result.current.asking).toEqual({})
	})

	it('recursively reduces partial summaries until the final prompt fits', async () => {
		useSmallContext()
		mocks.ask.mockResolvedValue('P'.repeat(4000))
		mocks.stream.mockResolvedValue('Final summary')
		const current = { ...job, segments: [{ start: 0, stop: 1, text: 'x'.repeat(50_000) }] }
		const queue = makeQueue([current])
		const { result } = renderHook(() => useSummaries(queue))
		await act(async () => {
			expect(await result.current.summarize(current)).toBe(true)
		})
		expect(mocks.ask.mock.calls.length).toBeGreaterThan(7)
		for (const [prompt] of [...mocks.ask.mock.calls, ...mocks.stream.mock.calls]) {
			expect(utf8Bytes(prompt)).toBeLessThanOrEqual(inputBudgetBytes(4096))
		}
		expect(mocks.stream).toHaveBeenCalledOnce()
		expect(queue.setJobSummary).toHaveBeenCalledWith(job.id, 'Final summary')
	})

	it('reserves space for repeated transcript placeholders and keeps speaker text literal', async () => {
		useSmallContext()
		const preference = mocks.preference()
		preference.ai.tasks.summary.prompt = '{speakers}: {transcript}\nCompare: {transcript}'
		mocks.ask.mockResolvedValue('Short result')
		mocks.stream.mockResolvedValue('Final summary')
		const current = { ...job, speakerNames: { 0: 'Speaker {text} %s' }, segments: [{ start: 0, stop: 1, text: '字🙂'.repeat(3000) }] }
		const queue = makeQueue([current])
		const { result } = renderHook(() => useSummaries(queue))
		await act(async () => {
			expect(await result.current.summarize(current)).toBe(true)
		})
		expect(mocks.ask).toHaveBeenCalled()
		for (const [prompt] of [...mocks.ask.mock.calls, ...mocks.stream.mock.calls]) {
			expect(utf8Bytes(prompt)).toBeLessThanOrEqual(inputBudgetBytes(4096))
			expect(prompt).toContain('Speaker {text} %s:')
		}
	})

	it('stops partial summaries that grow instead of converging', async () => {
		useSmallContext()
		vi.spyOn(console, 'error').mockImplementation(() => {})
		mocks.ask.mockResolvedValue('P'.repeat(8200))
		const current = { ...job, segments: [{ start: 0, stop: 1, text: 'x'.repeat(20_000) }] }
		const queue = makeQueue([current])
		const { result } = renderHook(() => useSummaries(queue))
		await act(async () => {
			expect(await result.current.summarize(current)).toBe(false)
		})
		expect(mocks.ask).toHaveBeenCalledTimes(3)
		expect(mocks.stream).not.toHaveBeenCalled()
		expect(queue.setJobSummary).not.toHaveBeenCalled()
		expect(result.current.errors[job.id]).toContain('没有缩短内容')
	})

	it('limits slowly converging partial summaries to five rounds', async () => {
		useSmallContext()
		vi.spyOn(console, 'error').mockImplementation(() => {})
		let calls = 0
		mocks.ask.mockImplementation(async () => 'P'.repeat(6500 - Math.floor(calls++ / 3) * 100))
		const current = { ...job, segments: [{ start: 0, stop: 1, text: 'x'.repeat(20_000) }] }
		const queue = makeQueue([current])
		const { result } = renderHook(() => useSummaries(queue))
		await act(async () => {
			expect(await result.current.summarize(current)).toBe(false)
		})
		expect(mocks.ask).toHaveBeenCalledTimes(15)
		expect(mocks.stream).not.toHaveBeenCalled()
		expect(queue.setJobSummary).not.toHaveBeenCalled()
		expect(result.current.errors[job.id]).toContain('多轮汇总仍过长')
	})

	it('appends a pending answer to current history after an earlier entry is deleted', async () => {
		let finish!: (text: string) => void
		mocks.stream.mockImplementation(
			() =>
				new Promise<string>((resolve) => {
					finish = resolve
				}),
		)
		const deleted = { question: 'delete this', answer: 'old answer' }
		const retained = { question: 'keep this', answer: 'retained answer' }
		const current = { ...job, thread: [deleted, retained] }
		const queue = makeQueue([current])
		const { result, rerender } = renderHook(({ queue }) => useSummaries(queue), { initialProps: { queue } })
		let pending!: Promise<boolean>
		act(() => {
			pending = result.current.ask(current, 'New question')
		})
		act(() => {
			result.current.removeThreadEntry(current, 0)
		})
		expect(queue.setJobThread).toHaveBeenLastCalledWith(job.id, [retained])
		rerender({ queue: { ...queue, jobs: [{ ...current, thread: [retained] }] } })
		await act(async () => {
			finish('New answer')
			expect(await pending).toBe(true)
		})
		expect(queue.setJobThread).toHaveBeenLastCalledWith(job.id, [retained, { question: 'New question', answer: 'New answer' }])
	})

	it('aborts summary and question requests when their job is deleted and ignores late replies', async () => {
		const requests: { signal: AbortSignal; finish: (text: string) => void }[] = []
		mocks.stream.mockImplementation(
			(_prompt, _onText, signal: AbortSignal) =>
				new Promise<string>((finish) => {
					requests.push({ signal, finish })
				}),
		)
		const queue = makeQueue()
		const { result, rerender } = renderHook(({ queue }) => useSummaries(queue), { initialProps: { queue } })
		let pending!: Promise<boolean>[]
		act(() => {
			pending = [result.current.summarize(job), result.current.ask(job, 'When?')]
		})
		rerender({ queue: { ...queue, jobs: [] } })
		expect(requests).toHaveLength(2)
		expect(requests.every(({ signal }) => signal.aborted)).toBe(true)
		await act(async () => {
			requests.forEach(({ finish }) => finish('Late answer'))
			expect(await Promise.all(pending)).toEqual([false, false])
		})
		expect(queue.setJobSummary).not.toHaveBeenCalled()
		expect(queue.setJobThread).not.toHaveBeenCalled()
	})
})
