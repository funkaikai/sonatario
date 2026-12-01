// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import type { SubtitleReadResult } from '~/lib/media-subtitles'
import type { Preference } from '~/providers/preference'
import type { TranscribeQueue } from './transcribe-queue-types'
import { useMediaComposer } from './use-media-composer'

const mocks = vi.hoisted(() => ({ subtitle: vi.fn(), download: vi.fn(), cancel: vi.fn(), remove: vi.fn(), enqueue: vi.fn() }))
vi.mock('~/lib/media-subtitles', () => ({ readMediaSubtitles: mocks.subtitle }))
vi.mock('~/lib/media-download', () => ({ downloadMedia: mocks.download, ensureMediaDownloader: vi.fn(), cancelMediaDownload: mocks.cancel }))
vi.mock('~/lib/media-input', async (original) => ({ ...await original<typeof import('~/lib/media-input')>(), resolveMediaInput: async () => [{ url, platform: 'youtube' }] }))
vi.mock('~/lib/transcription-harness', () => ({ runTranscriptionHarness: async () => ({ intent: 'transcribe' }) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/plugin-fs', () => ({ remove: mocks.remove }))
vi.mock('~/lib/model-lock', () => ({ lockModel: () => () => {} }))

const url = 'https://www.youtube.com/watch?v=example'
const subtitle: SubtitleReadResult = { state: 'accepted', reason: '人工原语言字幕通过结构检查。',
	source: { provider: 'subtitle', model: 'platform-manual', platform: 'youtube', language: 'en', kind: 'manual', validation: 'structural-v1' },
	segments: [{ start: 0, stop: 1200, text: '原平台字幕文字。' }],
}
let preference: Preference
beforeEach(() => {
	vi.resetAllMocks()
	preference = { modelPath: '/model', modelOptions: { lang: 'zh' }, ai: structuredClone(DEFAULT_AI) } as unknown as Preference
	mocks.download.mockResolvedValue({ path: '/staging/download.m4a', title: '视频', sourceUrl: url })
	mocks.subtitle.mockResolvedValue(subtitle)
	mocks.cancel.mockResolvedValue(undefined)
})
afterEach(cleanup)
const setup = () => renderHook(() => useMediaComposer(preference, { enqueue: mocks.enqueue } as unknown as TranscribeQueue))
async function submit(hook: ReturnType<typeof setup>) {
	act(() => hook.result.current.setText(url))
	await act(() => hook.result.current.submit())
}

describe('subtitle-first link preparation', () => {
	it('retains audio, hands accepted text and provenance to the queue, and shows its reason', async () => {
		const hook = setup()
		await submit(hook)
		expect(mocks.download).toHaveBeenCalledOnce()
		expect(mocks.subtitle).toHaveBeenCalledWith(url, expect.any(String))
		expect(mocks.enqueue).toHaveBeenCalledWith([expect.objectContaining({
			path: '/staging/download.m4a', source: 'url', subtitle: { source: subtitle.source, segments: subtitle.segments },
		})], expect.anything())
		expect(hook.result.current.items[0]).toMatchObject({ stage: 'ready', subtitleReason: subtitle.reason })
		expect(mocks.remove).not.toHaveBeenCalled()
	})
	it.each(['asr', 'unexpected-policy'])('does not inspect subtitles for policy %s', async (policy) => {
		preference.subtitlePolicy = policy as Preference['subtitlePolicy']
		await submit(setup())
		expect(mocks.subtitle).not.toHaveBeenCalled()
		expect(mocks.enqueue.mock.calls[0][0][0]).not.toHaveProperty('subtitle')
	})
	it.each(['fallback', 'error'])('enqueues ordinary ASR with a visible reason after %s', async (result) => {
		if (result === 'fallback') mocks.subtitle.mockResolvedValue({ state: 'fallback', reason: '仅有平台自动字幕，已改用语音识别。' })
		else mocks.subtitle.mockRejectedValue(new Error('https://signed.example/?secret=hidden'))
		const hook = setup()
		await submit(hook)
		expect(mocks.enqueue.mock.calls[0][0][0]).not.toHaveProperty('subtitle')
		expect(hook.result.current.items[0].subtitleReason).toMatch(/改用语音识别/)
		expect(hook.result.current.items[0].subtitleReason).not.toMatch(/hidden|https:|secret/)
	})
	it('uses the policy frozen at submission while the download is pending', async () => {
		let done!: (value: unknown) => void
		mocks.download.mockReturnValue(new Promise((resolve) => { done = resolve }))
		const hook = setup()
		act(() => hook.result.current.setText(url))
		let running!: Promise<void>
		act(() => { running = hook.result.current.submit() })
		await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
		preference = { ...preference, subtitlePolicy: 'asr' }
		hook.rerender()
		await act(async () => { done({ path: '/staging/download.m4a', title: '视频' }); await running })
		expect(mocks.subtitle).toHaveBeenCalledOnce()
	})
	it('cancels the subtitle request and never enqueues a late accepted subtitle or ASR', async () => {
		let done!: (value: SubtitleReadResult) => void
		mocks.subtitle.mockReturnValue(new Promise((resolve) => { done = resolve }))
		const hook = setup()
		act(() => hook.result.current.setText(url))
		let running!: Promise<void>
		act(() => { running = hook.result.current.submit() })
		await waitFor(() => expect(mocks.subtitle).toHaveBeenCalledOnce())
		expect(hook.result.current.items[0].stage).toBe('subtitles')
		const request = mocks.subtitle.mock.calls[0][1]
		act(() => hook.result.current.cancel())
		expect(mocks.cancel).toHaveBeenCalledWith(request)
		await act(async () => { done(subtitle); await running })
		expect(mocks.enqueue).not.toHaveBeenCalled()
		expect(mocks.remove).toHaveBeenCalledWith('/staging/download.m4a')
		expect(hook.result.current.items[0].stage).toBe('cancelled')
	})
	it('does not interpret a native cancellation as a request to run ASR', async () => {
		mocks.subtitle.mockRejectedValue({ code: 'cancelled', message: '已取消字幕读取' })
		const hook = setup()
		await submit(hook)
		expect(mocks.enqueue).not.toHaveBeenCalled()
		expect(hook.result.current.items[0].stage).toBe('cancelled')
	})
	it('keeps local files on ASR without inspecting platform subtitles', async () => {
		const hook = setup()
		act(() => hook.result.current.addFiles([{ path: '/local/audio.wav', name: '会议' }]))
		await act(() => hook.result.current.submit())
		expect(mocks.subtitle).not.toHaveBeenCalled()
		expect(mocks.download).not.toHaveBeenCalled()
		expect(mocks.enqueue.mock.calls[0][0][0]).not.toHaveProperty('subtitle')
	})
})
