// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import { DEFAULT_CLOUD_CONFIGS, type CloudProgress, type CloudSettingsView, type CloudTranscribeOptions } from '~/lib/cloud-asr'
import type { Transcript } from '~/lib/transcript'
import type { TranscriptRecord } from '~/lib/transcripts-store'
import { useProofreading } from './use-proofreading'
import { useTranscribeQueue } from './use-transcribe-queue'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(), emit: vi.fn(), preference: vi.fn(), proofread: vi.fn(), write: vi.fn(), save: vi.fn(),
	listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))
vi.mock('@tauri-apps/api/core', async (original) => ({ ...await original<typeof import('@tauri-apps/api/core')>(), invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ emit: mocks.emit, listen: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
	mocks.listeners.set(name, handler)
	return Promise.resolve(() => { if (mocks.listeners.get(name) === handler) mocks.listeners.delete(name) })
}) }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))
vi.mock('~/lib/ai/reading-draft', async (original) => ({ ...await original<typeof import('~/lib/ai/reading-draft')>(), proofreadTranscript: mocks.proofread }))
vi.mock('~/lib/transcripts-store', async (original) => ({
	...await original<typeof import('~/lib/transcripts-store')>(), updateTranscriptContent: mocks.write, saveTranscript: mocks.save,
}))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: { queue: 'queue' }, startKeepAwake: vi.fn(), stopKeepAwake: vi.fn() }))
vi.mock('~/lib/analytics', () => ({
	trackGpuOutOfMemory: vi.fn(), trackTranscribeCancelled: vi.fn(), trackTranscribeFailed: vi.fn(),
	trackTranscribeStarted: vi.fn(), trackTranscribeSucceeded: vi.fn(),
}))

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason: unknown) => void
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
	return { promise, resolve, reject }
}
const segments = [{ start: 0, stop: 450, text: '云端返回的全部正文。' }]
const savedPath = '/projects/cloud/transcript.vibe.json'
const record: TranscriptRecord = {
	version: 1, name: 'Cloud recording', sourcePath: '/recording.wav', sourceUrl: 'https://www.youtube.com/watch?v=example',
	createdAt: new Date(0).toISOString(), segments: [],
}
const cloudConfig = { ...DEFAULT_CLOUD_CONFIGS.iflytek, appId: 'test-app' }
const settings: CloudSettingsView = {
	providers: [{ config: cloudConfig, hasCredentials: true }],
	storage: { config: null, hasCredentials: false, hasSecurityToken: false },
}

beforeEach(() => {
	vi.clearAllMocks(); mocks.listeners.clear()
	mocks.invoke.mockResolvedValue(undefined)
	mocks.write.mockResolvedValue(true); mocks.save.mockResolvedValue(null)
	const ai = structuredClone(DEFAULT_AI)
	ai.connection.agent = 'codex'
	ai.connection.agents.codex.executable = '/configured/codex'
	mocks.preference.mockReturnValue({
		transcriptionService: 'iflytek', modelPath: null, modelOptions: { lang: 'zh' }, modelMetadata: null,
		autoExport: { enabled: false }, saveTranscripts: true,
		ai,
	})
	mocks.proofread.mockImplementation(async (_connection, input) => ({
		text: '云端返回的全部正文。', source: readingSource(input), agent: 'codex', skillVersion: READING_SKILL_VERSION,
	}))
})
afterEach(() => { cleanup(); vi.useRealTimers() })

function setup(responses = [deferred<Transcript>()], existingProject = true) {
	let index = 0
	mocks.invoke.mockImplementation((command: string) => {
		if (command === 'cloud_asr_settings') return Promise.resolve(structuredClone(settings))
		if (command === 'cloud_asr_transcribe') return responses[index++].promise
		return Promise.resolve(undefined)
	})
	const hook = renderHook(() => {
		const queue = useTranscribeQueue()
		return { queue, proofreading: useProofreading(queue) }
	})
	let jobId!: string
	if (existingProject) {
		act(() => { jobId = hook.result.current.queue.hydrate(record, savedPath, '/recording.wav', 'file')! })
		act(() => hook.result.current.queue.transcribeJob(jobId))
	} else {
		act(() => hook.result.current.queue.enqueue([{ path: '/recording.wav', name: 'Cloud recording' }]))
		jobId = hook.result.current.queue.jobs[0].id
	}
	return { ...hook, responses, jobId }
}
function cloudRequests() {
	return mocks.invoke.mock.calls.filter(([command]) => command === 'cloud_asr_transcribe').map(([, args]) => (args as { options: CloudTranscribeOptions }).options)
}
function progress(requestId: string, stage: string, value: number | null = null) {
	const event: CloudProgress = { requestId, provider: 'iflytek', stage, progress: value }
	act(() => mocks.listeners.get('cloud_asr_progress')?.({ payload: event }))
}
function expectNoLocalTranscription() {
	expect(mocks.invoke.mock.calls.map(([command]) => command)).not.toContain('load_model')
	expect(mocks.invoke.mock.calls.map(([command]) => command)).not.toContain('transcribe')
	expect(mocks.invoke.mock.calls.map(([command]) => command)).not.toContain('get_models_folder')
}
function acknowledgements() {
	return mocks.invoke.mock.calls.filter(([command]) => command === 'cloud_asr_acknowledge')
}
function holdProofreading() {
	// Keep editorial writes separate from the original transcript's durability decision.
	mocks.proofread.mockImplementation(() => new Promise(() => {}))
}

describe('cloud file transcription through the real queue and proofreading hooks', () => {
	it.each([null, 'codex'] as const)('saves the complete cloud transcript without proofreading for an unconfigured %s CLI', async (agent) => {
		const preference = mocks.preference()
		const ai = structuredClone(DEFAULT_AI)
		ai.connection.agent = agent
		mocks.preference.mockReturnValue({ ...preference, ai })
		const { result, responses } = setup()
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(result.current.queue.jobs[0].status).toBe('done'))
		await waitFor(() => expect(mocks.write).toHaveBeenCalledWith(savedPath, expect.objectContaining({ segments })))
		expect(mocks.proofread).not.toHaveBeenCalled()
		expect(result.current.queue.jobs[0].readingDraft).toBeUndefined()
		expect(result.current.proofreading.showReading).toBeNull()
		expect(result.current.proofreading.errors).toEqual({})
		expectNoLocalTranscription()
	})

	it('submits and saves the selected Qwen Filetrans model before running CLI proofreading', async () => {
		const model = 'qwen-audio-3.1-asr-flash-filetrans'
		const qwenConfig = { ...DEFAULT_CLOUD_CONFIGS.aliyun, model }
		const response = deferred<Transcript>()
		mocks.preference.mockReturnValue({
			transcriptionService: 'aliyun', modelPath: null, modelOptions: { lang: 'zh' }, modelMetadata: null,
			saveTranscripts: true, autoExport: { enabled: false }, ai: mocks.preference().ai,
		})
		mocks.invoke.mockImplementation((command: string) => command === 'cloud_asr_settings'
			? Promise.resolve({ ...settings, providers: [{ config: qwenConfig, hasCredentials: true }] })
			: command === 'cloud_asr_transcribe' ? response.promise : Promise.resolve(undefined))
		const { result } = renderHook(() => {
			const queue = useTranscribeQueue()
			return { queue, proofreading: useProofreading(queue) }
		})
		act(() => result.current.queue.enqueue([{ path: '/recording.wav', name: 'Qwen recording' }]))
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		expect(cloudRequests()[0].config).toEqual(qwenConfig)
		expect(mocks.proofread).not.toHaveBeenCalled()
		await act(async () => { response.resolve({ segments }); await response.promise })
		await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
			transcriptionSource: { provider: 'aliyun', model, region: 'cn-beijing' }, modelPath: null, segments,
		})))
		await waitFor(() => expect(mocks.proofread).toHaveBeenCalledOnce())
		expect(result.current.queue.jobs[0].transcriptionSource?.model).toBe(model)
		expectNoLocalTranscription()
	})
	it('runs without a local model, saves cloud provenance and starts the existing bundled proofreading only after full completion', async () => {
		const { result, responses } = setup()
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		expectNoLocalTranscription()
		expect(cloudRequests()[0]).toMatchObject({ path: '/recording.wav', config: cloudConfig })
		expect(result.current.queue.jobs[0]).toMatchObject({ status: 'running', segments: [], modelPath: null, language: 'auto', createdAt: record.createdAt, transcriptionSource: { provider: 'iflytek', model: 'autodialect' } })
		expect(mocks.proofread).not.toHaveBeenCalled()
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(mocks.proofread).toHaveBeenCalledTimes(1))
		expect(result.current.queue.jobs[0]).toMatchObject({ status: 'done', hydrated: false, segments, sourceUrl: record.sourceUrl, language: 'auto', createdAt: record.createdAt })
		await waitFor(() => expect(mocks.write).toHaveBeenCalledWith(savedPath, expect.objectContaining({ segments, modelPath: null, language: 'auto', transcriptionSource: { provider: 'iflytek', model: 'autodialect' } })))
		await waitFor(() => expect(result.current.queue.jobs[0].readingDraft?.text).toBe('云端返回的全部正文。'))
		expectNoLocalTranscription()
	})

	it('keeps the enqueue time when the transcript is saved after transcription completes', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const createdAt = new Date('2026-11-07T08:00:00.000Z')
		vi.setSystemTime(createdAt)
		const { result, responses } = setup([deferred<Transcript>()], false)
		expect(result.current.queue.jobs[0].createdAt).toBe(createdAt.toISOString())
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		vi.setSystemTime(new Date('2026-11-07T08:05:00.000Z'))
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
		expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ createdAt }))
		expect(result.current.queue.jobs[0].createdAt).toBe(createdAt.toISOString())
	})
	it('accepts only current cloud progress and ignores local segments, local progress and late events from unrelated tasks', async () => {
		const { result, responses } = setup()
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		const id = cloudRequests()[0].requestId
		progress(id, 'uploading', 25)
		expect(result.current.queue.jobs[0]).toMatchObject({ cloudStage: 'uploading', cloudProgress: 25, progress: 0, segments: [] })
		progress('another-cloud-request', 'completed', 100)
		act(() => {
			mocks.listeners.get('transcribe_progress')?.({ payload: 99 })
			mocks.listeners.get('new_segment')?.({ payload: { start: 0, stop: 100, text: 'unrelated local segment' } })
		})
		expect(result.current.queue.jobs[0]).toMatchObject({ cloudStage: 'uploading', cloudProgress: 25, progress: 0, segments: [] })
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(result.current.queue.running).toBe(false))
		progress(id, 'uploading', 1)
		expect(result.current.queue.jobs[0]).toMatchObject({ status: 'done', cloudStage: 'uploading', cloudProgress: 25, progress: 100, segments })
	})

	it('retains the initial video until persistence completes and does not save the session-only illustration request', async () => {
		const response = deferred<Transcript>()
		const saving = deferred<{ recordPath: string; mediaPath: string } | null>()
		mocks.save.mockReturnValueOnce(saving.promise)
		mocks.invoke.mockImplementation((command: string) => command === 'cloud_asr_settings' ? Promise.resolve(structuredClone(settings)) : command === 'cloud_asr_transcribe' ? response.promise : Promise.resolve(undefined))
		const hook = renderHook(() => useTranscribeQueue())
		act(() => hook.result.current.enqueue([{ path: '/staging/video.mp4', name: 'Video', source: 'url', generateIllustrations: true }]))
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		expect(cloudRequests()[0].path).toBe('/staging/video.mp4')
		await act(async () => response.resolve({ segments }))
		await waitFor(() => expect(hook.result.current.jobs[0]).toMatchObject({ status: 'done', generateIllustrations: true, savingMedia: true }))
		expect(mocks.save.mock.calls[0][0]).toMatchObject({ sourcePath: '/staging/video.mp4', moveSourceMedia: true })
		expect(mocks.save.mock.calls[0][0]).not.toHaveProperty('generateIllustrations')
		await act(async () => saving.resolve({ recordPath: savedPath, mediaPath: '/projects/cloud/audio.mp4' }))
		await waitFor(() => expect(hook.result.current.jobs[0]).toMatchObject({ path: '/projects/cloud/audio.mp4', savingMedia: false, savedPath }))
	})

	it('keeps input lineage in memory while persisting provider and original source URL', async () => {
		const response = deferred<Transcript>()
		mocks.invoke.mockImplementation((command: string) => command === 'cloud_asr_settings' ? Promise.resolve(structuredClone(settings)) : command === 'cloud_asr_transcribe' ? response.promise : Promise.resolve(undefined))
		const hook = renderHook(() => {
			const queue = useTranscribeQueue()
			return { queue, proofreading: useProofreading(queue) }
		})
		act(() => hook.result.current.queue.enqueue([{ path: '/downloaded.m4a', name: 'Video', source: 'url', sourceUrl: record.sourceUrl, inputId: 'media-input' }]))
		expect(hook.result.current.queue.jobs[0].inputId).toBe('media-input')
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		await act(async () => { response.resolve({ segments }); await response.promise })
		await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1))
		expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
			sourcePath: '/downloaded.m4a', sourceUrl: record.sourceUrl, moveSourceMedia: true, modelPath: null, segments,
			transcriptionSource: { provider: 'iflytek', model: 'autodialect' },
		}))
		expect(mocks.save.mock.calls[0][0]).not.toHaveProperty('inputId')
		await waitFor(() => expect(mocks.proofread).toHaveBeenCalledTimes(1))
		expectNoLocalTranscription()
	})

	it('acknowledges an existing project only after the pending original transcript write resolves true', async () => {
		holdProofreading()
		const writing = deferred<boolean>()
		mocks.write.mockReturnValueOnce(writing.promise)
		const { result, responses } = setup()
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		const requestId = cloudRequests()[0].requestId
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1))
		expect(result.current.queue.jobs[0].status).toBe('done')
		expect(acknowledgements()).toEqual([])
		await act(async () => { writing.resolve(true); await writing.promise })
		await waitFor(() => expect(acknowledgements()).toEqual([['cloud_asr_acknowledge', { requestId }]]))
		await waitFor(() => expect(mocks.proofread).toHaveBeenCalledOnce())
		expect(mocks.write).toHaveBeenCalledOnce()
		expect(result.current.queue.jobs[0].articleId).toBe(mocks.write.mock.calls[0][1].articleId)
	})

	it('retains the recovery record during both initial project creation and the final transcript merge', async () => {
		holdProofreading()
		const saving = deferred<{ recordPath: string; mediaPath: string } | null>()
		const writing = deferred<boolean>()
		mocks.save.mockReturnValueOnce(saving.promise)
		mocks.write.mockReturnValueOnce(writing.promise)
		const { result, responses } = setup([deferred<Transcript>()], false)
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		const requestId = cloudRequests()[0].requestId
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1))
		expect(acknowledgements()).toEqual([])
		expect(mocks.write).not.toHaveBeenCalled()
		await act(async () => { saving.resolve({ recordPath: savedPath, mediaPath: '/projects/cloud/media.wav' }); await saving.promise })
		await waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1))
		expect(result.current.queue.jobs[0].savedPath).toBe(savedPath)
		expect(acknowledgements()).toEqual([])
		await act(async () => { writing.resolve(true); await writing.promise })
		await waitFor(() => expect(acknowledgements()).toEqual([['cloud_asr_acknowledge', { requestId }]]))
	})

	it.each(['false', 'throw'] as const)('does not acknowledge when an existing transcript write returns %s', async (failure) => {
		holdProofreading()
		if (failure === 'false') mocks.write.mockResolvedValueOnce(false)
		else mocks.write.mockRejectedValueOnce(new Error('disk write failed'))
		const { result, responses } = setup()
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(mocks.proofread).toHaveBeenCalledOnce())
		const transcriptWrites = mocks.write.mock.calls.filter(([, content]) => 'segments' in content)
		const identityWrites = mocks.write.mock.calls.filter(([, content]) => Object.keys(content).length === 1 && 'articleId' in content)
		expect(transcriptWrites).toHaveLength(1)
		expect(identityWrites).toHaveLength(1)
		// The independent identity write succeeds; it must never acknowledge the failed transcript save.
		expect(result.current.queue.jobs[0].articleId).toBe(identityWrites[0][1].articleId)
		expect(result.current.queue.jobs[0]).toMatchObject({ status: 'done', segments })
		expect(acknowledgements()).toEqual([])
	})

	it.each(['null', 'throw'] as const)('does not acknowledge when initial project creation returns %s', async (failure) => {
		holdProofreading()
		if (failure === 'null') mocks.save.mockResolvedValueOnce(null)
		else mocks.save.mockRejectedValueOnce(new Error('project creation failed'))
		const { responses } = setup([deferred<Transcript>()], false)
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1))
		expect(mocks.write).not.toHaveBeenCalled()
		expect(acknowledgements()).toEqual([])
	})

	it.each(['false', 'throw'] as const)('does not acknowledge when the final merge for a new project returns %s', async (failure) => {
		holdProofreading()
		mocks.save.mockResolvedValueOnce({ recordPath: savedPath, mediaPath: '/projects/cloud/media.wav' })
		if (failure === 'false') mocks.write.mockResolvedValueOnce(false)
		else mocks.write.mockRejectedValueOnce(new Error('final merge failed'))
		const { responses } = setup([deferred<Transcript>()], false)
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		await waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1))
		expect(acknowledgements()).toEqual([])
	})

	it.each([false, true])('does not acknowledge with automatic transcript saving disabled (existing project: %s)', async (existingProject) => {
		holdProofreading()
		mocks.preference.mockReturnValue({ ...mocks.preference(), saveTranscripts: false })
		const { responses } = setup([deferred<Transcript>()], existingProject)
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		await act(async () => { responses[0].resolve({ segments }); await responses[0].promise })
		expect(mocks.save).not.toHaveBeenCalled()
		expect(acknowledgements()).toEqual([])
	})

	it.each(['cancelCurrent', 'cancelAll'] as const)('cancels with %s using only the matching cloud command and rejects subsequent progress or proofreading', async (cancel) => {
		const { result, responses } = setup()
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		const id = cloudRequests()[0].requestId
		progress(id, 'recognizing')
		act(() => result.current.queue[cancel]())
		expect(mocks.invoke).toHaveBeenCalledWith('cloud_asr_cancel', { requestId: id })
		expect(mocks.emit).not.toHaveBeenCalledWith('abort_transcribe')
		progress(id, 'completed', 100)
		expect(result.current.queue.jobs[0]).toMatchObject({ cloudStage: 'recognizing', cloudProgress: null })
		await act(async () => { responses[0].reject({ code: 'cancelled', message: '已取消云转录。' }); await responses[0].promise.catch(() => {}) })
		await waitFor(() => expect(result.current.queue.running).toBe(false))
		expect(result.current.queue.jobs[0]).toMatchObject({ status: 'cancelled', segments: [] })
		expect(mocks.proofread).not.toHaveBeenCalled()
		expectNoLocalTranscription()
	})

	it('moves to the next queued file with a new id and does not apply the cancelled task’s late progress to it', async () => {
		mocks.preference.mockReturnValue({ ...mocks.preference(), cloudConcurrency: 1 })
		const responses = [deferred<Transcript>(), deferred<Transcript>()]
		const { result } = setup(responses)
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		const oldId = cloudRequests()[0].requestId
		const oldJobId = result.current.queue.jobs[0].id
		act(() => result.current.queue.enqueue([{ path: '/next.wav', name: 'Next file' }]))
		act(() => result.current.queue.cancelJob(oldJobId))
		await act(async () => { responses[0].reject({ code: 'cancelled', message: '取消' }); await responses[0].promise.catch(() => {}) })
		await waitFor(() => expect(cloudRequests()).toHaveLength(2))
		const newId = cloudRequests()[1].requestId
		expect(newId).not.toBe(oldId)
		progress(newId, 'queued')
		progress(oldId, 'completed', 100)
		expect(result.current.queue.jobs[0].status).toBe('cancelled')
		expect(result.current.queue.jobs[1]).toMatchObject({ status: 'running', cloudStage: 'queued', cloudProgress: null, segments: [] })
		await act(async () => { responses[1].resolve({ segments }); await responses[1].promise })
		await waitFor(() => expect(result.current.queue.running).toBe(false))
		expect(result.current.queue.jobs[1]).toMatchObject({ status: 'done', segments })
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'cloud_asr_cancel')).toEqual([['cloud_asr_cancel', { requestId: oldId }]])
		expectNoLocalTranscription()
	})
})
