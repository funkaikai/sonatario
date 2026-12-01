// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import { MediaInputError } from '~/lib/media-input'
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

function deferred<T>() {
	let resolve!: (result: T) => void
	let reject!: (cause: unknown) => void
	const promise = new Promise<T>((done, fail) => {
		resolve = done
		reject = fail
	})
	return { promise, resolve, reject }
}
const first = 'https://www.youtube.com/watch?v=first'
const second = 'https://www.bilibili.com/video/BVsecond'
const localFile = { name: '本地会议.wav', path: '/Users/example/meeting.wav' }
const share = `两个分享链接 ${first} ${second}`
const scopeNotice = '当前 Sonatario 功能只支持音视频转录。请粘贴视频链接、选择音视频文件或开始录音。'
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

describe('统一输入任务编排', () => {
	it('accepts another file with its own selected service while transcription is running', async () => {
		queue.running = true
		const hook = setup()
		act(() => hook.result.current.addFiles([localFile]))
		await act(() => hook.result.current.submit())
		expect(queue.enqueue).toHaveBeenCalledWith([expect.objectContaining(localFile)], expect.objectContaining({ modelPath: preference.modelPath }))
		preference = { ...preference, transcriptionService: 'aliyun', modelPath: null }
		hook.rerender()
		const other = { name: '另一个音频.wav', path: '/Users/example/other.wav' }
		act(() => hook.result.current.addFiles([other]))
		await act(() => hook.result.current.submit())
		expect(queue.enqueue).toHaveBeenCalledTimes(2)
		expect(vi.mocked(queue.enqueue).mock.calls[1]).toEqual([[expect.objectContaining(other)], expect.objectContaining({ transcriptionService: 'aliyun', modelPath: null })])
		expect(queue.running).toBe(true)
	})

	it('submits another link during transcription and retains the previous input lineage', async () => {
		queue.running = true
		const { result } = setup()
		act(() => result.current.setText(first))
		await act(() => result.current.submit())
		const initial = { ...result.current.items[0] }
		act(() => result.current.setText(second))
		expect(result.current.items[0]).toEqual(initial)
		await act(() => result.current.submit())
		expect(mocks.resolve.mock.calls.map(([text]) => text)).toEqual([first, second])
		expect(queue.enqueue).toHaveBeenCalledTimes(2)
		expect(result.current.items).toHaveLength(2)
		expect(result.current.items.every((item) => item.stage === 'ready')).toBe(true)
		expect(vi.mocked(queue.enqueue).mock.calls[0][0][0].inputId).toBe(initial.id)
		expect(vi.mocked(queue.enqueue).mock.calls[1][0][0].inputId).toBe(result.current.items[1].id)
	})

	it('allows clearing only the new draft while background transcription remains active', () => {
		queue.running = true
		const { result } = setup()
		act(() => {
			result.current.setText(first)
			result.current.addFiles([localFile])
		})
		act(() => result.current.clear())
		expect(result.current.text).toBe('')
		expect(result.current.files).toEqual([])
		expect(queue.enqueue).not.toHaveBeenCalled()
		expect(queue.running).toBe(true)
	})

	it('shows the CLI Harness scope reply for an ordinary question without requiring an STT model', async () => {
		preference = { ...preference, modelPath: null }
		mocks.harness.mockResolvedValue({ intent: 'out_of_scope', notice: scopeNotice })
		const { result } = setup()
		act(() => result.current.setText('你是谁？'))
		await act(() => result.current.submit())
		expect(mocks.harness).toHaveBeenCalledWith('你是谁？', false, preference.ai.connection, expect.any(AbortSignal))
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(mocks.download).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
		expect(mocks.lock).not.toHaveBeenCalled()
		expect(result.current.notice).toBe(scopeNotice)
		expect(result.current.error).toBeNull()
		expect(result.current.text).toBe('你是谁？')
		expect(result.current.items).toEqual([])
	})

	it('keeps input after a CLI Harness failure and restarts the Harness on submit', async () => {
		mocks.harness.mockRejectedValueOnce(new MediaInputError('agent', 'CLI Agent 网络连接失败，请重试。'))
		const { result } = setup()
		act(() => result.current.setText(first))
		await act(() => result.current.submit())
		expect(result.current.text).toBe(first)
		expect(result.current.harnessErrorCode).toBe('agent')
		expect(result.current.error).toContain('网络')
		expect(result.current.items).toEqual([])
		expect(mocks.resolve).not.toHaveBeenCalled()
		await act(() => result.current.submit())
		expect(mocks.harness).toHaveBeenCalledTimes(2)
		expect(result.current.text).toBe('')
		expect(result.current.error).toBeNull()
		expect(result.current.harnessErrorCode).toBeNull()
		expect(queue.enqueue).toHaveBeenCalledOnce()
	})

	it('retains the draft and offers CLI setup after a Harness configuration failure', async () => {
		mocks.harness.mockRejectedValueOnce(new MediaInputError('configuration', '请先配置可用的 CLI Agent。'))
		const { result } = setup()
		act(() => result.current.setText(first))
		await act(() => result.current.submit())
		expect(result.current.harnessErrorCode).toBe('configuration')
		expect(result.current.text).toBe(first)
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
		act(() => result.current.setText(second))
		expect(result.current.harnessErrorCode).toBeNull()
		expect(result.current.error).toBeNull()
	})

	it('retains unrelated questions and attachments together without partially executing', async () => {
		mocks.harness.mockResolvedValue({ intent: 'out_of_scope', notice: scopeNotice })
		const { result } = setup()
		act(() => {
			result.current.setText('你是谁？')
			result.current.addFiles([localFile])
		})
		await act(() => result.current.submit())
		expect(mocks.harness.mock.calls[0]).toEqual(['你是谁？', true, preference.ai.connection, expect.any(AbortSignal)])
		expect(result.current.text).toBe('你是谁？')
		expect(result.current.files).toEqual([localFile])
		expect(result.current.notice).toBe(scopeNotice)
		expect(queue.enqueue).not.toHaveBeenCalled()
		expect(mocks.resolve).not.toHaveBeenCalled()
	})

	it('cancels the Harness before submitting attached files and ignores its late result', async () => {
		const response = deferred<{ intent: string }>()
		mocks.harness.mockReturnValueOnce(response.promise)
		const { result } = setup()
		act(() => {
			result.current.setText('转录所选音频')
			result.current.addFiles([localFile])
		})
		let task!: Promise<void>
		act(() => { task = result.current.submit() })
		expect(result.current.deciding).toBe(true)
		expect(result.current.preparing).toBe(true)
		act(() => result.current.cancel())
		expect(mocks.harness.mock.calls[0][3].aborted).toBe(true)
		await act(async () => {
			response.resolve({ intent: 'transcribe' })
			await task
		})
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
		expect(result.current.deciding).toBe(false)
		expect(result.current.preparing).toBe(false)
		expect(result.current.files).toEqual([localFile])
		expect(result.current.text).toBe('转录所选音频')
	})

	it.each([
		[{ intent: 'missing_source', notice: '请粘贴视频链接，或选择要转录的音视频文件。' }, '请粘贴视频链接'],
		[{ intent: 'unclear', notice: '请说明要转录哪段音视频，并附上链接或文件。' }, '请说明要转录哪段音视频'],
		[{ intent: 'out_of_scope' }, '当前 Sonatario 功能只支持音视频转录'],
		[{ intent: 'unclear' }, '请说明要转录哪段音视频'],
	])('displays the Harness guidance without creating media tasks: %o', async (decision, hint) => {
		mocks.harness.mockResolvedValue(decision)
		const { result } = setup()
		act(() => result.current.setText('帮我转成文字'))
		await act(() => result.current.submit())
		expect(result.current.notice).toContain(hint)
		expect(result.current.text).toBe('帮我转成文字')
		expect(result.current.items).toEqual([])
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
	})

	it('does not treat a URL in an unrelated request as a transcription request', async () => {
		mocks.harness.mockResolvedValue({ intent: 'out_of_scope', notice: scopeNotice })
		const { result } = setup()
		act(() => result.current.setText(`写程序 ${first}`))
		await act(() => result.current.submit())
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(mocks.download).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
		expect(result.current.notice).toBe(scopeNotice)
	})

	it('submits relevant instructions with files without sending their paths or names', async () => {
		const { result } = setup()
		act(() => { result.current.setText('请转录这个音频'); result.current.addFiles([localFile]) })
		await act(() => result.current.submit())
		expect(mocks.harness.mock.calls[0]).toEqual(['请转录这个音频', true, preference.ai.connection, expect.any(AbortSignal)])
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(queue.enqueue).toHaveBeenCalledWith([expect.objectContaining(localFile)], expect.anything())
		expect(result.current.text).toBe('')
	})

	it('requires a source even if the model incorrectly classifies a source-less request as transcribe', async () => {
		const { result } = setup()
		act(() => result.current.setText('帮我转成文字'))
		await act(() => result.current.submit())
		expect(result.current.notice).toContain('请粘贴视频链接')
		expect(queue.enqueue).not.toHaveBeenCalled()
	})

	it('ignores Harness results after unmount', async () => {
		const response = deferred<{ intent: string }>()
		mocks.harness.mockReturnValueOnce(response.promise)
		const { result, unmount } = setup()
		act(() => result.current.setText(first))
		let task!: Promise<void>
		act(() => { task = result.current.submit() })
		unmount()
		expect(mocks.harness.mock.calls[0][3].aborted).toBe(true)
		await act(async () => { response.resolve({ intent: 'transcribe' }); await task })
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
	})

	it('guards double submit and draft edits during the Harness while preserving its CLI and STT snapshot', async () => {
		const response = deferred<{ intent: string }>()
		mocks.harness.mockReturnValueOnce(response.promise)
		preference.ai.connection.agents.claude.model = 'original-cli-model'
		const view = setup()
		act(() => view.result.current.setText(first))
		let task!: Promise<void>
		act(() => {
			task = view.result.current.submit()
			void view.result.current.submit()
			view.result.current.setText(second)
			view.result.current.addFiles([localFile])
		})
		expect(mocks.harness).toHaveBeenCalledOnce()
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(view.result.current.text).toBe(first)
		expect(view.result.current.files).toEqual([])
		// Settings can change while waiting; this submission still owns its earlier selection.
		preference.ai.connection.agents.claude.model = 'changed-cli-model'
		preference = { ...preference, transcriptionService: 'aliyun', modelPath: null }
		view.rerender()
		await act(async () => { response.resolve({ intent: 'transcribe' }); await task })
		expect(mocks.harness.mock.calls[0][2].agents.claude.model).toBe('original-cli-model')
		expect(mocks.harness.mock.invocationCallOrder[0]).toBeLessThan(mocks.resolve.mock.invocationCallOrder[0])
		expect(mocks.resolve.mock.calls[0][0]).toBe(first)
		expect(mocks.resolve.mock.calls[0][1].agents.claude.model).toBe('original-cli-model')
		expect(vi.mocked(queue.enqueue).mock.calls[0][1]).toMatchObject({ modelPath: '/models/Qwen3-ASR-1.7B' })
	})

	it('reports missing STT only after accepting a transcription intent', async () => {
		preference = { ...preference, modelPath: null }
		const { result } = setup()
		act(() => result.current.setText(first))
		await act(() => result.current.submit())
		expect(mocks.harness).toHaveBeenCalledOnce()
		expect(result.current.error).toContain('语音识别模型')
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(result.current.text).toBe(first)
	})

	it('preserves share text on CLI failure and still submits local files independently', async () => {
		mocks.resolve.mockRejectedValue(new Error('请选择默认 CLI Agent'))
		const { result } = setup()
		act(() => {
			result.current.setText(`抖音分享文案 ${first}`)
			result.current.addFiles([localFile])
		})
		await act(() => result.current.submit())
		expect(result.current.text).toBe(`抖音分享文案 ${first}`)
		expect(result.current.items.find((item) => item.kind === 'text')?.error).toBe('请选择默认 CLI Agent')
		expect(result.current.files).toEqual([])
		expect(queue.enqueue).toHaveBeenCalledOnce()
		expect(vi.mocked(queue.enqueue).mock.calls[0][0]).toEqual([expect.objectContaining(localFile)])
		expect(mocks.download).not.toHaveBeenCalled()
		expect(mocks.resolve.mock.calls[0][0]).toBe(`抖音分享文案 ${first}`)
	})

	it('bypasses the Harness and link parser for a local-only submission', async () => {
		const { result } = setup()
		act(() => result.current.addFiles([localFile, localFile]))
		await act(() => result.current.submit())
		expect(mocks.resolve).not.toHaveBeenCalled()
		expect(mocks.harness).not.toHaveBeenCalled()
		expect(vi.mocked(queue.enqueue).mock.calls[0][0]).toEqual([expect.objectContaining(localFile)])
	})

	it('includes newly selected files after a previous share failed', async () => {
		mocks.resolve.mockRejectedValue(new Error('接口失败'))
		const { result } = setup()
		act(() => result.current.setText(first))
		await act(() => result.current.submit())
		act(() => result.current.addFiles([localFile]))
		await act(() => result.current.submit())
		expect(queue.enqueue).toHaveBeenCalledOnce()
		expect(vi.mocked(queue.enqueue).mock.calls[0][0]).toEqual([expect.objectContaining(localFile)])
		expect(result.current.text).toBe(first)
	})

	it('allows an explicitly selected file to be transcribed again after its previous submission succeeded', async () => {
		const { result } = setup()
		act(() => result.current.addFiles([localFile]))
		await act(() => result.current.submit())
		expect(result.current.files).toEqual([])
		act(() => result.current.addFiles([localFile, localFile]))
		expect(result.current.files).toEqual([localFile])
		await act(() => result.current.submit())
		expect(queue.enqueue).toHaveBeenCalledTimes(2)
		expect(vi.mocked(queue.enqueue).mock.calls.map((call) => call[0])).toEqual([[expect.objectContaining(localFile)], [expect.objectContaining(localFile)]])
		const [firstInput, secondInput] = vi.mocked(queue.enqueue).mock.calls.map((call) => call[0][0].inputId)
		expect(firstInput).toBe(result.current.items[0].id)
		expect(secondInput).toBe(result.current.items[1].id)
		expect(secondInput).not.toBe(firstInput)
	})

	it('guards repeated submit calls while a model request is pending', async () => {
		const response = deferred<{ url: string; platform: string }[]>()
		mocks.resolve.mockReturnValue(response.promise)
		const { result } = setup()
		act(() => result.current.setText(first))
		let task!: Promise<void>
		act(() => {
			task = result.current.submit()
			void result.current.submit()
		})
		await waitFor(() => expect(mocks.resolve).toHaveBeenCalledOnce())
		await act(async () => {
			response.resolve([{ url: first, platform: 'youtube' }])
			await task
		})
		expect(mocks.download).toHaveBeenCalledOnce()
		expect(queue.enqueue).toHaveBeenCalledOnce()
	})

	it('cancels a model request without downloading or enqueueing any file', async () => {
		const response = deferred<{ url: string; platform: string }[]>()
		mocks.resolve.mockReturnValue(response.promise)
		const { result } = setup()
		act(() => {
			result.current.setText(first)
			result.current.addFiles([localFile])
		})
		let task!: Promise<void>
		act(() => {
			task = result.current.submit()
		})
		await waitFor(() => expect(mocks.resolve).toHaveBeenCalledOnce())
		act(() => result.current.cancel())
		await act(async () => {
			response.resolve([{ url: first, platform: 'youtube' }])
			await task
		})
		expect(mocks.download).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
		expect(mocks.remove).not.toHaveBeenCalledWith(localFile.path)
		expect(result.current.files).toEqual([localFile])
		expect(result.current.items[0].phase).toBeUndefined()
		expect(result.current.items[1].phase).toBe('parsing')
		expect(result.current.items.every((item) => item.stage === 'cancelled')).toBe(true)
	})

	it('cleans native staging files when cancellation races with a completed download', async () => {
		const response = deferred<{ path: string; title: string }>()
		mocks.download.mockReturnValue(response.promise)
		const { result } = setup()
		act(() => {
			result.current.setText(first)
			result.current.addFiles([localFile])
		})
		let task!: Promise<void>
		act(() => {
			task = result.current.submit()
		})
		await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
		act(() => result.current.cancel())
		const requestId = mocks.download.mock.calls[0][1]
		expect(mocks.cancel).toHaveBeenCalledWith(requestId)
		await act(async () => {
			response.resolve({ path: '/trusted-temp/cancelled.m4a', title: '已下载' })
			await task
		})
		expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('/trusted-temp/cancelled.m4a')
		expect(mocks.remove).not.toHaveBeenCalledWith(localFile.path)
		expect(queue.enqueue).toHaveBeenCalledWith([expect.objectContaining(localFile)], expect.anything())
	})

	it('retries one failed link through the model and does not repeat successful links', async () => {
		mocks.download.mockImplementation(async (url: string) => {
			if (url === first) throw new Error('下载失败')
			return { path: '/trusted-temp/second.m4a', title: '视频二' }
		})
		const { result } = setup()
		act(() => result.current.setText(share))
		await act(() => result.current.submit())
		const failedId = result.current.items.find((item) => item.stage === 'error')!.id
		const firstRequest = mocks.download.mock.calls[0][1]
		expect(vi.mocked(queue.enqueue).mock.calls[0][0].map((file) => file.path)).toEqual(['/trusted-temp/second.m4a'])
		mocks.download.mockResolvedValue({ path: '/trusted-temp/retried.m4a', title: '视频一' })
		await act(() => result.current.retry(failedId))
		expect(mocks.resolve.mock.calls.map((call) => call[0])).toEqual([share, first])
		expect(mocks.harness).toHaveBeenCalledOnce()
		expect(mocks.download.mock.calls.map((call) => call[0])).toEqual([first, second, first])
		expect(mocks.download.mock.calls[2][1]).not.toBe(firstRequest)
		expect(mocks.download.mock.calls[2][1]).not.toBe(failedId)
		expect(vi.mocked(queue.enqueue).mock.calls[1][0].map((file) => file.path)).toEqual(['/trusted-temp/retried.m4a'])
		expect(vi.mocked(queue.enqueue).mock.calls[1][0][0].inputId).toBe(failedId)
		expect(result.current.text).toBe('')
		expect(mocks.remove).not.toHaveBeenCalled()
	})

	it('ignores late progress from a cancelled attempt and uses a new native request id on retry', async () => {
		const response = deferred<{ path: string; title: string }>()
		mocks.download.mockReturnValueOnce(response.promise)
		const { result } = setup()
		act(() => result.current.setText(first))
		let task!: Promise<void>
		act(() => {
			task = result.current.submit()
		})
		await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
		const oldRequest = mocks.download.mock.calls[0][1]
		act(() => result.current.cancel())
		await act(async () => {
			response.reject(new Error('已取消'))
			await task
		})
		const cancelledId = result.current.items[0].id
		const retryResponse = deferred<{ path: string; title: string }>()
		mocks.download.mockReturnValueOnce(retryResponse.promise)
		act(() => {
			task = result.current.retry(cancelledId)
		})
		await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(2))
		const newRequest = mocks.download.mock.calls[1][1]
		expect(newRequest).not.toBe(oldRequest)
		act(() => progress?.({ payload: { requestId: oldRequest, stage: 'downloading', progress: 99 } }))
		expect(result.current.items[0].progress).toBeNull()
		act(() => progress?.({ payload: { requestId: newRequest, stage: 'downloading', progress: 31 } }))
		expect(result.current.items[0].progress).toBe(31)
		await act(async () => {
			retryResponse.resolve({ path: '/trusted-temp/new.m4a', title: '重试成功' })
			await task
		})
	})

	it('removes successful local attachments before editing retained text and submitting again', async () => {
		mocks.resolve.mockRejectedValue(new Error('接口失败'))
		const { result } = setup()
		act(() => {
			result.current.setText(first)
			result.current.addFiles([localFile])
		})
		await act(() => result.current.submit())
		act(() => result.current.setText(second))
		mocks.resolve.mockResolvedValue([{ url: second, platform: 'bilibili' }])
		await act(() => result.current.submit())
		expect(
			vi
				.mocked(queue.enqueue)
				.mock.calls.flatMap((call) => call[0])
				.filter((file) => file.path === localFile.path),
		).toHaveLength(1)
		expect(result.current.files).toEqual([])
	})

	it('freezes the submitted model/options and enqueues Chinese recognition despite settings changes', async () => {
		const response = deferred<{ url: string; platform: string }[]>()
		mocks.resolve.mockReturnValue(response.promise)
		const view = setup()
		act(() => view.result.current.setText(first))
		let task!: Promise<void>
		act(() => {
			task = view.result.current.submit()
		})
		preference = { ...preference, modelPath: '/models/other.bin', modelOptions: { ...preference.modelOptions, lang: 'en', init_prompt: 'changed' } }
		view.rerender()
		await act(async () => {
			response.resolve([{ url: first, platform: 'youtube' }])
			await task
		})
		const snapshot = vi.mocked(queue.enqueue).mock.calls[0][1]!
		expect(snapshot.modelPath).toBe('/models/Qwen3-ASR-1.7B')
		expect(snapshot.modelOptions.lang).toBe('zh')
		expect(snapshot.modelOptions.init_prompt).toBe('项目术语')
	})

	it('does not change previous ready items when a later attempt is cancelled', async () => {
		mocks.download.mockImplementation(async (url: string) => {
			if (url === first) throw new Error('下载失败')
			return { path: '/trusted-temp/second.m4a', title: '视频二' }
		})
		const { result } = setup()
		act(() => result.current.setText(share))
		await act(() => result.current.submit())
		const failedId = result.current.items.find((item) => item.stage === 'error')!.id
		const response = deferred<{ url: string; platform: string }[]>()
		mocks.resolve.mockReturnValueOnce(response.promise)
		let task!: Promise<void>
		act(() => {
			task = result.current.retry(failedId)
		})
		act(() => result.current.cancel())
		await act(async () => {
			response.resolve([{ url: first, platform: 'youtube' }])
			await task
		})
		expect(result.current.items.find((item) => item.label === '视频二')?.stage).toBe('ready')
		expect(queue.enqueue).toHaveBeenCalledOnce()
	})

	it('links each accepted local file and shared URL to its own input item', async () => {
		const { result } = setup()
		act(() => {
			result.current.addFiles([localFile])
			result.current.setText(share)
		})
		await act(() => result.current.submit())
		const accepted = vi.mocked(queue.enqueue).mock.calls.flatMap((call) => call[0])
		expect(accepted.map((file) => file.inputId)).toEqual(result.current.items.map((item) => item.id))
		expect(new Set(accepted.map((file) => file.inputId)).size).toBe(3)
		expect(result.current.items.map((item) => item.phase)).toEqual([undefined, 'subtitles', 'subtitles'])
	})

	it('keeps a parsing failure distinguishable from a download failure', async () => {
		mocks.resolve.mockRejectedValueOnce(new Error('解析失败'))
		const { result } = setup()
		act(() => result.current.setText(first))
		await act(() => result.current.submit())
		expect(result.current.items[0]).toMatchObject({ stage: 'error', phase: 'parsing' })
		const response = deferred<{ url: string; platform: string }[]>()
		mocks.resolve.mockReturnValueOnce(response.promise)
		mocks.download.mockRejectedValueOnce(new Error('下载失败'))
		let task!: Promise<void>
		act(() => { task = result.current.retry(result.current.items[0].id) })
		expect(result.current.items[0]).toMatchObject({ stage: 'parsing', phase: 'parsing' })
		expect(result.current.items[0].error).toBeUndefined()
		await act(async () => {
			response.resolve([{ url: first, platform: 'youtube' }])
			await task
		})
		expect(result.current.items[0]).toMatchObject({ stage: 'error', phase: 'downloading' })
	})

	it.each(['error', 'cancelled'] as const)('retains the preparation phase after %s', async (outcome) => {
		const response = deferred<{ path: string; title: string }>()
		mocks.download.mockReturnValueOnce(response.promise)
		const { result } = setup()
		act(() => result.current.setText(share))
		let task!: Promise<void>
		act(() => { task = result.current.submit() })
		await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
		const requestId = mocks.download.mock.calls[0][1]
		act(() => progress?.({ payload: { requestId, stage: 'preparing', progress: 80 } }))
		expect(result.current.items[0]).toMatchObject({ stage: 'preparing', phase: 'preparing', progress: 80 })
		if (outcome === 'cancelled') act(() => result.current.cancel())
		else mocks.download.mockRejectedValueOnce(new Error('后续下载失败'))
		await act(async () => {
			response.reject(new Error('准备失败'))
			await task
		})
		expect(result.current.items[0]).toMatchObject({ stage: outcome, phase: 'preparing', progress: null })
		if (outcome === 'cancelled') {
			expect(result.current.items[1].stage).toBe('cancelled')
			expect(result.current.items[1].phase).toBeUndefined()
		}
	})
})

describe('基础转录无需 CLI', () => {
	beforeEach(async () => {
		mocks.resolve.mockImplementation((await vi.importActual<typeof import('~/lib/media-input')>('~/lib/media-input')).resolveMediaInput)
		mocks.harness.mockImplementation((await vi.importActual<typeof import('~/lib/transcription-harness')>('~/lib/transcription-harness')).runTranscriptionHarness)
		mocks.invoke.mockRejectedValue(new Error('Unexpected CLI invocation'))
		preference.ai = structuredClone(DEFAULT_AI)
	})
	it.each([null, 'codex'] as const)('downloads share links and files without configured %s, retaining its original selection', async (agent) => {
		preference.ai.connection.agent = agent
		const download = deferred<{ path: string; title: string }>()
		mocks.download.mockReturnValueOnce(download.promise)
		const view = setup()
		act(() => { view.result.current.setText(share); view.result.current.addFiles([localFile]) })
		let task!: Promise<void>
		act(() => { task = view.result.current.submit() })
		await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce())
		expect(view.result.current.deciding).toBe(false)
		preference.ai.connection.agent = 'codex'
		preference.ai.connection.agents.codex.executable = '/configured/later-codex'
		preference = { ...preference, transcriptionService: 'aliyun', modelPath: null }
		view.rerender()
		await act(async () => { download.resolve({ path: '/trusted-temp/first.m4a', title: '视频一' }); await task })
		expect(mocks.download.mock.calls.map(([url]) => url)).toEqual([first, second])
		expect(vi.mocked(queue.enqueue).mock.calls.flatMap((call) => call[0]).map(({ path }) => path)).toEqual([localFile.path, '/trusted-temp/first.m4a', '/trusted-temp/second.m4a'])
		expect(vi.mocked(queue.enqueue).mock.calls[0][1]).toMatchObject({ modelPath: '/models/Qwen3-ASR-1.7B', ai: { connection: { agent, agents: { codex: { executable: '' } } } } })
		expect(view.result.current.text).toBe('')
		expect(mocks.invoke).not.toHaveBeenCalled()
	})
	it.each(['你是谁？', '帮我转成文字'])('keeps source-less text and gives product guidance: %s', async (text) => {
		const { result } = setup()
		act(() => result.current.setText(text))
		await act(() => result.current.submit())
		expect(result.current.notice).toBe(scopeNotice)
		expect(result.current.text).toBe(text)
		expect(mocks.invoke).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()
	})
	it('pauses Douyin share links while retaining local-file and mixed-link transcription', async () => {
		const { result } = setup()
		const douyin = '分享 https\\://v.douyin.com/example/'
		act(() => result.current.setText(douyin))
		await act(() => result.current.submit())
		expect(result.current.notice).toContain('抖音链接转录暂未开放')
		expect(result.current.text).toBe(douyin)
		expect(mocks.download).not.toHaveBeenCalled()
		expect(queue.enqueue).not.toHaveBeenCalled()

		act(() => result.current.addFiles([localFile]))
		await act(() => result.current.submit())
		expect(queue.enqueue).toHaveBeenCalledExactlyOnceWith([expect.objectContaining(localFile)], expect.anything())
		expect(mocks.download).not.toHaveBeenCalled()

		act(() => result.current.setText(`${douyin} ${first}`))
		await act(() => result.current.submit())
		expect(result.current.notice).toContain('抖音链接转录暂未开放')
		expect(mocks.download).toHaveBeenCalledExactlyOnceWith(first, expect.any(String))
		expect(queue.enqueue).toHaveBeenCalledTimes(2)
	})
	it('accepts an attachment with text but rejects unsafe URLs before any download or attachment submission', async () => {
		const { result } = setup()
		act(() => { result.current.setText('转录所选音频'); result.current.addFiles([localFile]) })
		await act(() => result.current.submit())
		expect(queue.enqueue).toHaveBeenCalledExactlyOnceWith([expect.objectContaining(localFile)], expect.anything())
		act(() => { result.current.setText('http://127.0.0.1/private'); result.current.addFiles([localFile]) })
		await act(() => result.current.submit())
		expect(result.current.error).toContain('内网')
		expect(result.current.files).toEqual([localFile])
		expect(queue.enqueue).toHaveBeenCalledOnce()
		expect(mocks.download).not.toHaveBeenCalled()
		expect(mocks.invoke).not.toHaveBeenCalled()
	})
	it('retries a failed download locally without repeating successful links or hiding another failure', async () => {
		mocks.download.mockRejectedValueOnce(new Error('第一次下载失败'))
		const { result } = setup()
		act(() => result.current.setText(share))
		await act(() => result.current.submit())
		const failed = result.current.items.find(({ stage }) => stage === 'error')!
		mocks.download.mockRejectedValueOnce(new Error('再次下载失败'))
		await act(() => result.current.retry(failed.id))
		expect(result.current.items.find(({ id }) => id === failed.id)).toMatchObject({ stage: 'error', phase: 'downloading', error: '再次下载失败' })
		await act(() => result.current.retry(failed.id))
		expect(mocks.download.mock.calls.map(([url]) => url)).toEqual([first, second, first, first])
		expect(queue.enqueue).toHaveBeenCalledTimes(2)
		expect(mocks.invoke).not.toHaveBeenCalled()
	})
})
