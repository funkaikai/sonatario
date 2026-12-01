// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emitMockEvent } from '../event-bus'
import { APP_LOCAL_DATA, DOCUMENTS_FOLDER, virtualFs } from '../state'
import { mediaMiscHandlers } from './media-misc'

vi.mock('../event-bus', () => ({ emitMockEvent: vi.fn(), onMockEvent: vi.fn(() => vi.fn()) }))

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); localStorage.clear() })
afterEach(() => {
	vi.useRealTimers()
	for (const path of virtualFs.keys()) if (path.startsWith(`${APP_LOCAL_DATA}/mock-media-`)) virtualFs.delete(path)
})

describe('browser media download simulation', () => {
	it('returns virtual media and reports download and preparation with the matching request id', async () => {
		const url = 'https://www.bilibili.com/video/BV16Mtt6UE1K/'
		const result = mediaMiscHandlers.download_media({ url, requestId: 'media-success' })
		await vi.runAllTimersAsync()
		const media = await result as { path: string; title: string; sourceUrl: string }
		expect(media.sourceUrl).toBe(url)
		expect(media.title).toContain('模拟')
		expect(virtualFs.has(media.path)).toBe(true)
		const events = vi.mocked(emitMockEvent).mock.calls.filter(([event]) => event === 'media-download-progress').map(([, payload]) => payload)
		expect(events[0]).toEqual({ requestId: 'media-success', stage: 'downloading', progress: 0 })
		expect(events).toContainEqual({ requestId: 'media-success', stage: 'downloading', progress: 100 })
		expect(events[events.length - 1]).toEqual({ requestId: 'media-success', stage: 'preparing', progress: 100 })
	})

	it('isolates cancellation to its request and creates no cancelled virtual file', async () => {
		const first = mediaMiscHandlers.download_media({ url: 'https://example.com/one.mp4', requestId: 'media-cancel' })
		const cancelled = expect(first).rejects.toThrow('已取消')
		const second = mediaMiscHandlers.download_media({ url: 'https://example.com/two.mp4', requestId: 'media-keep' })
		await mediaMiscHandlers.cancel_media_download({ requestId: 'media-cancel' })
		await vi.runAllTimersAsync()
		await cancelled
		expect(virtualFs.has((await second as { path: string }).path)).toBe(true)
		expect([...virtualFs.keys()].filter((path) => path.startsWith(`${APP_LOCAL_DATA}/mock-media-`))).toHaveLength(1)
		expect(vi.mocked(emitMockEvent).mock.calls.filter(([, payload]) => (payload as { requestId?: string })?.requestId === 'media-cancel')).toHaveLength(1)
	})

	it('simulates a failed source without producing a virtual download', async () => {
		await expect(mediaMiscHandlers.download_media({ url: 'https://example.com/fail.mp4', requestId: 'media-fail' })).rejects.toThrow('模拟媒体下载失败')
		expect([...virtualFs.keys()].filter((path) => path.startsWith(`${APP_LOCAL_DATA}/mock-media-`))).toHaveLength(0)
	})

	it('reuses the demo dialog selection and respects single-file mode and extensions', async () => {
		localStorage.setItem('mock-dialog-multi', 'off')
		expect(await mediaMiscHandlers.pick_media_paths({ extensions: ['mp3', 'mp4', 'wav'] })).toEqual([`${DOCUMENTS_FOLDER}/sample.mp3`])
		localStorage.removeItem('mock-dialog-multi')
		const paths = await mediaMiscHandlers.pick_media_paths({ extensions: ['wav'] }) as string[]
		expect(paths).toContain(`${DOCUMENTS_FOLDER}/meeting-notes.wav`)
		expect(paths.every((path) => path.endsWith('.wav'))).toBe(true)
	})
})
