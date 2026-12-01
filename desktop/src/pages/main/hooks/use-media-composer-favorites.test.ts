// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import type { Preference } from '~/providers/preference'
import type { TranscribeQueue } from './transcribe-queue-types'
import { useMediaComposer } from './use-media-composer'

const mocks = vi.hoisted(() => ({
	resolve: vi.fn(),
	download: vi.fn(),
	ensure: vi.fn(),
	cancel: vi.fn(),
	remove: vi.fn(),
	listen: vi.fn(),
	lock: vi.fn(),
	harness: vi.fn(),
	invoke: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, Channel: class { onmessage = () => {} } }))
vi.mock('~/lib/media-input', async (original) => ({ ...(await original<typeof import('~/lib/media-input')>()), resolveMediaInput: mocks.resolve }))
vi.mock('~/lib/transcription-harness', () => ({ runTranscriptionHarness: mocks.harness }))
vi.mock('~/lib/media-download', () => ({ downloadMedia: mocks.download, ensureMediaDownloader: mocks.ensure, cancelMediaDownload: mocks.cancel }))
vi.mock('~/lib/media-subtitles', () => ({ readMediaSubtitles: async () => ({ state: 'fallback', reason: '无人工字幕，改用语音识别。' }) }))
vi.mock('@tauri-apps/plugin-fs', () => ({ remove: mocks.remove }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))
vi.mock('~/lib/model-lock', () => ({ lockModel: mocks.lock }))

const first = 'https://www.youtube.com/watch?v=first'
const second = 'https://www.bilibili.com/video/BVsecond'
const share = `两个分享链接 ${first} ${second}`
let preference: Preference
let queue: TranscribeQueue
let progress: ((event: { payload: { requestId: string; stage: string; progress: number | null } }) => void) | undefined

beforeEach(() => {
	vi.clearAllMocks()
	const ai = structuredClone(DEFAULT_AI)
	ai.connection.agent = 'claude'
	ai.connection.agents.claude.executable = '/configured/claude'
	preference = {
		modelPath: '/models/Qwen3-ASR-1.7B',
		modelOptions: { lang: 'auto', init_prompt: '项目术语' },
		ai,
	} as unknown as Preference
	queue = { running: false, enqueue: vi.fn() } as unknown as TranscribeQueue
	mocks.lock.mockReturnValue(vi.fn())
	mocks.harness.mockResolvedValue({ intent: 'transcribe' })
	mocks.ensure.mockResolvedValue(undefined)
	mocks.remove.mockResolvedValue(undefined)
	mocks.cancel.mockResolvedValue(undefined)
	mocks.listen.mockImplementation(async (_name: string, callback: typeof progress) => {
		progress = callback
		return vi.fn()
	})
	mocks.resolve.mockImplementation(async (text: string) =>
		text === share
			? [
					{ url: first, platform: 'youtube' },
					{ url: second, platform: 'bilibili' },
				]
			: [{ url: text, platform: 'youtube' }],
	)
	mocks.download.mockImplementation(async (url: string) => ({
		path: `/trusted-temp/${url === first ? 'first' : 'second'}.m4a`,
		title: url === first ? '视频一' : '视频二',
	}))
})
afterEach(cleanup)

function setup() {
	return renderHook(() => useMediaComposer(preference, queue))
}



describe('explicit favorites submission', () => {
	const source = { id: 'fav-source', platform: 'bilibili' as const, accountKey: 'abc123def456abc123def456abc123deff', enabled: true,
		folder: { id: '456', title: '稍后转文字', url: 'https://space.bilibili.com/123/favlist?fid=456' }, items: [] }
	const item = { id: 'BV1bRnb6DEfQ', title: '收藏视频', url: 'https://www.bilibili.com/video/BV1bRnb6DEfQ/', available: true, isNew: true, state: 'pending' as const }
	it('skips intent planning and retains source grouping and completion correlation', async () => {
		const { result } = setup()
		act(() => { expect(result.current.submitFavorites([{ source, item }, { source, item }])).toBe(true) })
		await waitFor(() => expect(queue.enqueue).toHaveBeenCalledTimes(1))
		expect(mocks.harness).not.toHaveBeenCalled()
		expect(mocks.resolve).not.toHaveBeenCalled()
		const enqueued = vi.mocked(queue.enqueue).mock.calls[0][0][0]
		expect(enqueued.collection).toMatchObject({ platform: 'bilibili', title: '稍后转文字' })
		expect(enqueued.sourceUrl).toBe(item.url)
		expect(enqueued.inputId).toBe(result.current.items[0].id)
		expect(result.current.items[0].favorite).toEqual({ sourceId: source.id, itemId: item.id })
	})
	it('does not enqueue a batch above the selection limit', () => {
		const { result } = setup()
		const entries = Array.from({ length: 21 }, (_, index) => ({ source, item: { ...item, id: String(index) } }))
		act(() => { expect(result.current.submitFavorites(entries)).toBe(false) })
		expect(queue.enqueue).not.toHaveBeenCalled()
	})
	it('leaves Douyin favorites out of transcription batches', async () => {
		const { result } = setup()
		const douyin = { source: { ...source, platform: 'douyin' as const }, item: { ...item, url: 'https://www.douyin.com/video/123' } }
		act(() => { expect(result.current.submitFavorites([douyin])).toBe(false) })
		expect(mocks.download).not.toHaveBeenCalled()
		act(() => { expect(result.current.submitFavorites([douyin, { source, item }])).toBe(true) })
		await waitFor(() => expect(queue.enqueue).toHaveBeenCalledTimes(1))
		expect(mocks.download).toHaveBeenCalledExactlyOnceWith(item.url, expect.any(String))
	})
})
