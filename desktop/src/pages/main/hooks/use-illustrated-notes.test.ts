// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IllustratedNote, IllustratedProgress } from '~/lib/illustrated-notes'
import type { Job, TranscribeQueue } from './transcribe-queue-types'
import { useIllustratedNotes } from './use-illustrated-notes'

const mocks = vi.hoisted(() => ({ create: vi.fn(), save: vi.fn(), load: vi.fn(), cancel: vi.fn(), startAwake: vi.fn(), stopAwake: vi.fn(),
	listener: null as null | ((event: { payload: IllustratedProgress }) => void) }))
vi.mock('~/lib/illustrated-notes', () => ({ createIllustratedNote: mocks.create, saveIllustratedNote: mocks.save, loadIllustratedNote: mocks.load }))
vi.mock('~/lib/media-download', () => ({ cancelMediaDownload: mocks.cancel }))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: { illustrations: 'illustrations' }, startKeepAwake: mocks.startAwake, stopKeepAwake: mocks.stopAwake }))
vi.mock('@tauri-apps/api/event', () => ({ listen: (_name: string, callback: typeof mocks.listener) => {
	mocks.listener = callback; return Promise.resolve(() => { mocks.listener = null })
} }))

const note: IllustratedNote = { version: 1, directory: '/cache/illustrated/run', duration: 2000, frames: [{ time: 0, image: 'frame-0001.jpg' }], limited: false }
const stored: IllustratedNote = { ...note, directory: '/projects/one/illustrated' }
const sample = (extra: Partial<Job> = {}): Job => ({ id: 'one', name: 'Video', path: '/video.mp4', status: 'done', progress: 100,
	segments: [{ start: 0, stop: 2000, text: '原始讲解。' }], ...extra })
const queue = (jobs: Job[], selectedId = 'one') => ({ jobs, selectedId }) as unknown as TranscribeQueue
function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason: unknown) => void
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
	return { promise, resolve, reject }
}
beforeEach(() => {
	vi.resetAllMocks(); mocks.listener = null
	mocks.create.mockResolvedValue(note); mocks.save.mockResolvedValue(stored); mocks.load.mockResolvedValue(null)
	mocks.cancel.mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('illustrated notes lifecycle', () => {
	it('generates without ASR, saves a sidecar, and only accepts progress for its own request', async () => {
		const creation = deferred<IllustratedNote>(); mocks.create.mockReturnValueOnce(creation.promise)
		const input = queue([sample({ savedPath: '/projects/one/transcript.vibe.json', sourceUrl: 'https://www.bilibili.com/video/BVexample' })])
		const { result } = renderHook(() => useIllustratedNotes(input))
		let running!: Promise<boolean>
		act(() => { running = result.current.generate(input.jobs[0]) })
		await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce())
		const requestId = mocks.create.mock.calls[0][2] as string
		expect(mocks.create.mock.calls[0]).toEqual(['/video.mp4', input.jobs[0].sourceUrl, requestId])
		act(() => mocks.listener?.({ payload: { requestId: 'other', stage: 'scanning', progress: 90, frames: 10 } }))
		expect(result.current.progress.one.progress).toBeNull()
		act(() => mocks.listener?.({ payload: { requestId, stage: 'extracting', progress: 60, frames: 3 } }))
		expect(result.current.progress.one).toMatchObject({ stage: 'extracting', progress: 60, frames: 3 })
		await act(async () => { creation.resolve(note); expect(await running).toBe(true) })
		expect(mocks.save).toHaveBeenCalledExactlyOnceWith(note.directory, input.jobs[0].savedPath, requestId)
		expect(result.current.notes.one).toEqual(stored)
		expect(result.current.pending.one).toBeUndefined()
		expect(input.jobs[0].segments[0].text).toBe('原始讲解。')
		expect(mocks.startAwake).toHaveBeenCalledWith('illustrations', { idle: true })
		expect(mocks.stopAwake).toHaveBeenCalledWith('illustrations')
	})
	it('automatically generates once from the saved video after the initial media move completes', async () => {
		const initial = queue([sample({ path: '/staging/video.mp4', generateIllustrations: true, savingMedia: true })])
		const { result, rerender } = renderHook(({ input }) => useIllustratedNotes(input), { initialProps: { input: initial } })
		expect(mocks.create).not.toHaveBeenCalled()
		const saved = queue([sample({ path: '/projects/one/audio.mp4', savedPath: '/projects/one/transcript.vibe.json', generateIllustrations: true, savingMedia: false })])
		rerender({ input: saved })
		await waitFor(() => expect(result.current.notes.one).toEqual(stored))
		expect(mocks.create.mock.calls[0][0]).toBe('/projects/one/audio.mp4')
		rerender({ input: queue([...saved.jobs]) })
		expect(mocks.create).toHaveBeenCalledOnce()
	})
	it.each([
		{ generateIllustrations: undefined },
		{ generateIllustrations: true, hydrated: true },
		{ generateIllustrations: true, path: '/local/audio.m4a' },
		{ generateIllustrations: true, status: 'cancelled' as const },
	])('does not automatically process unrequested, reopened, audio or cancelled jobs: %j', (extra) => {
		renderHook(() => useIllustratedNotes(queue([sample(extra)])))
		expect(mocks.create).not.toHaveBeenCalled()
	})
	it('does not loop on an automatic failure and still allows a manual retry', async () => {
		mocks.create.mockRejectedValueOnce({ code: 'cdn_access_denied', message: '视频服务拒绝访问（HTTP 567），请稍后手动重试' })
		const input = queue([sample({ generateIllustrations: true })])
		const { result, rerender } = renderHook(({ input }) => useIllustratedNotes(input), { initialProps: { input } })
		await waitFor(() => expect(result.current.errors.one).toContain('HTTP 567'))
		rerender({ input: queue([...input.jobs]) })
		expect(mocks.create).toHaveBeenCalledOnce()
		await act(async () => { expect(await result.current.generate(input.jobs[0])).toBe(true) })
		expect(mocks.create).toHaveBeenCalledTimes(2)
	})
	it('does not restart an automatic generation after it is cancelled', async () => {
		const creation = deferred<IllustratedNote>(); mocks.create.mockReturnValueOnce(creation.promise)
		const input = queue([sample({ generateIllustrations: true })])
		const { result, rerender } = renderHook(({ input }) => useIllustratedNotes(input), { initialProps: { input } })
		await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce())
		act(() => result.current.cancel('one'))
		rerender({ input: queue([...input.jobs]) })
		await act(async () => creation.resolve(note))
		expect(mocks.create).toHaveBeenCalledOnce()
		expect(result.current.notes.one).toBeUndefined()
	})
	it('loads a saved note once and reloads the new attachment directory after project rename', async () => {
		mocks.load.mockResolvedValue(stored)
		const initial = queue([sample({ savedPath: '/projects/one/transcript.vibe.json', hydrated: true })])
		const { result, rerender } = renderHook(({ input }) => useIllustratedNotes(input), { initialProps: { input: initial } })
		await waitFor(() => expect(result.current.notes.one).toEqual(stored))
		rerender({ input: queue([...initial.jobs]) })
		expect(mocks.load).toHaveBeenCalledOnce()
		const renamed = { ...stored, directory: '/projects/renamed/illustrated' }
		mocks.load.mockResolvedValueOnce(renamed)
		rerender({ input: queue([sample({ savedPath: '/projects/renamed/transcript.vibe.json' })]) })
		await waitFor(() => expect(result.current.notes.one).toEqual(renamed))
		expect(mocks.create).not.toHaveBeenCalled()
		expect(mocks.save).not.toHaveBeenCalled()
	})
	it('retains an unsaved session note and attaches it when its project later finishes saving', async () => {
		const initial = queue([sample()])
		const { result, rerender } = renderHook(({ input }) => useIllustratedNotes(input), { initialProps: { input: initial } })
		await act(async () => { expect(await result.current.generate(initial.jobs[0])).toBe(true) })
		expect(result.current.notes.one).toEqual(note)
		expect(mocks.save).not.toHaveBeenCalled()
		rerender({ input: queue([sample({ savedPath: '/projects/one/transcript.vibe.json' })]) })
		await waitFor(() => expect(result.current.notes.one).toEqual(stored))
		expect(mocks.save).toHaveBeenCalledOnce()
	})
	it.each(['resolve', 'reject'] as const)('uses the new project location if a concurrent rename makes the old save %s late', async (completion) => {
		const saving = deferred<IllustratedNote>(); mocks.save.mockReturnValueOnce(saving.promise)
		const initial = queue([sample({ savedPath: '/projects/one/transcript.vibe.json' })])
		const { result, rerender } = renderHook(({ input }) => useIllustratedNotes(input), { initialProps: { input: initial } })
		let running!: Promise<boolean>
		act(() => { running = result.current.generate(initial.jobs[0]) })
		await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
		const newPath = '/projects/renamed/transcript.vibe.json'
		rerender({ input: queue([sample({ savedPath: newPath })]) })
		const renamed = { ...note, directory: '/projects/renamed/illustrated' }
		mocks.save.mockResolvedValueOnce(renamed)
		await act(async () => {
			if (completion === 'resolve') saving.resolve(stored)
			else saving.reject(new Error('Old project path moved'))
			expect(await running).toBe(true)
		})
		expect(mocks.save.mock.calls[1][0]).toBe(note.directory)
		expect(mocks.save.mock.calls[1][1]).toBe(newPath)
		expect(result.current.notes.one).toEqual(renamed)
	})
	it('discards cancelled late generation and permits a new run without a stale finally clearing its status', async () => {
		const first = deferred<IllustratedNote>(); const second = deferred<IllustratedNote>()
		mocks.create.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
		const input = queue([sample()])
		const { result } = renderHook(() => useIllustratedNotes(input))
		let running!: Promise<boolean>
		act(() => { running = result.current.generate(input.jobs[0]) })
		await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce())
		const requestId = mocks.create.mock.calls[0][2]
		act(() => result.current.cancel('one'))
		expect(mocks.cancel).toHaveBeenCalledWith(requestId)
		let retry!: Promise<boolean>
		act(() => { retry = result.current.generate(input.jobs[0]) })
		await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2))
		await act(async () => { first.resolve(note); expect(await running).toBe(false) })
		expect(result.current.notes.one).toBeUndefined()
		expect(result.current.pending.one).toBe(true)
		await act(async () => { second.resolve(note); expect(await retry).toBe(true) })
		expect(result.current.notes.one).toEqual(note)
	})
	it('preserves an older note on regeneration failure, hiding transport details', async () => {
		mocks.load.mockResolvedValueOnce(stored)
		const input = queue([sample({ savedPath: '/projects/one/transcript.vibe.json' })])
		const { result } = renderHook(() => useIllustratedNotes(input))
		await waitFor(() => expect(result.current.notes.one).toEqual(stored))
		mocks.create.mockRejectedValueOnce({ message: 'https://cdn.example/?token=secret' })
		await act(async () => { expect(await result.current.generate(input.jobs[0])).toBe(false) })
		expect(result.current.notes.one).toEqual(stored)
		expect(result.current.errors.one).not.toMatch(/https|token|secret/)
	})
	it.each([
		['cdn_access_denied', '视频服务拒绝访问（HTTP 567），请稍后手动重试，或使用本地视频生成图文笔记'],
		['auth_required', '平台要求登录，请确认访问权限并更新登录态后重试'],
		['proxy_connection', '无法建立代理连接，请检查代理地址、端口和运行状态'],
	])('shows the native %s diagnosis and preserves the previous note', async (code, message) => {
		mocks.load.mockResolvedValueOnce(stored)
		const input = queue([sample({ savedPath: '/projects/one/transcript.vibe.json' })])
		const { result } = renderHook(() => useIllustratedNotes(input))
		await waitFor(() => expect(result.current.notes.one).toEqual(stored))
		mocks.create.mockRejectedValueOnce({ code, message })
		await act(async () => { expect(await result.current.generate(input.jobs[0])).toBe(false) })
		expect(result.current.errors.one).toBe(message)
		expect(result.current.notes.one).toEqual(stored)
		expect(result.current.pending.one).toBeUndefined()
	})
	it('does not let a late project load replace a freshly generated note', async () => {
		const loading = deferred<IllustratedNote>(); mocks.load.mockReturnValueOnce(loading.promise)
		const input = queue([sample({ savedPath: '/projects/one/transcript.vibe.json' })])
		const { result } = renderHook(() => useIllustratedNotes(input))
		await act(async () => { expect(await result.current.generate(input.jobs[0])).toBe(true) })
		await act(async () => loading.resolve({ ...stored, frames: [{ time: 100, image: 'frame-0001.jpg' }] }))
		expect(result.current.notes.one).toEqual(stored)
	})
	it('cancels an attachment save and ignores its late completion, preserving old visible frames', async () => {
		mocks.load.mockResolvedValueOnce(stored)
		const saving = deferred<IllustratedNote>(); mocks.save.mockReturnValueOnce(saving.promise)
		const input = queue([sample({ savedPath: '/projects/one/transcript.vibe.json' })])
		const { result } = renderHook(() => useIllustratedNotes(input))
		await waitFor(() => expect(result.current.notes.one).toEqual(stored))
		let running!: Promise<boolean>
		act(() => { running = result.current.generate(input.jobs[0]) })
		await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
		act(() => result.current.cancel('one'))
		await act(async () => { saving.resolve({ ...stored, duration: 4000 }); expect(await running).toBe(false) })
		expect(result.current.notes.one).toEqual(stored)
		expect(mocks.cancel).toHaveBeenCalledWith(mocks.save.mock.calls[0][2])
	})
	it('does not repeatedly retry a broken sidecar and cancels native work on unmount', async () => {
		mocks.load.mockRejectedValueOnce(new Error('Broken'))
		const pending = deferred<IllustratedNote>(); mocks.create.mockReturnValueOnce(pending.promise)
		const input = queue([sample({ savedPath: '/projects/one/transcript.vibe.json' })])
		const { result, rerender, unmount } = renderHook(() => useIllustratedNotes(input))
		await waitFor(() => expect(result.current.errors.one).toBeTruthy())
		rerender()
		expect(mocks.load).toHaveBeenCalledOnce()
		let running!: Promise<boolean>
		act(() => { running = result.current.generate(input.jobs[0]) })
		await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce())
		unmount()
		expect(mocks.cancel).toHaveBeenCalledWith(mocks.create.mock.calls[0][2])
		await act(async () => { pending.resolve(note); expect(await running).toBe(false) })
		expect(mocks.save).not.toHaveBeenCalled()
	})
})
