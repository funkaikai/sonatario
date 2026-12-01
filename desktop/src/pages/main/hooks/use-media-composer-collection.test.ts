// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import type { MediaCollectionPage } from '~/lib/media-collection'
import type { Preference } from '~/providers/preference'
import type { TranscribeQueue } from './transcribe-queue-types'
import { useMediaComposer } from './use-media-composer'

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), invoke: vi.fn(), download: vi.fn(), cancel: vi.fn(), remove: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, Channel: class { onmessage = () => {} } }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => vi.fn()) }))
vi.mock('@tauri-apps/plugin-fs', () => ({ remove: mocks.remove }))
vi.mock('~/lib/model-lock', () => ({ lockModel: vi.fn(() => vi.fn()) }))
vi.mock('~/lib/transcription-harness', () => ({ runTranscriptionHarness: vi.fn(async () => ({ intent: 'transcribe' })) }))
vi.mock('~/lib/media-input', async (original) => ({ ...(await original<typeof import('~/lib/media-input')>()), resolveMediaInput: mocks.resolve }))
vi.mock('~/lib/media-download', () => ({ ensureMediaDownloader: vi.fn(async () => {}), downloadMedia: mocks.download, cancelMediaDownload: mocks.cancel }))

const url = 'https://space.bilibili.com/100/lists/200?type=season'
const video1 = 'https://www.bilibili.com/video/BV1111111111/'
const video2 = 'https://www.bilibili.com/video/BV2222222222/'
const page: MediaCollectionPage = {
	platform: 'bilibili', id: 'season:100:200', title: '人工智能公开课', url,
	entries: [{ url: video1, title: '第一课', index: 1, duration: 60 }, { url: video2, title: '第二课', index: 2 }], hasMore: false,
}
let preference: Preference
let queue: TranscribeQueue
function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => { resolve = done })
	return { promise, resolve }
}
beforeEach(() => {
	vi.clearAllMocks()
	preference = { modelPath: '/models/original', modelOptions: { lang: 'auto' }, ai: structuredClone(DEFAULT_AI) } as Preference
	queue = { enqueue: vi.fn() } as unknown as TranscribeQueue
	mocks.invoke.mockResolvedValue(structuredClone(page))
	mocks.resolve.mockImplementation(async (text: string) => (text.match(/https?:\/\/\S+/g) ?? []).map((url) => ({ url, platform: 'bilibili' })))
	mocks.download.mockImplementation(async (url: string) => ({ path: `/temp/${url.includes('BV111') ? 'first' : 'second'}.m4a`, title: url.includes('BV111') ? '第一课' : '第二课', sourceUrl: url }))
	mocks.cancel.mockResolvedValue(undefined)
	mocks.remove.mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('合集选择与逐条转录', () => {
	it('only reads the collection before selection, and enqueues chosen entries with original settings and membership', async () => {
		mocks.download.mockResolvedValueOnce({ path: '/temp/second.m4a', title: '通用下载标题', sourceUrl: video2 })
		const hook = renderHook(() => useMediaComposer(preference, queue))
		act(() => hook.result.current.setText(url))
		let task!: Promise<void>
		act(() => { task = hook.result.current.submit() })
		await waitFor(() => expect(hook.result.current.collectionPreview).not.toBeNull())
		expect(mocks.invoke).toHaveBeenCalledWith('resolve_media_collection', { url, requestId: expect.any(String), offset: 0 })
		expect(mocks.download).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
		preference = { ...preference, modelPath: '/models/changed' }
		hook.rerender()
		await act(async () => { hook.result.current.collectionPreview!.confirm([video2]); await task })
		expect(mocks.download).toHaveBeenCalledExactlyOnceWith(video2, expect.any(String))
		expect(queue.enqueue).toHaveBeenCalledWith([expect.objectContaining({ name: '第二课', collection: {
			platform: 'bilibili', id: 'season:100:200', title: page.title, url, index: 2,
		} })], expect.objectContaining({ modelPath: '/models/original' }))
		expect(hook.result.current.text).toBe('')
	})
	it('preserves the pasted collection when selection is cancelled', async () => {
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(url))
		let task!: Promise<void>
		act(() => { task = result.current.submit() })
		await waitFor(() => expect(result.current.collectionPreview).not.toBeNull())
		await act(async () => { result.current.collectionPreview!.cancel(); await task })
		expect(result.current.collectionPreview).toBeNull()
		expect(result.current.text).toBe(url)
		expect(result.current.items[0].stage).toBe('cancelled')
		expect(mocks.download).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
	})
	it('can preview without an STT model, while preventing any transcription submission', async () => {
		preference = { ...preference, modelPath: null }
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(url))
		let task!: Promise<void>
		act(() => { task = result.current.submit() })
		await waitFor(() => expect(result.current.collectionPreview?.canStart).toBe(false))
		act(() => result.current.collectionPreview!.confirm([video1]))
		expect(mocks.download).not.toHaveBeenCalled()
		await act(async () => { result.current.collectionPreview!.cancel(); await task })
		expect(queue.enqueue).not.toHaveBeenCalled()
	})
	it('submits the first video while the second downloads and never removes submitted audio on cancel', async () => {
		const second = deferred<{ path: string; title: string }>()
		mocks.download.mockImplementation(async (url: string) => url === video1 ? { path: '/temp/first.m4a', title: '第一课' } : second.promise)
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(url))
		let task!: Promise<void>
		act(() => { task = result.current.submit() })
		await waitFor(() => expect(result.current.collectionPreview).not.toBeNull())
		act(() => result.current.collectionPreview!.confirm([video1, video2]))
		await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(2))
		expect(queue.enqueue).toHaveBeenCalledOnce()
		act(() => result.current.cancel())
		await act(async () => { second.resolve({ path: '/temp/second.m4a', title: '第二课' }); await task })
		expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('/temp/second.m4a')
		expect(result.current.items.map((entry) => entry.stage)).toEqual(['ready', 'cancelled'])
	})
	it('does not steal task selection when later videos finish downloading', async () => {
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(url))
		let task!: Promise<void>
		act(() => { task = result.current.submit() })
		await waitFor(() => expect(result.current.collectionPreview).not.toBeNull())
		await act(async () => { result.current.collectionPreview!.confirm([video2, video1]); await task })
		expect(mocks.download.mock.calls.map(([url]) => url)).toEqual([video1, video2])
		expect(vi.mocked(queue.enqueue).mock.calls[1][2]).toBe(false)
	})
	it('loads another page without losing selection and cancels an in-flight native page request', async () => {
		mocks.invoke.mockResolvedValueOnce({ ...page, entries: [page.entries[0]], hasMore: true })
		const nextPage = deferred<MediaCollectionPage>()
		mocks.invoke.mockReturnValueOnce(nextPage.promise)
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(url))
		let task!: Promise<void>
		act(() => { task = result.current.submit() })
		await waitFor(() => expect(result.current.collectionPreview).not.toBeNull())
		let load!: Promise<void>
		act(() => { load = result.current.collectionPreview!.loadMore() })
		expect(mocks.invoke.mock.calls[1][1].offset).toBe(50)
		act(() => result.current.cancel())
		await act(async () => { nextPage.resolve({ ...page, entries: [page.entries[1]] }); await Promise.all([load, task]) })
		expect(mocks.cancel).toHaveBeenCalledWith(mocks.invoke.mock.calls[1][1].requestId)
		expect(result.current.collectionPreview).toBeNull()
		expect(mocks.download).not.toHaveBeenCalled()
	})
})
