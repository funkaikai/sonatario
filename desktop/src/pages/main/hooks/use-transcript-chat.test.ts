// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentError } from '~/lib/ai/client'
import { BUNDLED_DSH, DEFAULT_AI } from '~/lib/ai/config'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import { TranscriptChatError } from '../lib/transcript-chat'
import type { Job, TranscribeQueue } from './transcribe-queue-types'
import { useTranscriptChat } from './use-transcript-chat'

const mocks = vi.hoisted(() => ({ answer: vi.fn(), createClient: vi.fn(), preference: vi.fn() }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))
vi.mock('~/lib/ai/client', async (original) => ({ ...(await original<typeof import('~/lib/ai/client')>()), createClient: mocks.createClient }))
vi.mock('../lib/transcript-chat', async (original) => ({ ...(await original<typeof import('../lib/transcript-chat')>()), answerTranscript: mocks.answer }))

const job = (extra: Partial<Job> = {}): Job => ({ id: 'one', name: '文章', path: '/private/article.wav', status: 'done', progress: 100,
	segments: [{ start: 0, stop: 10, text: '完整的文章内容。' }], ...extra })
const queue = (jobs = [job()]) => ({ jobs, selectedId: jobs[0]?.id, setJobThread: vi.fn() }) as unknown as TranscribeQueue
const client = { ask: vi.fn(), stream: vi.fn() }
function deferred() {
	let resolve!: (value: string) => void
	const promise = new Promise<string>((done) => { resolve = done })
	return { resolve, promise }
}
function preference() {
	const ai = structuredClone(DEFAULT_AI)
	ai.connection.agent = 'claude'
	ai.connection.agents.claude.executable = '/configured/claude'
	ai.connection.agents.codex = { executable: '/private/codex', model: 'custom-model' }
	return { ai }
}
beforeEach(() => {
	vi.resetAllMocks()
	mocks.preference.mockReturnValue(preference())
	mocks.createClient.mockReturnValue(client)
	mocks.answer.mockResolvedValue('最终完整回答。')
})
afterEach(cleanup)

describe('document chat lifecycle', () => {
	it('cancels while preparing a legacy article ID without sending a model request', async () => {
		const identity = deferred()
		const value = queue()
		value.prepareArticleUsage = vi.fn().mockReturnValue(identity.promise)
		const { result } = renderHook(() => useTranscriptChat(value))
		let pending!: Promise<boolean>
		act(() => { pending = result.current.send(value.jobs[0], '问题') })
		expect(mocks.createClient).not.toHaveBeenCalled()
		act(() => result.current.cancel('one'))
		await act(async () => {
			identity.resolve('11111111-1111-4111-8111-111111111111')
			expect(await pending).toBe(false)
		})
		expect(mocks.answer).not.toHaveBeenCalled()
	})

	it('never sends on mount and uses the selected DSH even with Codex configured and automatic summary disabled', async () => {
		const value = queue()
		const settings = mocks.preference()
		settings.ai.connection.agent = 'dsh'
		settings.ai.connection.agents.dsh.executable = BUNDLED_DSH
		const { result } = renderHook(() => useTranscriptChat(value))
		expect(result.current.runs).toEqual({})
		expect(mocks.createClient).not.toHaveBeenCalled()
		expect(mocks.answer).not.toHaveBeenCalled()
		await act(async () => { expect(await result.current.send(value.jobs[0], ' 总结全文 ')).toBe(true) })
		expect(mocks.createClient).toHaveBeenCalledExactlyOnceWith(settings.ai.connection, undefined)
		expect(mocks.createClient.mock.calls[0][0]).not.toBe(settings.ai.connection)
		expect(settings.ai.connection.agent).toBe('dsh')
		expect(settings.ai.tasks.summary.enabled).toBe(false)
		expect(mocks.answer.mock.calls[0][0]).toMatchObject({ client, source: '完整的文章内容。', question: '总结全文', history: [] })
		expect(value.setJobThread).toHaveBeenCalledExactlyOnceWith('one', [{ question: '总结全文', answer: '最终完整回答。' }])
		expect(result.current.runs.one).toBeUndefined()
	})

	it.each([null, 'dsh'] as const)('requires the selected Agent to be configured even with a saved Codex connection (%s)', async (agent) => {
		const settings = preference()
		settings.ai.connection.agent = agent
		mocks.preference.mockReturnValue(settings)
		const value = queue()
		const { result } = renderHook(() => useTranscriptChat(value))
		await act(async () => { expect(await result.current.send(value.jobs[0], '核心观点？')).toBe(false) })
		expect(mocks.createClient).not.toHaveBeenCalled()
		expect(result.current.runs.one.error).toContain('选择并配置默认 Agent')
	})

	it.each(['unconfigured', 'running', 'empty', 'long'] as const)('keeps the question and provides guidance for %s without calling a CLI', async (reason) => {
		const value = queue([job(reason === 'running' ? { status: 'running' } : reason === 'empty' ? { segments: [] } : {})])
		if (reason === 'unconfigured') mocks.preference.mockReturnValue({ ai: structuredClone(DEFAULT_AI) })
		const question = reason === 'long' ? '🙂'.repeat(4001) : '这篇讲什么？'
		const { result } = renderHook(() => useTranscriptChat(value))
		await act(async () => { expect(await result.current.send(value.jobs[0], question)).toBe(false) })
		expect(mocks.answer).not.toHaveBeenCalled()
		expect(mocks.createClient).not.toHaveBeenCalled()
		expect(result.current.runs.one).toMatchObject({ question, pending: false, draft: '', error: expect.any(String) })
		expect(value.setJobThread).not.toHaveBeenCalled()
	})

	it('streams progress and text while saving only the final reply, and rejects synchronous duplicates', async () => {
		const response = deferred()
		mocks.answer.mockReturnValueOnce(response.promise)
		const value = queue()
		const { result } = renderHook(() => useTranscriptChat(value))
		let first!: Promise<boolean>
		let duplicate!: Promise<boolean>
		act(() => {
			first = result.current.send(value.jobs[0], '问题')
			duplicate = result.current.send(value.jobs[0], '重复问题')
		})
		expect(await duplicate).toBe(false)
		expect(result.current.runs.one).toEqual({ question: '问题', draft: '', agent: 'claude', pending: true })
		const request = mocks.answer.mock.calls[0][0]
		act(() => { request.onText('部分'); request.onText('草稿'); request.onProgress({ done: 1, total: 3 }) })
		expect(result.current.runs.one).toMatchObject({ draft: '部分草稿', progress: { done: 1, total: 3 }, pending: true })
		await act(async () => { response.resolve(' 最终确认的回答 '); expect(await first).toBe(true) })
		expect(value.setJobThread).toHaveBeenCalledExactlyOnceWith('one', [{ question: '问题', answer: '最终确认的回答' }])
		expect(mocks.answer).toHaveBeenCalledOnce()
	})

	it('keeps document and connection snapshots while selecting another document or changing settings', async () => {
		const response = deferred()
		mocks.answer.mockReturnValueOnce(response.promise)
		const first = job({ thread: [{ question: '旧问题', answer: '旧答案' }] })
		const second = job({ id: 'two' })
		const value = queue([first, second])
		const { result, rerender } = renderHook(({ input }) => useTranscriptChat(input), { initialProps: { input: value } })
		let pending!: Promise<boolean>
		act(() => { pending = result.current.send(first, '问题') })
		const request = mocks.answer.mock.calls[0][0]
		const settings = preference()
		settings.ai.connection.agent = 'dsh'
		settings.ai.connection.agents.dsh.executable = BUNDLED_DSH
		mocks.preference.mockReturnValue(settings)
		rerender({ input: { ...value, selectedId: 'two', selectedJob: second } })
		expect(request.signal.aborted).toBe(false)
		expect(request.history).not.toBe(first.thread)
		expect(request.history).toEqual(first.thread)
		expect(result.current.runs.one.agent).toBe('claude')
		expect(mocks.createClient.mock.calls[0][0]).toMatchObject({ agent: 'claude', agents: { claude: { executable: '/configured/claude' } } })
		await act(async () => { response.resolve('第一篇的回答'); expect(await pending).toBe(true) })
		expect(value.setJobThread).toHaveBeenCalledExactlyOnceWith('one', [...first.thread!, { question: '问题', answer: '第一篇的回答' }])
		await act(async () => { expect(await result.current.send(second, '新问题')).toBe(true) })
		expect(mocks.createClient).toHaveBeenLastCalledWith(settings.ai.connection, undefined)
	})

	it('keeps concurrent document answers, progress and cancellation separate', async () => {
		const first = deferred()
		const second = deferred()
		mocks.answer.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
		const articleOne = '11111111-1111-4111-8111-111111111111'
		const articleTwo = '22222222-2222-4222-8222-222222222222'
		const value = queue([job({ articleId: articleOne }), job({ id: 'two', articleId: articleTwo, segments: [{ start: 0, stop: 1, text: '第二篇。' }] })])
		const { result } = renderHook(() => useTranscriptChat(value))
		let one!: Promise<boolean>
		let two!: Promise<boolean>
		act(() => {
			one = result.current.send(value.jobs[0], '第一问')
			two = result.current.send(value.jobs[1], '第二问')
		})
		const a = mocks.answer.mock.calls[0][0]
		const b = mocks.answer.mock.calls[1][0]
		expect(mocks.createClient.mock.calls.map(([, articleId]) => articleId)).toEqual([articleOne, articleTwo])
		act(() => { a.onText('第一篇草稿'); b.onText('第二篇草稿'); b.onProgress({ done: 2, total: 3 }) })
		expect(result.current.runs.one).toMatchObject({ draft: '第一篇草稿', pending: true })
		expect(result.current.runs.two).toMatchObject({ draft: '第二篇草稿', pending: true, progress: { done: 2, total: 3 } })
		act(() => { result.current.cancel('one') })
		expect(a.signal.aborted).toBe(true)
		expect(b.signal.aborted).toBe(false)
		await act(async () => { second.resolve('第二篇完整回答'); expect(await two).toBe(true) })
		await act(async () => { first.resolve('第一篇迟到回答'); expect(await one).toBe(false) })
		expect(value.setJobThread).toHaveBeenCalledExactlyOnceWith('two', [{ question: '第二问', answer: '第二篇完整回答' }])
		expect(result.current.runs.one).toMatchObject({ question: '第一问', pending: false })
		expect(result.current.runs.two).toBeUndefined()
	})

	it('uses the readable draft but permits background proofreading to finish when the original remains unchanged', async () => {
		const response = deferred()
		mocks.answer.mockReturnValueOnce(response.promise)
		const source = job()
		const current = { ...source, readingDraft: { text: '校对后的正文。', source: readingSource(source.segments), agent: 'codex' as const, skillVersion: READING_SKILL_VERSION } }
		const value = queue([current])
		const { result, rerender } = renderHook(({ input }) => useTranscriptChat(input), { initialProps: { input: value } })
		let pending!: Promise<boolean>
		act(() => { pending = result.current.send(current, '问题') })
		expect(mocks.answer.mock.calls[0][0].source).toBe('校对后的正文。')
		rerender({ input: { ...value, jobs: [{ ...current, readingDraft: { ...current.readingDraft, text: '再次校对正文。' } }] } })
		expect(mocks.answer.mock.calls[0][0].signal.aborted).toBe(false)
		await act(async () => { response.resolve('回答'); expect(await pending).toBe(true) })
		expect(value.setJobThread).toHaveBeenCalledOnce()
	})

	it('stops immediately and ignores old chunks and replies after retry has begun', async () => {
		const old = deferred()
		const retry = deferred()
		mocks.answer.mockReturnValueOnce(old.promise).mockReturnValueOnce(retry.promise)
		const value = queue()
		const { result } = renderHook(() => useTranscriptChat(value))
		let first!: Promise<boolean>
		act(() => { first = result.current.send(value.jobs[0], '原问题') })
		const oldRequest = mocks.answer.mock.calls[0][0]
		act(() => { oldRequest.onText('未完成'); result.current.cancel('one') })
		expect(oldRequest.signal.aborted).toBe(true)
		expect(result.current.runs.one).toMatchObject({ question: '原问题', pending: false, draft: '未完成', error: expect.stringContaining('已停止') })
		let second!: Promise<boolean>
		act(() => { second = result.current.send(value.jobs[0], '新问题') })
		act(() => { oldRequest.onText('迟到内容'); oldRequest.onProgress({ done: 9, total: 9 }) })
		await act(async () => { old.resolve('迟到回答'); expect(await first).toBe(false) })
		expect(result.current.runs.one).toEqual({ question: '新问题', draft: '', agent: 'claude', pending: true })
		await act(async () => { retry.resolve('正确回答'); expect(await second).toBe(true) })
		expect(value.setJobThread).toHaveBeenCalledExactlyOnceWith('one', [{ question: '新问题', answer: '正确回答' }])
	})

	it.each(['edit', 'speaker', 'delete', 'status'] as const)('discards late output after document %s', async (change) => {
		const response = deferred()
		mocks.answer.mockReturnValueOnce(response.promise)
		const current = job({ segments: [{ start: 0, stop: 10, text: '原始内容', speaker: 0 }] })
		const value = queue([current])
		const { result, rerender } = renderHook(({ input }) => useTranscriptChat(input), { initialProps: { input: value } })
		let pending!: Promise<boolean>
		act(() => { pending = result.current.send(current, '问题') })
		const request = mocks.answer.mock.calls[0][0]
		const changed = change === 'edit' ? { ...current, segments: [{ start: 0, stop: 10, text: '改了的正文' }] }
			: change === 'speaker' ? { ...current, speakerNames: { 0: '新发言者' } }
				: { ...current, status: 'running' as const }
		rerender({ input: { ...value, jobs: change === 'delete' ? [] : [changed] } })
		expect(request.signal.aborted).toBe(true)
		act(() => { request.onText('迟到'); request.onProgress({ done: 1, total: 1 }) })
		await act(async () => { response.resolve('迟到回答'); expect(await pending).toBe(false) })
		expect(value.setJobThread).not.toHaveBeenCalled()
		if (change === 'delete') expect(result.current.runs.one).toBeUndefined()
		else expect(result.current.runs.one).toMatchObject({ pending: false, question: '问题', error: expect.stringContaining('已停止') })
	})

	it('aborts on unmount without persisting a late result', async () => {
		const response = deferred()
		mocks.answer.mockReturnValueOnce(response.promise)
		const value = queue()
		const { result, unmount } = renderHook(() => useTranscriptChat(value))
		let pending!: Promise<boolean>
		act(() => { pending = result.current.send(value.jobs[0], '问题') })
		const request = mocks.answer.mock.calls[0][0]
		unmount()
		expect(request.signal.aborted).toBe(true)
		request.onText('迟到')
		response.resolve('迟到回答')
		expect(await pending).toBe(false)
		expect(value.setJobThread).not.toHaveBeenCalled()
	})

	it('appends to the latest history without restoring a deleted entry', async () => {
		const response = deferred()
		mocks.answer.mockReturnValueOnce(response.promise)
		const retained = { question: '保留的问题', answer: '保留的答案' }
		const current = job({ thread: [{ question: '删除', answer: '删除' }, retained] })
		const value = queue([current])
		const { result, rerender } = renderHook(({ input }) => useTranscriptChat(input), { initialProps: { input: value } })
		let pending!: Promise<boolean>
		act(() => { pending = result.current.send(current, '新问题') })
		rerender({ input: { ...value, jobs: [{ ...current, thread: [retained] }] } })
		await act(async () => { response.resolve('新回答'); expect(await pending).toBe(true) })
		expect(value.setJobThread).toHaveBeenCalledExactlyOnceWith('one', [retained, { question: '新问题', answer: '新回答' }])
	})

	it('keeps synchronously completed sends current before the queue publishes saved history', async () => {
		const value = queue()
		const { result } = renderHook(() => useTranscriptChat(value))
		await act(async () => {
			expect(await result.current.send(value.jobs[0], '第一问')).toBe(true)
			expect(await result.current.send(value.jobs[0], '第二问')).toBe(true)
		})
		expect(mocks.answer.mock.calls[1][0].history).toEqual([{ question: '第一问', answer: '最终完整回答。' }])
		expect(value.setJobThread).toHaveBeenLastCalledWith('one', [
			{ question: '第一问', answer: '最终完整回答。' }, { question: '第二问', answer: '最终完整回答。' },
		])
	})

	it('replaces raw failure details with a safe message and retains the question for retry', async () => {
		mocks.answer.mockRejectedValueOnce(new Error('private /path API_KEY user content'))
		const value = queue()
		const { result } = renderHook(() => useTranscriptChat(value))
		await act(async () => { expect(await result.current.send(value.jobs[0], '失败的问题')).toBe(false) })
		expect(result.current.runs.one).toMatchObject({ question: '失败的问题', pending: false, error: '回答未完成，请检查 AI 助手配置或稍后重试。' })
		expect(value.setJobThread).not.toHaveBeenCalled()
		await act(async () => { expect(await result.current.send(value.jobs[0], '失败的问题')).toBe(true) })
		expect(value.setJobThread).toHaveBeenCalledOnce()
	})

	it('publicizes only known CLI error messages, even if the thrown message was mutated', async () => {
		const error = new AgentError('timeout')
		error.message = 'private credentials'
		mocks.answer.mockRejectedValueOnce(error)
		const value = queue()
		const { result } = renderHook(() => useTranscriptChat(value))
		await act(async () => { expect(await result.current.send(value.jobs[0], '问题')).toBe(false) })
		expect(result.current.runs.one.error).toBe(new AgentError('timeout').message)
	})

	it('shows controlled context errors and rejects empty successful responses', async () => {
		const safeError = new TranscriptChatError('question')
		safeError.message = 'private credentials in a mutated error'
		mocks.answer.mockRejectedValueOnce(safeError).mockResolvedValueOnce(' ')
		const value = queue()
		const { result } = renderHook(() => useTranscriptChat(value))
		await act(async () => { expect(await result.current.send(value.jobs[0], '问题')).toBe(false) })
		expect(result.current.runs.one.error).toBe(new TranscriptChatError('question').message)
		await act(async () => { expect(await result.current.send(value.jobs[0], '问题')).toBe(false) })
		expect(result.current.runs.one.error).toBe(new AgentError('empty_result').message)
		expect(value.setJobThread).not.toHaveBeenCalled()
	})
})
