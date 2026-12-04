// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentError } from '~/lib/ai/client'
import { BUNDLED_DSH, DEFAULT_AI } from '~/lib/ai/config'
import type { ReadingDraft } from '~/lib/ai/reading-draft'
import type { Job, TranscribeQueue } from './transcribe-queue-types'
import { useProofreading } from './use-proofreading'

const mocks = vi.hoisted(() => ({ proofread: vi.fn(), preference: vi.fn() }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))
vi.mock('~/lib/ai/reading-draft', () => ({
	proofreadTranscript: mocks.proofread,
	readingSource: (segments: Job['segments']) => segments.map((segment) => segment.text).join(''),
	validReadingDraft: (draft: ReadingDraft | undefined, segments: Job['segments']) => Boolean(draft && draft.source === segments.map((segment) => segment.text).join('')),
}))

const sample = (extra: Partial<Job> = {}): Job => ({ id: 'one', name: 'sample', path: '/sample', status: 'done', progress: 100,
	segments: [{ start: 0, stop: 20, text: '保留全部内容。' }], ...extra })
const draft: ReadingDraft = { text: '保留全部内容。', source: '保留全部内容。', agent: 'claude', skillVersion: '1' }
const queue = (jobs: Job[]) => ({ jobs, setJobReadingDraft: vi.fn() }) as unknown as TranscribeQueue
function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => { resolve = done })
	return { promise, resolve }
}
beforeEach(() => {
	vi.resetAllMocks()
	const ai = structuredClone(DEFAULT_AI)
	ai.connection.agent = 'claude'
	ai.connection.agents.claude.executable = '/configured/claude'
	mocks.preference.mockReturnValue({ ai })
	mocks.proofread.mockResolvedValue(draft)
})
afterEach(cleanup)

describe('bundled proofreading lifecycle', () => {
	it('passes the stable article identity to every proofreading run', async () => {
		const articleId = '11111111-1111-4111-8111-111111111111'
		const value = queue([sample({ articleId })])
		renderHook(() => useProofreading(value))
		await waitFor(() => expect(value.setJobReadingDraft).toHaveBeenCalledOnce())
		expect(mocks.proofread.mock.calls[0][6]).toBe(articleId)
	})

	it('runs once on completion independently of summary settings and saves the full draft', async () => {
		const initial = queue([sample({ status: 'running' })])
		const { rerender } = renderHook(({ value }) => useProofreading(value), { initialProps: { value: initial } })
		expect(mocks.proofread).not.toHaveBeenCalled()
		const completed = queue([sample()])
		rerender({ value: completed })
		await waitFor(() => expect(completed.setJobReadingDraft).toHaveBeenCalledWith('one', draft))
		rerender({ value: queue([sample()]) })
		expect(mocks.proofread).toHaveBeenCalledOnce()
	})

	it('uses configured DSH for new completions and reads the latest selection for manual regeneration', async () => {
		const ai = structuredClone(DEFAULT_AI)
		ai.connection.agents.dsh.executable = BUNDLED_DSH
		ai.connection.agents.codex.executable = '/configured/codex'
		mocks.preference.mockReturnValue({ ai })
		const dshDraft: ReadingDraft = { ...draft, agent: 'dsh' }
		mocks.proofread.mockResolvedValueOnce(dshDraft)
		const value = queue([sample()])
		const { result, rerender } = renderHook(() => useProofreading(value))
		await waitFor(() => expect(value.setJobReadingDraft).toHaveBeenCalledWith('one', dshDraft))
		expect(mocks.proofread.mock.calls[0][0]).toMatchObject({ agent: 'dsh', agents: { dsh: { executable: BUNDLED_DSH } } })

		mocks.preference.mockReturnValue({ ai: { ...ai, connection: { ...ai.connection, agent: 'codex' } } })
		rerender()
		expect(mocks.proofread).toHaveBeenCalledOnce()
		await act(async () => { expect(await result.current.generate(value.jobs[0])).toBe(true) })
		expect(mocks.proofread.mock.calls[1][0]).toMatchObject({ agent: 'codex' })
	})

	it('shows a safe provider-specific diagnostic when DSH proofreading fails', async () => {
		const ai = structuredClone(DEFAULT_AI)
		ai.connection.agents.dsh.executable = BUNDLED_DSH
		mocks.preference.mockReturnValue({ ai })
		mocks.proofread.mockRejectedValueOnce(new AgentError('dsh_auth_required'))
		const value = queue([sample()])
		const { result } = renderHook(() => useProofreading(value))
		await waitFor(() => expect(result.current.errors.one).toContain('DeepSeek API Key'))
		expect(result.current.errors.one).toContain('原始转录已保留')
		expect(value.setJobReadingDraft).not.toHaveBeenCalled()
	})

	it('keeps history manual and does not automatically regenerate an existing valid draft', async () => {
		const value = queue([sample({ hydrated: true })])
		const { result } = renderHook(() => useProofreading(value))
		expect(mocks.proofread).not.toHaveBeenCalled()
		await act(async () => { expect(await result.current.generate(value.jobs[0])).toBe(true) })
		expect(value.setJobReadingDraft).toHaveBeenCalledOnce()
	})

	it.each([null, 'codex'] as const)('quietly skips an unconfigured %s CLI and keeps the original view', async (agent) => {
		const value = queue([sample()])
		mocks.preference.mockReturnValue({ ai: { ...DEFAULT_AI, connection: { ...DEFAULT_AI.connection, agent } } })
		const { result, rerender } = renderHook(() => useProofreading(value))
		expect(result.current.errors).toEqual({})
		expect(result.current.pending).toEqual({})
		expect(result.current.skipped).toEqual({ one: true })
		expect(result.current.showReading).toBeNull()
		expect(mocks.proofread).not.toHaveBeenCalled()
		await act(async () => { expect(await result.current.generate(value.jobs[0])).toBe(false) })
		expect(result.current.showReading).toBeNull()
		const ai = structuredClone(DEFAULT_AI)
		ai.connection.agent = 'codex'
		ai.connection.agents.codex.executable = '/configured/codex'
		mocks.preference.mockReturnValue({ ai })
		rerender()
		expect(mocks.proofread).not.toHaveBeenCalled()
		await act(async () => { expect(await result.current.generate(value.jobs[0])).toBe(true) })
		expect(result.current.skipped).toEqual({})
	})

	it('does not backfill a skipped batch after setup but automatically processes new completions', async () => {
		const value = queue([sample(), sample({ id: 'two' })])
		mocks.preference.mockReturnValue({ ai: structuredClone(DEFAULT_AI) })
		const { result, rerender } = renderHook(({ input }) => useProofreading(input), { initialProps: { input: value } })
		expect(mocks.proofread).not.toHaveBeenCalled()
		const ai = structuredClone(DEFAULT_AI)
		ai.connection.agent = 'codex'
		ai.connection.agents.codex.executable = '/configured/codex'
		mocks.preference.mockReturnValue({ ai })
		rerender({ input: value })
		expect(mocks.proofread).not.toHaveBeenCalled()
		expect(result.current.skipped).toEqual({ one: true, two: true })
		const updated = queue([...value.jobs, sample({ id: 'three' })])
		rerender({ input: updated })
		await waitFor(() => expect(updated.setJobReadingDraft).toHaveBeenCalledExactlyOnceWith('three', draft))
		expect(mocks.proofread).toHaveBeenCalledOnce()
		expect(Object.values(result.current.errors).filter(Boolean)).toEqual([])
	})

	it('discards late success after cancellation and supports an explicit retry', async () => {
		const response = deferred<ReadingDraft>()
		mocks.proofread.mockReturnValueOnce(response.promise)
		const value = queue([sample()])
		const { result } = renderHook(() => useProofreading(value))
		expect(result.current.pending.one).toBe(true)
		const signal = mocks.proofread.mock.calls[0][3] as AbortSignal
		act(() => result.current.cancel('one'))
		expect(signal.aborted).toBe(true)
		await act(async () => { response.resolve(draft); await response.promise })
		expect(value.setJobReadingDraft).not.toHaveBeenCalled()
		await act(async () => { expect(await result.current.generate(value.jobs[0])).toBe(true) })
		expect(value.setJobReadingDraft).toHaveBeenCalledOnce()
	})

	it.each(['edit', 'delete'] as const)('ignores partial and final results after source %s', async (change) => {
		const response = deferred<ReadingDraft>()
		mocks.proofread.mockReturnValue(response.promise)
		const value = queue([sample()])
		const { result, rerender } = renderHook(({ input }) => useProofreading(input), { initialProps: { input: value } })
		const progress = mocks.proofread.mock.calls[0][4]
		const onDraft = mocks.proofread.mock.calls[0][5]
		act(() => { progress(1, 3); onDraft('部分内容') })
		expect(result.current.drafts.one).toBe('部分内容')
		rerender({ input: queue(change === 'delete' ? [] : [sample({ segments: [{ start: 0, stop: 20, text: '用户编辑过的内容。' }] })]) })
		expect((mocks.proofread.mock.calls[0][3] as AbortSignal).aborted).toBe(true)
		await act(async () => { response.resolve(draft); await response.promise })
		expect(value.setJobReadingDraft).not.toHaveBeenCalled()
		expect(result.current.drafts.one).toBeUndefined()
	})

	it('keeps raw failure details out of the interface', async () => {
		mocks.proofread.mockRejectedValueOnce(new Error('private transcript or path'))
		const { result, unmount } = renderHook(() => useProofreading(queue([sample()])))
		await waitFor(() => expect(result.current.errors.one).toContain('校对未完成'))
		expect(result.current.errors.one).not.toContain('private')
		unmount()
	})

	it('aborts on unmount and discards the final result', async () => {
		const response = deferred<ReadingDraft>()
		mocks.proofread.mockReturnValue(response.promise)
		const value = queue([sample()])
		const { unmount } = renderHook(() => useProofreading(value))
		const signal = mocks.proofread.mock.calls[0][3] as AbortSignal
		unmount()
		expect(signal.aborted).toBe(true)
		await act(async () => { response.resolve(draft); await response.promise })
		expect(value.setJobReadingDraft).not.toHaveBeenCalled()
	})

	it('automatically processes batch jobs sequentially', async () => {
		const first = deferred<ReadingDraft>()
		mocks.proofread.mockReturnValueOnce(first.promise).mockResolvedValue(draft)
		const value = queue([sample(), sample({ id: 'two' })])
		renderHook(() => useProofreading(value))
		expect(mocks.proofread).toHaveBeenCalledOnce()
		await act(async () => { first.resolve(draft); await first.promise })
		await waitFor(() => expect(value.setJobReadingDraft).toHaveBeenCalledTimes(2))
	})
})
