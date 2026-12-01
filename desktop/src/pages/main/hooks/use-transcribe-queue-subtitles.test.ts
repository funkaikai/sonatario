// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import { DEFAULT_CLOUD_CONFIGS } from '~/lib/cloud-asr'
import type { SubtitlePayload } from '~/lib/media-subtitles'
import { parseTranscriptionSource } from '~/lib/transcription-source'
import type { Preference } from '~/providers/preference'
import { useTranscribeQueue } from './use-transcribe-queue'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(), preference: vi.fn(), save: vi.fn(), write: vi.fn(), exporting: vi.fn(), notify: vi.fn(),
	listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))
vi.mock('@tauri-apps/api/core', async (original) => ({ ...await original<typeof import('@tauri-apps/api/core')>(), invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: (name: string, handler: (event: { payload: unknown }) => void) => {
	mocks.listeners.set(name, handler)
	return Promise.resolve(() => { mocks.listeners.delete(name) })
} }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))
vi.mock('~/lib/transcripts-store', async (original) => ({
	...await original<typeof import('~/lib/transcripts-store')>(), saveTranscript: mocks.save, updateTranscriptContent: mocks.write,
}))
vi.mock('~/lib/auto-export', async (original) => ({ ...await original<typeof import('~/lib/auto-export')>(), exportTranscript: mocks.exporting }))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: { queue: 'queue' }, startKeepAwake: vi.fn(), stopKeepAwake: vi.fn() }))
vi.mock('~/lib/notify', () => ({ notify: mocks.notify }))
vi.mock('~/lib/analytics', () => ({
	trackGpuOutOfMemory: vi.fn(), trackTranscribeCancelled: vi.fn(), trackTranscribeFailed: vi.fn(),
	trackTranscribeStarted: vi.fn(), trackTranscribeSucceeded: vi.fn(),
}))

function payload(text = '平台原有人工字幕。'): SubtitlePayload {
	return { segments: [{ start: 0, stop: 2500, text }], source: { provider: 'subtitle', model: 'platform-manual',
		platform: 'youtube', language: 'zh-Hans', kind: 'manual', validation: 'structural-v1' } }
}
function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((finish) => { resolve = finish })
	return { promise, resolve }
}
beforeEach(() => {
	vi.resetAllMocks(); mocks.listeners.clear()
	mocks.preference.mockReturnValue({ transcriptionService: 'aliyun', modelPath: null, modelOptions: { lang: 'zh' },
		autoExport: { enabled: false }, exportOptions: {}, saveTranscripts: true, ai: DEFAULT_AI } as Preference)
	mocks.save.mockResolvedValue({ recordPath: '/projects/subtitle/transcript.vibe.json', mediaPath: '/projects/subtitle/audio.m4a' })
	mocks.write.mockResolvedValue(true)
	mocks.exporting.mockResolvedValue({ status: 'exported', names: [] })
	mocks.invoke.mockImplementation(async (command: string) => {
		if (command === 'cloud_asr_settings') throw new Error('Cloud credentials unavailable')
		return undefined
	})
})
afterEach(cleanup)
const commands = () => mocks.invoke.mock.calls.map(([command]) => command)

describe('validated subtitles through the normal queue', () => {
	it('finishes and durably saves without reading cloud configuration or calling either recognizer', async () => {
		const subtitle = payload()
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => result.current.enqueue([{ name: '字幕视频', path: '/staging/video.m4a', source: 'url',
			sourceUrl: 'https://www.youtube.com/watch?v=example', subtitle }]))
		// The caller can discard/mutate its data after handoff; the run uses an immutable copy.
		subtitle.segments[0].text = 'later mutation'
		await waitFor(() => expect(result.current.jobs[0].status).toBe('done'))
		await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
		expect(commands()).not.toContain('cloud_asr_settings')
		expect(commands()).not.toContain('cloud_asr_transcribe')
		expect(commands()).not.toContain('load_model')
		expect(commands()).not.toContain('transcribe')
		expect(mocks.save.mock.calls[0][0]).toMatchObject({
			segments: payload().segments, transcriptionSource: payload().source, modelPath: null,
			language: 'zh-Hans', moveSourceMedia: true,
		})
		await waitFor(() => expect(result.current.jobs[0].path).toBe('/projects/subtitle/audio.m4a'))
		expect(result.current.jobs[0].transcriptionSource).toEqual(payload().source)
	})
	it('runs auto-export and preserves source after saved-record reopening', async () => {
		mocks.preference.mockReturnValue({ ...mocks.preference(), autoExport: { enabled: true } })
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => result.current.enqueue([{ name: '字幕视频', path: '/video.m4a', subtitle: payload() }]))
		await waitFor(() => expect(mocks.exporting).toHaveBeenCalledOnce())
		expect(mocks.exporting.mock.calls[0][0].segments).toEqual(payload().segments)
		act(() => { result.current.hydrate({ version: 1, name: '已保存字幕', sourcePath: '/saved/audio.m4a',
			createdAt: new Date(0).toISOString(), segments: payload().segments,
			transcriptionSource: parseTranscriptionSource(JSON.parse(JSON.stringify(payload().source))),
		}, '/saved/transcript.vibe.json') })
		expect(result.current.selectedJob?.transcriptionSource).toEqual(payload().source)
		expect(commands()).not.toContain('cloud_asr_settings')
	})
	it('preserves independent subtitle jobs when the ASR lane is already occupied', async () => {
		const pending = deferred<{ segments: { start: number; stop: number; text: string }[] }>()
		mocks.invoke.mockImplementation((command: string) => command === 'cloud_asr_settings'
			? Promise.resolve({ providers: [{ config: DEFAULT_CLOUD_CONFIGS.aliyun, hasCredentials: true }] })
			: command === 'cloud_asr_transcribe' ? pending.promise : Promise.resolve(undefined))
		mocks.preference.mockReturnValue({ ...mocks.preference(), cloudConcurrency: 1, saveTranscripts: false })
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => result.current.enqueue([{ name: 'ASR', path: '/asr.wav' }]))
		await waitFor(() => expect(commands()).toContain('cloud_asr_transcribe'))
		act(() => result.current.enqueue([{ name: '字幕一', path: '/one.m4a', subtitle: payload('one') },
			{ name: '字幕二', path: '/two.m4a', subtitle: payload('two') }]))
		await waitFor(() => expect(result.current.jobs.map((job) => job.status)).toEqual(['running', 'done', 'done']))
		expect(commands().filter((command) => command === 'cloud_asr_settings')).toHaveLength(1)
		await act(async () => pending.resolve({ segments: payload().segments }))
	})
	it('can cancel a subtitle job before listeners are ready without starting ASR', async () => {
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => {
			result.current.enqueue([{ name: '字幕', path: '/video.m4a', subtitle: payload() }])
			result.current.cancelJob(result.current.jobs[0]?.id ?? '')
		})
		// Read the committed ID after render; no await has resolved execute yet.
		act(() => result.current.cancelJob(result.current.jobs[0].id))
		await waitFor(() => expect(result.current.jobs[0].status).toBe('cancelled'))
		expect(commands()).not.toContain('cloud_asr_settings')
		expect(mocks.save).not.toHaveBeenCalled()
	})
	it('re-transcribing the same retained audio uses ASR without reusing former subtitles', async () => {
		mocks.invoke.mockImplementation(async (command: string) => command === 'cloud_asr_settings'
			? { providers: [{ config: DEFAULT_CLOUD_CONFIGS.aliyun, hasCredentials: true }] }
			: command === 'cloud_asr_transcribe' ? { segments: [{ start: 0, stop: 100, text: '重新听音识别。' }] } : undefined)
		const { result } = renderHook(() => useTranscribeQueue())
		act(() => result.current.enqueue([{ name: '字幕', path: '/video.m4a', subtitle: payload() }]))
		await waitFor(() => expect(result.current.jobs[0].status).toBe('done'))
		act(() => result.current.enqueue([{ name: '字幕', path: '/video.m4a', projectName: result.current.jobs[0].name }]))
		await waitFor(() => expect(result.current.jobs[1].status).toBe('done'))
		expect(commands().filter((command) => command === 'cloud_asr_transcribe')).toHaveLength(1)
		expect(result.current.jobs[1].transcriptionSource).toMatchObject({ provider: 'aliyun' })
	})
})
