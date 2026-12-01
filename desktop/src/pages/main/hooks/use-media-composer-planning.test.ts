// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import type { MediaCollectionPage } from '~/lib/media-collection'
import type { MediaTaskPlan } from '~/lib/media-task-plan'
import type { Preference } from '~/providers/preference'
import type { TranscribeQueue } from './transcribe-queue-types'
import { useMediaComposer } from './use-media-composer'

const mocks = vi.hoisted(() => ({ harness: vi.fn(), select: vi.fn(), invoke: vi.fn(), download: vi.fn(), resolve: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => vi.fn()) }))
vi.mock('@tauri-apps/plugin-fs', () => ({ remove: vi.fn() }))
vi.mock('~/lib/model-lock', () => ({ lockModel: vi.fn(() => vi.fn()) }))
vi.mock('~/lib/transcription-harness', () => ({ runTranscriptionHarness: mocks.harness, selectMediaCollectionEntries: mocks.select }))
vi.mock('~/lib/media-input', async (original) => ({ ...(await original<typeof import('~/lib/media-input')>()), resolveMediaInput: mocks.resolve }))
vi.mock('~/lib/media-download', () => ({ ensureMediaDownloader: vi.fn(async () => {}), downloadMedia: mocks.download, cancelMediaDownload: vi.fn() }))
vi.mock('~/lib/media-subtitles', () => ({ readMediaSubtitles: async () => ({ state: 'fallback', reason: '未取得人工字幕，已改用语音识别。' }) }))

const url = 'https://www.bilibili.com/video/BV1bRnb6DEfQ/'
const part = (index: number) => `${url}?p=${index}`
const skill: MediaTaskPlan['skill'] = Object.freeze({ name: 'vibe-media-planner', version: '1.0.0', source: 'custom', sha256: 'a'.repeat(64), content: 'fixed rules' })
const identity = { name: skill.name, version: skill.version, source: skill.source, sha256: skill.sha256 }
const page: MediaCollectionPage = { platform: 'bilibili', id: 'parts:BV1bRnb6DEfQ', url, title: '课程', hasMore: false,
	entries: [1, 2, 3].map((index) => ({ index, title: `P${index}`, url: part(index) })) }
let preference: Preference
let queue: TranscribeQueue

function plan(instruction = '前3集，第三集不要'): MediaTaskPlan {
	return { summary: '转录前两集', includeFiles: false, sources: [{ url, scope: 'collection', instruction }], skill }
}
beforeEach(() => {
	vi.resetAllMocks()
	const ai = structuredClone(DEFAULT_AI)
	ai.connection.agent = 'codex'
	ai.connection.agents.codex.executable = '/configured/codex'
	preference = { modelPath: '/models/original', modelOptions: { lang: 'auto' }, ai } as Preference
	queue = { enqueue: vi.fn() } as unknown as TranscribeQueue
	mocks.harness.mockResolvedValue({ intent: 'transcribe', plan: plan() })
	mocks.invoke.mockResolvedValue(page)
	mocks.select.mockResolvedValue(page.entries.slice(0, 2))
	mocks.download.mockImplementation(async (url: string) => ({ path: `/temp/part-${new URL(url).searchParams.get('p') || 1}.m4a`, title: 'download title', sourceUrl: url }))
})
afterEach(cleanup)

describe('媒体任务规则快照到执行队列', () => {
	it('downloads and queues exactly P2 through P8 when the original URL is already at P2', async () => {
		const source = `${url}?spm_id_from=333.788.videopod.episodes&p=2`
		const input = `${source}\n这里下载一个合集，从 p = 2 到 p = 8 都下载下来。`
		const instruction = '选择 P2 到 P8，包含两端，下载后转录'
		const catalog = { ...page, entries: Array.from({ length: 9 }, (_, index) => ({ index: index + 1, title: `P${index + 1}`, url: part(index + 1) })) }
		mocks.harness.mockResolvedValue({ intent: 'transcribe', plan: { ...plan(), sources: [{ url: source, scope: 'collection', instruction }] } })
		mocks.invoke.mockResolvedValue(catalog)
		mocks.select.mockResolvedValue(catalog.entries.slice(1, 8))
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(input))
		await act(() => result.current.submit())
		expect(mocks.invoke).toHaveBeenCalledWith('resolve_media_collection', expect.objectContaining({ url: source, offset: 0 }))
		expect(mocks.select).toHaveBeenCalledWith(JSON.stringify({ text: input, selection: instruction }), catalog, preference.ai.connection, expect.any(AbortSignal), skill)
		expect(mocks.download.mock.calls.map(([url]) => url)).toEqual([2, 3, 4, 5, 6, 7, 8].map(part))
		expect(vi.mocked(queue.enqueue).mock.calls.map(([files]) => files[0].collection?.index)).toEqual([2, 3, 4, 5, 6, 7, 8])
		expect(result.current.error).toBeNull()
	})
	it('uses real selected parts, freezes original CLI/settings and records only provenance in the queue', async () => {
		let finish!: (value: MediaCollectionPage) => void
		mocks.invoke.mockReturnValue(new Promise<MediaCollectionPage>((resolve) => { finish = resolve }))
		const hook = renderHook(() => useMediaComposer(preference, queue))
		act(() => hook.result.current.setText(`前3集，第三集不要 ${url}`))
		let task!: Promise<void>
		act(() => { task = hook.result.current.submit() })
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalled())
		const originalConnection = preference.ai.connection
		preference = { ...preference, modelPath: '/models/changed', ai: { ...preference.ai, connection: { ...preference.ai.connection, agent: null } } }
		hook.rerender()
		await act(async () => { finish(page); await task })
		expect(mocks.select).toHaveBeenCalledWith(expect.any(String), page, originalConnection, expect.any(AbortSignal), skill)
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(mocks.download.mock.calls.map(([url]) => url)).toEqual([part(1), part(2)])
		expect(vi.mocked(queue.enqueue).mock.calls[0]).toEqual([[expect.objectContaining({ name: 'P1', planningSkill: identity,
			collection: expect.objectContaining({ id: page.id, index: 1 }) })], expect.objectContaining({ modelPath: '/models/original' })])
		expect(vi.mocked(queue.enqueue).mock.calls[1][2]).toBe(false)
		expect(vi.mocked(queue.enqueue).mock.calls[0][0][0].planningSkill).not.toHaveProperty('content')
	})
	it('retries exactly a failed selected part without re-reading rules, re-planning or re-expanding', async () => {
		mocks.download.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ path: '/temp/part2.m4a' })
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(`前两集 ${url}`))
		await act(() => result.current.submit())
		const failed = result.current.items.find((item) => item.stage === 'error')!
		mocks.download.mockResolvedValueOnce({ path: '/temp/retry.m4a' })
		await act(() => result.current.retry(failed.id))
		expect(mocks.harness).toHaveBeenCalledOnce()
		expect(mocks.select).toHaveBeenCalledOnce()
		expect(mocks.invoke).toHaveBeenCalledOnce()
		expect(mocks.download.mock.calls.map(([url]) => url)).toEqual([part(1), part(2), part(1)])
		expect(vi.mocked(queue.enqueue).mock.lastCall?.[0][0].planningSkill).toEqual(identity)
	})
	it('keeps a bare single video as one source without expanding or selecting its parts', async () => {
		mocks.harness.mockResolvedValue({ intent: 'transcribe', plan: { ...plan(), sources: [{ url, scope: 'single', instruction: '' }] } })
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(url))
		await act(() => result.current.submit())
		expect(mocks.invoke).not.toHaveBeenCalled()
		expect(mocks.select).not.toHaveBeenCalled()
		expect(mocks.download).toHaveBeenCalledExactlyOnceWith(url, expect.any(String))
	})
	it('stops invented catalog choices before downloading any media', async () => {
		mocks.select.mockResolvedValue([{ index: 99, title: 'invented', url: part(99) }])
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(`整套 ${url}`))
		await act(() => result.current.submit())
		expect(mocks.download).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
		expect(result.current.items[0].error).toContain('不存在')
	})
	it('keeps the input after an incomplete catalog and does not silently select its first page', async () => {
		mocks.invoke.mockResolvedValue({ ...page, entries: [], hasMore: true })
		const { result } = renderHook(() => useMediaComposer(preference, queue))
		act(() => result.current.setText(`整套 ${url}`))
		await act(() => result.current.submit())
		expect(mocks.select).not.toHaveBeenCalled()
		expect(mocks.download).not.toHaveBeenCalled()
		expect(result.current.text).toContain(url)
	})
})
