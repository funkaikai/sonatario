// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import type { MediaCollectionPage } from '~/lib/media-collection'
import type { Preference } from '~/providers/preference'
import type { TranscribeQueue } from './transcribe-queue-types'
import { useMediaComposer } from './use-media-composer'

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), invoke: vi.fn(), download: vi.fn(), enqueue: vi.fn(),
	harness: vi.fn(), subtitle: vi.fn(), remove: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, Channel: class { onmessage = () => {} } }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/plugin-fs', () => ({ remove: mocks.remove }))
vi.mock('~/lib/model-lock', () => ({ lockModel: () => () => {} }))
vi.mock('~/lib/transcription-harness', () => ({ runTranscriptionHarness: mocks.harness }))
vi.mock('~/lib/media-input', async (original) => ({ ...await original<typeof import('~/lib/media-input')>(), resolveMediaInput: mocks.resolve }))
vi.mock('~/lib/media-download', () => ({ downloadMedia: mocks.download, ensureMediaDownloader: async () => {}, cancelMediaDownload: async () => {} }))
vi.mock('~/lib/media-subtitles', () => ({ readMediaSubtitles: mocks.subtitle }))

const first = 'https://www.bilibili.com/video/BV1111111111/'
const second = 'https://www.bilibili.com/video/BV2222222222/'
const collectionUrl = 'https://space.bilibili.com/100/lists/200?type=season'
let preference: Preference
const setup = () => renderHook(() => useMediaComposer(preference, { enqueue: mocks.enqueue } as unknown as TranscribeQueue))
function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => { resolve = done })
	return { promise, resolve }
}
beforeEach(() => {
	vi.resetAllMocks()
	preference = { modelPath: '/models/original', modelOptions: { lang: 'zh' }, ai: structuredClone(DEFAULT_AI) } as Preference
	mocks.harness.mockResolvedValue({ intent: 'transcribe' })
	mocks.resolve.mockImplementation(async (text: string) => (text.match(/https?:\/\/\S+/g) ?? []).map((url) => ({ url, platform: 'bilibili' })))
	mocks.download.mockImplementation(async (url: string, _request: string, video?: boolean) => ({
		path: `/temp/${url.includes('BV111') ? 'first' : 'second'}.${video ? 'mp4' : 'm4a'}`, title: '视频', sourceUrl: url,
	}))
	mocks.subtitle.mockResolvedValue({ state: 'fallback', reason: '没有人工字幕，已改用语音识别。' })
	mocks.remove.mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('illustrated note choice before transcription', () => {
	it('defaults to audio-only preparation without an automatic illustration request', async () => {
		const hook = setup()
		expect(hook.result.current.generateIllustrations).toBe(false)
		act(() => hook.result.current.setText(first))
		await act(() => hook.result.current.submit())
		expect(mocks.download).toHaveBeenCalledExactlyOnceWith(first, expect.any(String))
		expect(mocks.enqueue.mock.calls[0][0][0]).not.toHaveProperty('generateIllustrations')
		expect(mocks.enqueue.mock.calls[0][0][0].path).toBe('/temp/first.m4a')
	})
	it('shows a fixed download diagnosis without Rust source locations', async () => {
		mocks.download.mockRejectedValueOnce('视频服务拒绝访问（HTTP 567），请稍后手动重试\n\nLocation:\n    desktop/src-tauri/src/cmd/media_download.rs:366:13')
		const hook = setup()
		act(() => hook.result.current.setText(first))
		await act(() => hook.result.current.submit())
		expect(hook.result.current.items[0].error).toBe('视频服务拒绝访问（HTTP 567），请稍后手动重试')
	})
	it('downloads video once, preserves accepted manual subtitles, and passes the automatic generation request', async () => {
		const subtitle = { segments: [{ start: 0, stop: 1200, text: '人工字幕。' }],
			source: { provider: 'subtitle', model: 'platform-manual', platform: 'bilibili', language: 'zh', kind: 'manual', validation: 'structural-v1' } }
		mocks.subtitle.mockResolvedValue({ state: 'accepted', reason: '人工字幕通过检查。', ...subtitle })
		const hook = setup()
		act(() => { hook.result.current.setText(first); hook.result.current.setGenerateIllustrations(true) })
		await act(() => hook.result.current.submit())
		expect(mocks.download).toHaveBeenCalledExactlyOnceWith(first, expect.any(String), true)
		expect(mocks.enqueue.mock.calls[0][0][0]).toMatchObject({
			path: '/temp/first.mp4', sourceUrl: first, generateIllustrations: true, subtitle,
		})
		expect(mocks.remove).not.toHaveBeenCalled()
	})
	it('carries the choice into all links and local videos from the same draft', async () => {
		const hook = setup()
		act(() => {
			hook.result.current.setText(`${first}\n${second}`)
			hook.result.current.addFiles([{ path: '/local/slides.mp4', name: '本地视频', source: 'file' }])
			hook.result.current.setGenerateIllustrations(true)
		})
		await act(() => hook.result.current.submit())
		expect(mocks.download.mock.calls.map(([url, , video]) => [url, video])).toEqual([[first, true], [second, true]])
		const accepted = mocks.enqueue.mock.calls.flatMap(([files]) => files)
		expect(accepted.map((file) => file.path)).toEqual(['/local/slides.mp4', '/temp/first.mp4', '/temp/second.mp4'])
		expect(accepted.every((file) => file.generateIllustrations)).toBe(true)
	})
	it('carries the frozen choice into selected collection members', async () => {
		const page: MediaCollectionPage = { platform: 'bilibili', id: 'season:100:200', title: '合集', url: collectionUrl,
			entries: [{ url: first, title: '第一集', index: 1 }, { url: second, title: '第二集', index: 2 }], hasMore: false }
		mocks.invoke.mockResolvedValue(page)
		const hook = setup()
		act(() => { hook.result.current.setText(collectionUrl); hook.result.current.setGenerateIllustrations(true) })
		let task!: Promise<void>
		act(() => { task = hook.result.current.submit() })
		await waitFor(() => expect(hook.result.current.collectionPreview).not.toBeNull())
		act(() => hook.result.current.setGenerateIllustrations(false))
		expect(hook.result.current.generateIllustrations).toBe(true)
		await act(async () => { hook.result.current.collectionPreview!.confirm([first, second]); await task })
		expect(mocks.download.mock.calls.map(([, , video]) => video)).toEqual([true, true])
		expect(mocks.enqueue.mock.calls.flatMap(([files]) => files).every((file) => file.generateIllustrations)).toBe(true)
	})
	it.each([false, true])('retries with the original %s choice after the next draft choice changes', async (selected) => {
		mocks.download.mockRejectedValueOnce(new Error('暂时失败'))
		const hook = setup()
		act(() => { hook.result.current.setText(first); hook.result.current.setGenerateIllustrations(selected) })
		await act(() => hook.result.current.submit())
		expect(hook.result.current.items[0].stage).toBe('error')
		act(() => hook.result.current.setGenerateIllustrations(!selected))
		await act(() => hook.result.current.retry(hook.result.current.items[0].id))
		expect(mocks.download.mock.calls.map((args) => args[2])).toEqual([selected ? true : undefined, selected ? true : undefined])
		expect(mocks.enqueue.mock.calls[0][0][0].generateIllustrations).toBe(selected ? true : undefined)
	})
	it('freezes before the intent check and refuses draft changes during preparation', async () => {
		const deciding = deferred<{ intent: string }>()
		mocks.harness.mockReturnValue(deciding.promise)
		const hook = setup()
		act(() => { hook.result.current.setText(first); hook.result.current.setGenerateIllustrations(true) })
		let task!: Promise<void>
		act(() => { task = hook.result.current.submit() })
		await waitFor(() => expect(hook.result.current.preparing).toBe(true))
		act(() => hook.result.current.setGenerateIllustrations(false))
		expect(hook.result.current.generateIllustrations).toBe(true)
		await act(async () => { deciding.resolve({ intent: 'transcribe' }); await task })
		expect(mocks.download).toHaveBeenCalledExactlyOnceWith(first, expect.any(String), true)
		act(() => { hook.result.current.setGenerateIllustrations(false); hook.result.current.setText(second) })
		await act(() => hook.result.current.submit())
		expect(mocks.download.mock.calls[1]).toEqual([second, expect.any(String)])
		expect(mocks.enqueue.mock.calls[1][0][0]).not.toHaveProperty('generateIllustrations')
	})
})
