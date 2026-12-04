// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import type { Transcript } from '~/lib/transcript'
import type { TranscriptRecord } from '~/lib/transcripts-store'
import { createNote } from '~/lib/notes'
import { reconcileProjectName, useTranscribeQueue } from './use-transcribe-queue'
import { useProofreading } from './use-proofreading'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn(), preference: vi.fn(), proofread: vi.fn(), write: vi.fn() }))
vi.mock('@tauri-apps/api/core', async (original) => ({ ...(await original<typeof import('@tauri-apps/api/core')>()), invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(vi.fn()), emit: mocks.emit }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))
vi.mock('~/lib/ai/reading-draft', async (original) => ({ ...(await original<typeof import('~/lib/ai/reading-draft')>()), proofreadTranscript: mocks.proofread }))
vi.mock('~/lib/transcripts-store', async (original) => ({ ...(await original<typeof import('~/lib/transcripts-store')>()), updateTranscriptContent: mocks.write }))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: { queue: 'queue' }, startKeepAwake: vi.fn(), stopKeepAwake: vi.fn() }))
vi.mock('~/lib/analytics', () => ({
	trackGpuOutOfMemory: vi.fn(),
	trackTranscribeCancelled: vi.fn(),
	trackTranscribeFailed: vi.fn(),
	trackTranscribeStarted: vi.fn(),
	trackTranscribeSucceeded: vi.fn(),
}))

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => { resolve = done })
	return { promise, resolve }
}

const record: TranscriptRecord = { version: 1, name: 'New recording', sourcePath: '/recording.wav', createdAt: new Date(0).toISOString(), segments: [] }
const savedPath = '/projects/recording/transcript.vibe.json'
const segments = [{ start: 0, stop: 100, text: '这段内容需要校对。' }]

beforeEach(() => {
	vi.clearAllMocks()
	mocks.invoke.mockResolvedValue(undefined)
	mocks.write.mockResolvedValue(true)
	const ai = structuredClone(DEFAULT_AI)
	ai.connection.agent = 'codex'
	ai.connection.agents.codex.executable = '/configured/codex'
	mocks.preference.mockReturnValue({
		modelPath: '/model', modelOptions: { lang: 'zh' }, modelMetadata: { capabilities: { engine: 'qwen3-asr' } },
		autoExport: { enabled: false }, saveTranscripts: true, ai,
	})
	mocks.proofread.mockImplementation(async (_connection, input) => ({
		text: '这段内容需要校对。', source: readingSource(input), agent: 'codex', skillVersion: READING_SKILL_VERSION,
	}))
})
afterEach(cleanup)

function setupTranscription() {
	const response = deferred<Transcript>()
	mocks.invoke.mockImplementation((command: string) => command === 'transcribe' ? response.promise : Promise.resolve(undefined))
	const hook = renderHook(() => {
		const queue = useTranscribeQueue()
		const proofreading = useProofreading(queue)
		return { queue, proofreading }
	})
	let jobId!: string
	act(() => { jobId = hook.result.current.queue.hydrate(record, savedPath, '/recording.wav', 'record')! })
	act(() => hook.result.current.queue.transcribeJob(jobId))
	return { ...hook, response, jobId }
}

describe('transcription completion and bundled proofreading', () => {
	it('rehydrates the same article UUID while assigning a new runtime job ID', () => {
		const articleId = '11111111-1111-4111-8111-111111111111'
		const first = renderHook(() => useTranscribeQueue())
		act(() => { first.result.current.hydrate({ ...record, articleId }, savedPath) })
		const runtimeId = first.result.current.selectedJob!.id
		first.unmount()
		const second = renderHook(() => useTranscribeQueue())
		act(() => { second.result.current.hydrate({ ...record, articleId }, '/renamed/transcript.vibe.json') })
		expect(second.result.current.selectedJob?.id).not.toBe(runtimeId)
		expect(second.result.current.selectedJob?.articleId).toBe(articleId)
	})

	it('hydrates personal notes and preserves them when the original recording is transcribed later', async () => {
		const response = deferred<Transcript>()
		mocks.invoke.mockImplementation((command: string) => command === 'transcribe' ? response.promise : Promise.resolve(undefined))
		const note = createNote(record, '我的演讲准备笔记', ['会议'])
		const { result } = renderHook(() => useTranscribeQueue())
		let id!: string
		act(() => { id = result.current.hydrate({ ...record, note }, savedPath)! })
		expect(result.current.selectedJob?.note).toEqual(note)
		act(() => result.current.transcribeJob(id))
		await waitFor(() => expect(result.current.jobs[0].status).toBe('running'))
		await act(async () => { response.resolve({ segments }); await response.promise })
		await waitFor(() => expect(result.current.jobs[0].status).toBe('done'))
		expect(result.current.jobs[0].note).toEqual(note)
		await waitFor(() => expect(mocks.write).toHaveBeenCalledWith(savedPath, expect.objectContaining({ note, segments })))
	})

	it('keeps restored collection membership when transcribing an empty saved member', async () => {
		const collection = { platform: 'bilibili' as const, id: 'season:123:456', title: '合集标题', url: 'https://space.bilibili.com/123/lists/456?type=season', index: 2 }
		const response = deferred<Transcript>()
		mocks.invoke.mockImplementation((command: string) => command === 'transcribe' ? response.promise : Promise.resolve(undefined))
		const { result } = renderHook(() => useTranscribeQueue())
		let id!: string
		act(() => { id = result.current.hydrate({ ...record, collection }, savedPath)! })
		expect(result.current.selectedJob?.collection).toEqual(collection)
		act(() => result.current.transcribeJob(id))
		await waitFor(() => expect(result.current.jobs[0].status).toBe('running'))
		await act(async () => { response.resolve({ segments }); await response.promise })
		await waitFor(() => expect(result.current.jobs[0].status).toBe('done'))
		expect(result.current.jobs[0].collection).toEqual(collection)
	})

	it('saves and shows the original after local transcription when the preferred CLI was never configured', async () => {
		const preference = mocks.preference()
		mocks.preference.mockReturnValue({ ...preference, ai: structuredClone(DEFAULT_AI) })
		const { result, response } = setupTranscription()
		await waitFor(() => expect(result.current.queue.jobs[0].status).toBe('running'))
		await act(async () => { response.resolve({ segments }); await response.promise })
		await waitFor(() => expect(result.current.queue.jobs[0].status).toBe('done'))
		await waitFor(() => expect(mocks.write).toHaveBeenCalledWith(savedPath, expect.objectContaining({ segments })))
		expect(mocks.proofread).not.toHaveBeenCalled()
		expect(result.current.queue.jobs[0].readingDraft).toBeUndefined()
		expect(result.current.proofreading.showReading).toBeNull()
		expect(result.current.proofreading.errors).toEqual({})
	})

	it('automatically proofreads a recording transcribed after loading its empty saved project', async () => {
		const { result, response } = setupTranscription()
		await waitFor(() => expect(result.current.queue.jobs[0].status).toBe('running'))
		expect(result.current.queue.jobs[0].hydrated).toBe(true)
		expect(mocks.proofread).not.toHaveBeenCalled()
		await act(async () => { response.resolve({ segments }); await response.promise })
		await waitFor(() => expect(mocks.proofread).toHaveBeenCalledOnce())
		expect(result.current.queue.jobs[0]).toMatchObject({ status: 'done', hydrated: false, segments })
		await waitFor(() => expect(result.current.queue.jobs[0].readingDraft?.text).toBe('这段内容需要校对。'))
	})

	it.each(['cancelCurrent', 'cancelAll'] as const)('keeps the partial source saved without proofreading when %s resolves successfully', async (cancel) => {
		const { result, response, jobId } = setupTranscription()
		await waitFor(() => expect(mocks.invoke.mock.calls.some(([command]) => command === 'transcribe')).toBe(true))
		act(() => result.current.queue[cancel]())
		await act(async () => { response.resolve({ segments }); await response.promise })
		await waitFor(() => expect(result.current.queue.running).toBe(false))
		expect(result.current.queue.jobs[0]).toMatchObject({ status: 'cancelled', segments })
		expect(mocks.invoke).toHaveBeenCalledWith('cancel_local_transcription', { requestId: jobId })
		expect(mocks.proofread).not.toHaveBeenCalled()
		await waitFor(() => expect(mocks.write).toHaveBeenCalledWith(savedPath, expect.objectContaining({ segments })))
	})
})

describe('project name reconciliation', () => {
	it('keeps reconciling when the live title changes during a slow rename', async () => {
		let liveName = 'Second draft'
		const rename = vi.fn(async (_path: string, name: string) => {
			if (name === 'Second draft') liveName = 'Final title'
			return {
				path: `/projects/${name}/transcript.vibe.json`,
				mediaPath: `/projects/${name}/audio.wav`,
				name,
				createdAt: new Date(0),
			}
		})

		const result = await reconcileProjectName(
			'Original',
			{ recordPath: '/projects/Original/transcript.vibe.json', mediaPath: '/projects/Original/audio.wav' },
			() => liveName,
			rename,
		)

		expect(rename.mock.calls.map(([, name]) => name)).toEqual(['Second draft', 'Final title'])
		expect(result).toEqual({
			recordPath: '/projects/Final title/transcript.vibe.json',
			mediaPath: '/projects/Final title/audio.wav',
		})
	})
})
