// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import { DEFAULT_CLOUD_CONFIGS, type CloudProgress, type CloudSettingsView, type CloudTranscribeOptions } from '~/lib/cloud-asr'
import type { Segment, Transcript } from '~/lib/transcript'
import type { TranscriptRecord } from '~/lib/transcripts-store'
import type { Preference } from '~/providers/preference'
import { useTranscribeQueue } from './use-transcribe-queue'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(), emit: vi.fn(), preference: vi.fn(), notify: vi.fn(),
	listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))
vi.mock('@tauri-apps/api/core', async (original) => ({ ...await original<typeof import('@tauri-apps/api/core')>(), invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ emit: mocks.emit, listen: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
	mocks.listeners.set(name, handler)
	return Promise.resolve(() => { if (mocks.listeners.get(name) === handler) mocks.listeners.delete(name) })
}) }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: { queue: 'queue' }, startKeepAwake: vi.fn(), stopKeepAwake: vi.fn() }))
vi.mock('~/lib/model-lock', () => ({ lockModel: vi.fn(() => vi.fn()) }))
vi.mock('~/lib/notify', () => ({ notify: mocks.notify }))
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

function preference(overrides: Partial<Preference> = {}): Preference {
	return {
		transcriptionService: 'aliyun', cloudConcurrency: 3, modelPath: '/models/qwen',
		modelMetadata: { capabilities: { engine: 'qwen3-asr', text_prompts: true } },
		modelOptions: { lang: 'zh', verbose: false, sampling_strategy: 'greedy' }, noGpu: true,
		autoExport: { enabled: false }, saveTranscripts: false, ai: DEFAULT_AI,
		...overrides,
	} as Preference
}

function settings(): CloudSettingsView {
	return {
		providers: Object.values(DEFAULT_CLOUD_CONFIGS).map((config) => ({ config: { ...config }, hasCredentials: true })),
		storage: { config: null, hasCredentials: false, hasSecurityToken: false },
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.listeners.clear()
	mocks.preference.mockReturnValue(preference())
	mocks.notify.mockResolvedValue(undefined)
	mocks.emit.mockResolvedValue(undefined)
})
afterEach(cleanup)

function setup(options: { cloudSettings?: () => Promise<CloudSettingsView> } = {}) {
	const responses = new Map<string, ReturnType<typeof deferred<Transcript>>>()
	const response = (path: string) => {
		let task = responses.get(path)
		if (!task) { task = deferred<Transcript>(); responses.set(path, task) }
		return task
	}
	mocks.invoke.mockImplementation((command: string, args?: { options?: { path: string } }) => {
		if (command === 'cloud_asr_settings') return options.cloudSettings?.() ?? Promise.resolve(settings())
		if (command === 'cloud_asr_transcribe' || command === 'transcribe') return response(args!.options!.path).promise
		return Promise.resolve(undefined)
	})
	const hook = renderHook(() => useTranscribeQueue())
	const enqueue = (name: string, snapshot?: Preference) => {
		act(() => hook.result.current.enqueue([{ path: `/${name}.wav`, name }], snapshot))
		return hook.result.current.jobs.find((job) => job.path === `/${name}.wav`)!.id
	}
	const complete = async (name: string, text = name) => {
		const task = response(`/${name}.wav`)
		await act(async () => { task.resolve({ segments: [{ start: 0, stop: 100, text }] }); await task.promise })
	}
	const fail = async (name: string, error: { code: string; message: string }) => {
		const task = response(`/${name}.wav`)
		await act(async () => { task.reject(error); await task.promise.catch(() => undefined) })
	}
	return { ...hook, enqueue, complete, fail }
}

function cloudRequests() {
	return mocks.invoke.mock.calls.filter(([command]) => command === 'cloud_asr_transcribe')
		.map(([, args]) => (args as { options: CloudTranscribeOptions }).options)
}
function localRequests() {
	return mocks.invoke.mock.calls.filter(([command]) => command === 'transcribe')
		.map(([, args]) => (args as { options: { path: string; lang: string; init_prompt?: string } }).options)
}
function cloudRequest(name: string) {
	return cloudRequests().find((request) => request.path === `/${name}.wav`)!
}
function progress(name: string, stage: string, value: number | null = null) {
	const request = cloudRequest(name)
	const payload: CloudProgress = { requestId: request.requestId, provider: request.config.provider, stage, progress: value }
	act(() => mocks.listeners.get('cloud_asr_progress')?.({ payload }))
}
function localSegment(requestId: string, segment: Segment) {
	act(() => mocks.listeners.get('local_transcribe_segment')?.({ payload: { requestId, segment } }))
}
function localProgress(requestId: string, progress: number) {
	act(() => mocks.listeners.get('local_transcribe_progress')?.({ payload: { requestId, progress } }))
}

describe('bounded concurrent transcription jobs', () => {
	it('snapshots membership and lets background collection imports retain the selected project', async () => {
		const { result, enqueue, complete } = setup()
		const first = enqueue('first')
		const collection = { platform: 'bilibili' as const, id: 'season:123:456', title: '合集标题', url: 'https://space.bilibili.com/123/lists/456?type=season', index: 2 }
		act(() => result.current.enqueue([{ path: '/member.wav', name: '第二集', collection }], undefined, false))
		collection.title = '输入对象稍后变化'
		expect(result.current.selectedId).toBe(first)
		expect(result.current.jobs.find((job) => job.path === '/member.wav')?.collection).toMatchObject({ title: '合集标题', index: 2 })
		await waitFor(() => expect(cloudRequests()).toHaveLength(2))
		await complete('first')
		await complete('member')
	})

	it('cancels only a confirmed snapshot atomically, leaving later tasks and selection intact', async () => {
		mocks.preference.mockReturnValue(preference({ cloudConcurrency: 1 }))
		const { result, enqueue, complete } = setup()
		const first = enqueue('first')
		const waiting = enqueue('waiting')
		const confirmedIds = [first, waiting, waiting]
		const later = enqueue('later')
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		act(() => result.current.selectJob(later))
		act(() => result.current.cancelJobs(confirmedIds))
		expect(result.current.jobs.find((job) => job.id === waiting)?.status).toBe('cancelled')
		expect(result.current.selectedId).toBe(later)
		await complete('first')
		await waitFor(() => expect(cloudRequests()).toHaveLength(2))
		expect(cloudRequests().map((request) => request.path)).toEqual(['/first.wav', '/later.wav'])
		await complete('later')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.selectedJob).toMatchObject({ id: later, status: 'done' })
	})

	it('runs three files on the same cloud model and admits a waiting file as soon as one slot frees', async () => {
		const { result, enqueue, complete } = setup()
		for (const name of ['a', 'b', 'c', 'd']) enqueue(name)
		await waitFor(() => expect(cloudRequests()).toHaveLength(3))
		expect(new Set(cloudRequests().map((request) => request.config.model))).toEqual(new Set(['paraformer-v2']))
		expect(result.current.jobs.filter((job) => job.status === 'queued').map((job) => job.path)).toEqual(['/d.wav'])
		await complete('b')
		await waitFor(() => expect(cloudRequests()).toHaveLength(4))
		expect(result.current.jobs.find((job) => job.path === '/a.wav')?.status).toBe('running')
		expect(result.current.jobs.find((job) => job.path === '/d.wav')?.status).toBe('running')
		for (const name of ['a', 'c', 'd']) await complete(name)
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.jobs.every((job) => job.status === 'done')).toBe(true)
	})

	it('serializes local files while keeping each submission’s model and recognition options', async () => {
		const { result, enqueue, complete } = setup()
		const first = preference({ transcriptionService: 'local', modelPath: '/models/first', modelOptions: { lang: 'zh', verbose: false, sampling_strategy: 'greedy', init_prompt: 'first terms' } })
		const second = preference({ transcriptionService: 'local', modelPath: '/models/second', modelOptions: { lang: 'auto', verbose: false, sampling_strategy: 'greedy', init_prompt: 'second terms' } })
		enqueue('local-a', first)
		await waitFor(() => expect(localRequests()).toHaveLength(1))
		enqueue('local-b', second)
		second.modelOptions.lang = 'en'
		second.modelPath = '/models/changed-later'
		expect(localRequests()).toHaveLength(1)
		await complete('local-a')
		await waitFor(() => expect(localRequests()).toHaveLength(2))
		expect(mocks.invoke).toHaveBeenCalledWith('load_model', expect.objectContaining({ modelPath: '/models/second' }))
		expect(localRequests()[1]).toMatchObject({ path: '/local-b.wav', lang: 'auto', init_prompt: 'second terms' })
		expect(result.current.jobs.find((job) => job.path === '/local-b.wav')?.modelPath).toBe('/models/second')
		await complete('local-b')
		await waitFor(() => expect(result.current.running).toBe(false))
	})

	it('starts cloud work past a waiting local file and routes local and cloud events independently of selection', async () => {
		const { result, enqueue, complete } = setup()
		const local = preference({ transcriptionService: 'local' })
		const localA = enqueue('local-a', local)
		const localB = enqueue('local-b', local)
		await waitFor(() => expect(localRequests()).toHaveLength(1))
		const cloudA = enqueue('cloud-a', preference())
		const cloudB = enqueue('cloud-b', preference({ transcriptionService: 'tencent' }))
		await waitFor(() => expect(cloudRequests()).toHaveLength(2))
		expect(result.current.jobs.find((job) => job.id === localB)?.status).toBe('queued')
		act(() => result.current.selectJob(cloudA))
		localSegment(localA, { start: 0, stop: 50, text: 'local partial' })
		localProgress(localA, 35)
		progress('cloud-b', 'uploading', 70)
		expect(result.current.jobs.find((job) => job.id === localA)).toMatchObject({ progress: 35, segments: [{ text: 'local partial', start: 0, stop: 50 }] })
		expect(result.current.jobs.find((job) => job.id === cloudA)).toMatchObject({ progress: 0, segments: [] })
		expect(result.current.jobs.find((job) => job.id === cloudB)).toMatchObject({ cloudStage: 'uploading', cloudProgress: 70, segments: [] })
		await complete('local-a')
		await waitFor(() => expect(localRequests()).toHaveLength(2))
		localSegment(localA, { start: 50, stop: 100, text: 'late local segment' })
		localProgress(localA, 99)
		expect(result.current.jobs.find((job) => job.id === localB)).toMatchObject({ progress: 0, segments: [] })
		for (const name of ['local-b', 'cloud-a', 'cloud-b']) await complete(name)
		await waitFor(() => expect(result.current.running).toBe(false))
	})

	it('reserves a cloud slot during configuration preparation instead of admitting excess jobs', async () => {
		const preparing = deferred<CloudSettingsView>()
		const readSettings = vi.fn().mockImplementationOnce(() => preparing.promise).mockImplementation(async () => settings())
		mocks.preference.mockReturnValue(preference({ cloudConcurrency: 2 }))
		const { result, enqueue, complete } = setup({ cloudSettings: readSettings })
		enqueue('preparing')
		enqueue('running')
		enqueue('waiting')
		await waitFor(() => expect(cloudRequests().map((request) => request.path)).toEqual(['/running.wav']))
		await act(async () => { preparing.resolve(settings()); await preparing.promise })
		await waitFor(() => expect(cloudRequests()).toHaveLength(2))
		expect(cloudRequests().map((request) => request.path)).not.toContain('/waiting.wav')
		await complete('running')
		await waitFor(() => expect(cloudRequests()).toHaveLength(3))
		await complete('preparing')
		await complete('waiting')
		await waitFor(() => expect(result.current.running).toBe(false))
	})

	it('uses enqueue-time provider configuration for waiting jobs after settings and defaults change', async () => {
		const originalSettings = settings()
		const readSettings = vi.fn(async () => originalSettings)
		mocks.preference.mockReturnValue(preference({ cloudConcurrency: 1 }))
		const { result, rerender, enqueue, complete } = setup({ cloudSettings: readSettings })
		enqueue('first')
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		enqueue('waiting')
		await waitFor(() => expect(readSettings.mock.calls.length).toBeGreaterThanOrEqual(2))
		await act(async () => { await Promise.resolve() })
		originalSettings.providers.find((entry) => entry.config.provider === 'aliyun')!.config.model = 'qwen-audio-3.1-asr-flash-filetrans'
		mocks.preference.mockReturnValue(preference({ cloudConcurrency: 1, transcriptionService: 'tencent' }))
		rerender()
		enqueue('new-provider')
		await complete('first')
		await waitFor(() => expect(cloudRequests()).toHaveLength(2))
		expect(cloudRequest('waiting').config).toMatchObject({ provider: 'aliyun', model: 'paraformer-v2' })
		await complete('waiting')
		await waitFor(() => expect(cloudRequests()).toHaveLength(3))
		expect(cloudRequest('new-provider').config.provider).toBe('tencent')
		await complete('new-provider')
		await waitFor(() => expect(result.current.running).toBe(false))
	})

	it('cancels only the requested cloud job and ignores its late progress without changing the selected job', async () => {
		const { result, enqueue, complete } = setup()
		const a = enqueue('a')
		const b = enqueue('b')
		await waitFor(() => expect(cloudRequests()).toHaveLength(2))
		act(() => result.current.selectJob(b))
		progress('a', 'recognizing')
		act(() => result.current.cancelJob(a))
		expect(mocks.invoke).toHaveBeenCalledWith('cloud_asr_cancel', { requestId: cloudRequest('a').requestId })
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'cloud_asr_cancel')).toHaveLength(1)
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'cancel_local_transcription')).toEqual([])
		expect(mocks.emit).not.toHaveBeenCalled()
		progress('a', 'completed', 100)
		progress('b', 'uploading', 60)
		expect(result.current.jobs.find((job) => job.id === a)?.cloudStage).toBe('recognizing')
		expect(result.current.selectedJob).toMatchObject({ id: b, cloudStage: 'uploading', cloudProgress: 60, segments: [] })
		await complete('a', 'late cancelled result')
		expect(result.current.jobs.find((job) => job.id === a)?.status).toBe('cancelled')
		expect(result.current.jobs.find((job) => job.id === b)).toMatchObject({ status: 'running', segments: [] })
		await complete('b', 'only b')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.selectedJob).toMatchObject({ id: b, status: 'done', segments: [{ start: 0, stop: 100, text: 'only b' }] })
	})

	it('cancels the selected local task without cancelling cloud work or accepting local events after cancellation', async () => {
		const { result, enqueue, complete } = setup()
		const local = enqueue('local', preference({ transcriptionService: 'local' }))
		const cloud = enqueue('cloud')
		await waitFor(() => { expect(localRequests()).toHaveLength(1); expect(cloudRequests()).toHaveLength(1) })
		act(() => result.current.selectJob(local))
		localProgress(local, 15)
		act(() => result.current.cancelCurrent())
		expect(mocks.invoke).toHaveBeenCalledWith('cancel_local_transcription', { requestId: local })
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'cloud_asr_cancel')).toEqual([])
		const cancelledProgress = result.current.jobs.find((job) => job.id === local)?.progress
		localProgress(local, 85)
		localSegment(local, { start: 0, stop: 100, text: 'late partial' })
		expect(result.current.jobs.find((job) => job.id === local)).toMatchObject({ progress: cancelledProgress, segments: [] })
		progress('cloud', 'recognizing')
		expect(result.current.jobs.find((job) => job.id === cloud)).toMatchObject({ status: 'running', cloudStage: 'recognizing' })
		await complete('local')
		expect(result.current.jobs.find((job) => job.id === local)?.status).toBe('cancelled')
		await complete('cloud')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.jobs.find((job) => job.id === cloud)?.status).toBe('done')
	})

	it('cancels a waiting job without cancelling another task or sending it to the provider', async () => {
		mocks.preference.mockReturnValue(preference({ cloudConcurrency: 1 }))
		const { result, enqueue, complete } = setup()
		enqueue('a')
		const waiting = enqueue('waiting')
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		act(() => result.current.cancelJob(waiting))
		expect(result.current.jobs.find((job) => job.id === waiting)?.status).toBe('cancelled')
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'cloud_asr_cancel')).toEqual([])
		await complete('a')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(cloudRequests()).toHaveLength(1)
	})

	it('cancels all active resources and waiting jobs without starting the waiting work afterwards', async () => {
		mocks.preference.mockReturnValue(preference({ cloudConcurrency: 1 }))
		const { result, enqueue, complete } = setup()
		const local = preference({ transcriptionService: 'local' })
		const localA = enqueue('local-a', local)
		enqueue('local-b', local)
		enqueue('cloud-a')
		enqueue('cloud-b')
		await waitFor(() => { expect(localRequests()).toHaveLength(1); expect(cloudRequests()).toHaveLength(1) })
		act(() => result.current.cancelAll())
		expect(mocks.invoke).toHaveBeenCalledWith('cancel_local_transcription', { requestId: localA })
		expect(mocks.invoke).toHaveBeenCalledWith('cloud_asr_cancel', { requestId: cloudRequest('cloud-a').requestId })
		await complete('local-a')
		await complete('cloud-a')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.jobs.every((job) => job.status === 'cancelled')).toBe(true)
		expect(localRequests()).toHaveLength(1)
		expect(cloudRequests()).toHaveLength(1)
	})

	it('cancels all during local model and cloud configuration preparation without admitting waiting jobs', async () => {
		const modelLoading = deferred<string>()
		const cloudPreparing = deferred<CloudSettingsView>()
		const readSettings = vi.fn().mockImplementationOnce(() => cloudPreparing.promise).mockImplementation(async () => settings())
		mocks.preference.mockReturnValue(preference({ cloudConcurrency: 2 }))
		const { result, enqueue, complete } = setup({ cloudSettings: readSettings })
		const invoke = mocks.invoke.getMockImplementation()!
		mocks.invoke.mockImplementation((command: string, args?: { options?: { path: string } }) => command === 'load_model' ? modelLoading.promise : invoke(command, args))
		const local = preference({ transcriptionService: 'local' })
		enqueue('local-preparing', local)
		enqueue('local-waiting', local)
		enqueue('cloud-preparing')
		enqueue('cloud-running')
		enqueue('cloud-waiting')
		await waitFor(() => {
			expect(mocks.invoke).toHaveBeenCalledWith('load_model', expect.anything())
			expect(cloudRequests().map((request) => request.path)).toEqual(['/cloud-running.wav'])
		})
		act(() => result.current.cancelAll())
		await act(async () => {
			modelLoading.resolve('loaded')
			cloudPreparing.resolve(settings())
			await Promise.all([modelLoading.promise, cloudPreparing.promise])
		})
		await complete('cloud-running')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.jobs.every((job) => job.status === 'cancelled')).toBe(true)
		expect(localRequests()).toEqual([])
		expect(cloudRequests()).toHaveLength(1)
	})

	it('opens fresh input without discarding or cancelling background jobs or stealing focus on completion', async () => {
		const { result, enqueue, complete } = setup()
		const a = enqueue('a')
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		act(() => result.current.openComposer())
		expect(result.current.selectedId).toBeNull()
		expect(result.current.selectedJob).toBeNull()
		expect(result.current.jobs).toHaveLength(1)
		expect(result.current.running).toBe(true)
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'cloud_asr_cancel')).toEqual([])
		await complete('a')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.selectedId).toBeNull()
		act(() => result.current.selectJob(a))
		expect(result.current.selectedJob?.status).toBe('done')
	})

	it('opens a saved transcript during execution while keeping background progress and results isolated', async () => {
		const { result, enqueue, complete } = setup()
		const a = enqueue('a')
		await waitFor(() => expect(cloudRequests()).toHaveLength(1))
		const record: TranscriptRecord = { version: 1, name: 'History', sourcePath: '/history.wav', createdAt: new Date(0).toISOString(), segments: [{ start: 0, stop: 200, text: 'saved history' }] }
		let historicId: string | null = null
		act(() => { historicId = result.current.hydrate(record, '/history/transcript.vibe.json', '/history.wav') })
		expect(historicId).not.toBeNull()
		expect(result.current.jobs).toHaveLength(2)
		expect(result.current.selectedId).toBe(historicId)
		progress('a', 'recognizing')
		expect(result.current.jobs.find((job) => job.id === a)?.cloudStage).toBe('recognizing')
		await complete('a')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.selectedJob).toMatchObject({ id: historicId, segments: record.segments, hydrated: true })
		expect(cloudRequests()).toHaveLength(1)
	})

	it('replaces a saved empty cloud project’s model attribution when it is transcribed locally', async () => {
		mocks.preference.mockReturnValue(preference({ transcriptionService: 'local' }))
		const { result, complete } = setup()
		const record: TranscriptRecord = {
			version: 1, name: 'Retry locally', sourcePath: '/retry.wav', createdAt: new Date(0).toISOString(), segments: [],
			modelPath: null, transcriptionSource: { provider: 'aliyun', model: 'paraformer-v2', region: 'cn-beijing' },
		}
		let id: string | null = null
		act(() => { id = result.current.hydrate(record, '/retry/transcript.vibe.json', '/retry.wav') })
		act(() => result.current.transcribeJob(id!))
		await waitFor(() => expect(localRequests()).toHaveLength(1))
		const runningSource = result.current.selectedJob?.transcriptionSource
		await complete('retry')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(runningSource).toBeUndefined()
		expect(result.current.selectedJob).toMatchObject({ status: 'done', modelPath: '/models/qwen' })
		expect(result.current.selectedJob?.transcriptionSource).toBeUndefined()
	})

	it('keeps other cloud tasks running after one fails and fills the released slot', async () => {
		mocks.preference.mockReturnValue(preference({ cloudConcurrency: 2 }))
		const { result, enqueue, complete, fail } = setup()
		const a = enqueue('a')
		const b = enqueue('b')
		enqueue('waiting')
		await waitFor(() => expect(cloudRequests()).toHaveLength(2))
		await fail('a', { code: 'cloud_auth', message: 'This task cannot access the cloud service' })
		await waitFor(() => expect(cloudRequests()).toHaveLength(3))
		expect(result.current.jobs.find((job) => job.id === a)?.status).toBe('error')
		expect(result.current.jobs.find((job) => job.id === b)?.status).toBe('running')
		await complete('waiting')
		await complete('b')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(result.current.jobs.filter((job) => job.status === 'done')).toHaveLength(2)
	})

	it('contains a dead local engine to its matching local queue while cloud work continues', async () => {
		const { result, enqueue, complete, fail } = setup()
		const local = preference({ transcriptionService: 'local' })
		const a = enqueue('local-a', local)
		const b = enqueue('local-b', local)
		const cloud = enqueue('cloud')
		await waitFor(() => { expect(localRequests()).toHaveLength(1); expect(cloudRequests()).toHaveLength(1) })
		await fail('local-a', { code: 'internal_error', message: 'vibe-server process died with exit code 1' })
		await waitFor(() => expect(result.current.jobs.find((job) => job.id === b)?.status).toBe('error'))
		expect(result.current.jobs.find((job) => job.id === a)?.status).toBe('error')
		expect(result.current.jobs.find((job) => job.id === cloud)?.status).toBe('running')
		await complete('cloud')
		await waitFor(() => expect(result.current.running).toBe(false))
		expect(localRequests()).toHaveLength(1)
		expect(result.current.jobs.find((job) => job.id === cloud)?.status).toBe('done')
	})
})
