// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Event, UnlistenFn } from '@tauri-apps/api/event'
import {
	acknowledgeCloudTranscription, cancelCloudTranscription, CLOUD_PROVIDERS, CLOUD_PROVIDER_LABELS,
	DEFAULT_CLOUD_CONFIGS, transcribeCloud, type CloudProgress, type CloudProviderConfig,
} from '~/lib/cloud-asr'
import type { Transcript } from '~/lib/transcript'
import { CloudAsrProviderTest } from './cloud-asr-provider-test'

const native = vi.hoisted(() => ({ open: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: native.open }))
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }))
vi.mock('~/lib/cloud-asr', async (original) => ({
	...await original<typeof import('~/lib/cloud-asr')>(),
	transcribeCloud: vi.fn(), cancelCloudTranscription: vi.fn(), acknowledgeCloudTranscription: vi.fn(),
}))

const config = { ...DEFAULT_CLOUD_CONFIGS.aliyun }
const transcript: Transcript = { segments: [{ start: 0, stop: 100, text: ' 测试识别成功。 ' }, { start: 100, stop: 200, text: '下一句。' }] }
let progress: ((event: Event<CloudProgress>) => void) | undefined
function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
	return { promise, resolve, reject }
}
function clickTest() { fireEvent.click(screen.getByRole('button', { name: '测试转录' })) }
function request() { const calls = vi.mocked(transcribeCloud).mock.calls; return calls[calls.length - 1][0] }
function emit(payload: Partial<CloudProgress>) {
	act(() => progress?.({ event: 'cloud_asr_progress', id: 1, payload: { requestId: request().requestId, provider: 'aliyun', stage: 'uploading', progress: 40, ...payload } }))
}
function pendingTest(selected: CloudProviderConfig = config) {
	const pending = deferred<Transcript>()
	vi.mocked(transcribeCloud).mockReturnValue(pending.promise)
	const onBusyChange = vi.fn()
	const view = render(<CloudAsrProviderTest config={selected} disabled={false} onBusyChange={onBusyChange} />)
	clickTest()
	return { ...view, pending, onBusyChange }
}

beforeEach(() => {
	vi.resetAllMocks()
	progress = undefined
	native.open.mockResolvedValue('/test/sample.wav')
	native.listen.mockImplementation((_name, callback) => { progress = callback; return Promise.resolve(native.unlisten) })
	vi.mocked(transcribeCloud).mockResolvedValue(transcript)
	vi.mocked(cancelCloudTranscription).mockResolvedValue(undefined)
	vi.mocked(acknowledgeCloudTranscription).mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('cloud provider configuration transcription test', () => {
	it.each(CLOUD_PROVIDERS)('tests saved %s configuration only after an explicit file choice', async (provider) => {
		const selected = { ...DEFAULT_CLOUD_CONFIGS[provider], appId: provider === 'iflytek' ? 'test-app' : '', workspaceId: provider === 'aliyun' ? 'ws-test' : '' }
		const onBusyChange = vi.fn()
		render(<CloudAsrProviderTest config={selected} disabled={false} onBusyChange={onBusyChange} />)
		expect(screen.getByLabelText(`${CLOUD_PROVIDER_LABELS[provider]}转录测试`)).toBeTruthy()
		expect(screen.getByText(/按厂商规则计费/)).toBeTruthy()
		expect(native.open).not.toHaveBeenCalled()
		expect(transcribeCloud).not.toHaveBeenCalled()
		clickTest()
		await screen.findByText('测试通过，已收到云端转录结果。')
		expect(native.open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ multiple: false, directory: false }))
		expect(transcribeCloud).toHaveBeenCalledExactlyOnceWith({ requestId: expect.stringMatching(/^cloud-[0-9a-f-]{36}$/), path: '/test/sample.wav', config: selected })
		expect(acknowledgeCloudTranscription).toHaveBeenCalledExactlyOnceWith(request().requestId)
		expect((screen.getByLabelText('测试识别结果') as HTMLTextAreaElement).value).toBe('测试识别成功。\n\n下一句。')
		expect(native.unlisten).toHaveBeenCalledOnce()
		expect(onBusyChange.mock.calls).toEqual([[true], [false]])
		expect(cancelCloudTranscription).not.toHaveBeenCalled()
	})
	it('keeps all cloud operations inactive while disabled', () => {
		render(<CloudAsrProviderTest config={config} disabled />)
		clickTest()
		expect(native.open).not.toHaveBeenCalled()
		expect(transcribeCloud).not.toHaveBeenCalled()
	})
	it.each([null, [], ['/unexpected/a.wav', '/unexpected/b.wav']])('does not submit an absent or unexpected picker result %j', async (path) => {
		native.open.mockResolvedValue(path)
		const onBusyChange = vi.fn()
		render(<CloudAsrProviderTest config={config} disabled={false} onBusyChange={onBusyChange} />)
		clickTest()
		await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false))
		expect(native.listen).not.toHaveBeenCalled()
		expect(transcribeCloud).not.toHaveBeenCalled()
		expect(screen.queryByRole('alert')).toBeNull()
	})
	it('blocks rapid repeated clicks throughout the file picker and recognizer', async () => {
		const picker = deferred<string | null>()
		native.open.mockReturnValue(picker.promise)
		const { pending, onBusyChange } = pendingTest()
		clickTest(); clickTest()
		expect(native.open).toHaveBeenCalledOnce()
		expect(onBusyChange).toHaveBeenLastCalledWith(true)
		await act(async () => picker.resolve('/test/sample.wav'))
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledOnce())
		clickTest()
		expect(native.open).toHaveBeenCalledOnce()
		await act(async () => pending.resolve(transcript))
		await screen.findByText('测试通过，已收到云端转录结果。')
	})
	it('sanitizes picker failures and permits a fresh attempt', async () => {
		native.open.mockRejectedValueOnce(new Error('/private/secret.wav?token=sensitive'))
		render(<CloudAsrProviderTest config={config} disabled={false} />)
		clickTest()
		expect((await screen.findByRole('alert')).textContent).toBe('未能打开文件选择窗口，请稍后重试。')
		clickTest()
		await screen.findByText('测试通过，已收到云端转录结果。')
		expect(screen.queryByRole('alert')).toBeNull()
	})
	it('does not submit without a progress listener and sanitizes the listener error', async () => {
		native.listen.mockRejectedValue(new Error('secret listener failure'))
		render(<CloudAsrProviderTest config={config} disabled={false} />)
		clickTest()
		expect((await screen.findByRole('alert')).textContent).toBe('无法监听测试进度，尚未提交转录。请关闭此页面后重试。')
		expect(transcribeCloud).not.toHaveBeenCalled()
	})
	it('isolates progress by task and provider and displays only known labels with bounded percentages', async () => {
		const { pending } = pendingTest()
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledOnce())
		emit({ requestId: 'someone-else', stage: 'recognizing' })
		emit({ provider: 'tencent', stage: 'recognizing' })
		emit({ stage: 'secret-stage-token' })
		expect(screen.getByRole('status').textContent).toBe('正在准备测试音频…')
		emit({})
		expect(screen.getByRole('status').textContent).toBe('正在上传音频 · 40%')
		emit({ progress: 123.4 })
		expect(screen.getByRole('status').textContent).toBe('正在上传音频 · 100%')
		emit({ progress: Number.NaN })
		expect(screen.getByRole('status').textContent).toBe('正在上传音频')
		await act(async () => pending.resolve(transcript))
		emit({ stage: 'recognizing' })
		expect(screen.getByRole('status').textContent).toBe('测试通过，已收到云端转录结果。')
	})
	it.each([
		['cloud_auth', /认证失败/], ['cloud_not_configured', /凭据尚未完整保存/],
		['cloud_region', /地域/], ['cloud_workspace', /业务空间/],
		['cloud_storage_required', /OSS 或 TOS/], ['cloud_storage_config', /Endpoint/], ['cloud_storage_auth', /Access Key/],
		['cloud_network', /任务可能已受理/], ['cloud_timeout', /等待超时/], ['cloud_rate_limited', /配额/],
		['cloud_invalid_audio', /有效音轨/], ['cloud_audio_rejected', /未能处理/],
		['cloud_invalid_response', /无法识别的结果/], ['cloud_ffmpeg_missing', /重新安装/], ['cloud_task_failed', /任务失败/],
	])('maps %s to fixed guidance without echoing native data', async (code, expected) => {
		vi.mocked(transcribeCloud).mockRejectedValue({ code, message: 'secret-native-key https://signed.example/?token=sensitive' })
		render(<CloudAsrProviderTest config={config} disabled={false} />)
		clickTest()
		const alert = await screen.findByRole('alert')
		expect(alert.textContent).toMatch(expected)
		expect(alert.textContent).not.toMatch(/secret-native|https:|sensitive/)
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
		expect(transcribeCloud).toHaveBeenCalledOnce()
	})
	it.each([new Error('secret-native-error'), 'secret-string-error', { code: 'unknown-secret', message: 'secret' }, { code: 'toString' }, null])('handles arbitrary errors with a fixed fallback', async (error) => {
		vi.mocked(transcribeCloud).mockRejectedValue(error)
		render(<CloudAsrProviderTest config={config} disabled={false} />)
		clickTest()
		expect((await screen.findByRole('alert')).textContent).toBe('测试未完成，请检查凭据、模型、存储及网络；已受理任务可在“恢复已提交的云转录”中查询。')
	})
	it('does not claim recognition success for silent audio', async () => {
		vi.mocked(transcribeCloud).mockResolvedValue({ segments: [{ start: 0, stop: 100, text: '  ' }] })
		render(<CloudAsrProviderTest config={config} disabled={false} />)
		clickTest()
		await screen.findByText('服务已返回结果，但未识别到文字；请换一段清晰语音再试。')
		expect(screen.queryByLabelText('测试识别结果')).toBeNull()
		expect(acknowledgeCloudTranscription).toHaveBeenCalledOnce()
	})
	it('keeps received text and reports acknowledgement failure without resubmitting', async () => {
		vi.mocked(acknowledgeCloudTranscription).mockRejectedValue(new Error('secret cleanup error'))
		render(<CloudAsrProviderTest config={config} disabled={false} />)
		clickTest()
		await screen.findByText('已收到云端结果，但任务确认未完成；可在“恢复已提交的云转录”中查询。')
		expect(screen.getByLabelText('测试识别结果')).toBeTruthy()
		expect(screen.queryByText('测试通过，已收到云端转录结果。')).toBeNull()
		expect(transcribeCloud).toHaveBeenCalledOnce()
	})
	it.each(['resolve', 'reject'] as const)('cancels one request and retains a late %s for recovery', async (completion) => {
		const { pending, onBusyChange } = pendingTest()
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledOnce())
		const id = request().requestId
		fireEvent.click(screen.getByRole('button', { name: '取消测试' }))
		fireEvent.click(screen.getByRole('button', { name: '正在取消…' }))
		expect(cancelCloudTranscription).toHaveBeenCalledExactlyOnceWith(id)
		expect(screen.getByRole('button', { name: '测试转录' }).hasAttribute('disabled')).toBe(true)
		await act(async () => completion === 'resolve' ? pending.resolve(transcript) : pending.reject({ code: 'cancelled' }))
		await screen.findByText(/已停止本次测试/)
		expect(screen.queryByLabelText('测试识别结果')).toBeNull()
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
		expect(onBusyChange).toHaveBeenLastCalledWith(false)
		expect(native.unlisten).toHaveBeenCalledOnce()
	})
	it('preserves the request lock when cancelling fails until the native task returns', async () => {
		vi.mocked(cancelCloudTranscription).mockRejectedValue(new Error('secret-cancel-error'))
		const { pending } = pendingTest()
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledOnce())
		fireEvent.click(screen.getByRole('button', { name: '取消测试' }))
		expect((await screen.findByRole('alert')).textContent).toBe('未能确认取消，请等待本次测试返回；云端任务仍可能处理并计费。')
		clickTest()
		expect(transcribeCloud).toHaveBeenCalledOnce()
		await act(async () => pending.reject(new Error('secret-late-error')))
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
	})
	it('holds the picker lock after cancelling and never submits the later selected file', async () => {
		const picker = deferred<string | null>()
		native.open.mockReturnValue(picker.promise)
		const onBusyChange = vi.fn()
		render(<CloudAsrProviderTest config={config} disabled={false} onBusyChange={onBusyChange} />)
		clickTest()
		fireEvent.click(screen.getByRole('button', { name: '取消测试' }))
		expect(screen.getByText('请关闭文件选择窗口以结束测试。')).toBeTruthy()
		clickTest()
		expect(native.open).toHaveBeenCalledOnce()
		await act(async () => picker.resolve('/test/late.wav'))
		await screen.findByText('已取消测试，未提交音频。')
		expect(transcribeCloud).not.toHaveBeenCalled()
		expect(cancelCloudTranscription).not.toHaveBeenCalled()
		expect(onBusyChange.mock.calls).toEqual([[true], [false]])
	})
	it('cleans a listener resolving after unmount without starting transcription', async () => {
		const listener = deferred<UnlistenFn>()
		native.listen.mockReturnValue(listener.promise)
		const { unmount, onBusyChange } = pendingTest()
		await waitFor(() => expect(native.listen).toHaveBeenCalledOnce())
		unmount()
		await act(async () => listener.resolve(native.unlisten))
		expect(native.unlisten).toHaveBeenCalledOnce()
		expect(transcribeCloud).not.toHaveBeenCalled()
		expect(onBusyChange).toHaveBeenLastCalledWith(false)
	})
	it('ignores a picker resolving after unmount', async () => {
		const picker = deferred<string | null>()
		native.open.mockReturnValue(picker.promise)
		const { unmount } = pendingTest()
		unmount()
		await act(async () => picker.resolve('/test/late.wav'))
		expect(native.listen).not.toHaveBeenCalled()
		expect(transcribeCloud).not.toHaveBeenCalled()
	})
	it.each(['resolve', 'reject'] as const)('cancels on unmount and ignores a native late %s', async (completion) => {
		const { pending, unmount, onBusyChange } = pendingTest()
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledOnce())
		const id = request().requestId
		unmount()
		expect(cancelCloudTranscription).toHaveBeenCalledExactlyOnceWith(id)
		await act(async () => completion === 'resolve' ? pending.resolve(transcript) : pending.reject(new Error('secret')))
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
		expect(onBusyChange.mock.calls).toEqual([[true], [false]])
		expect(native.unlisten).toHaveBeenCalledOnce()
	})
	it('finishes acknowledgement for an already displayed result after unmount', async () => {
		const ack = deferred<void>()
		vi.mocked(acknowledgeCloudTranscription).mockReturnValue(ack.promise)
		const { unmount, pending } = pendingTest()
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledOnce())
		await act(async () => pending.resolve(transcript))
		await screen.findByLabelText('测试识别结果')
		unmount()
		await act(async () => ack.resolve(undefined))
		expect(acknowledgeCloudTranscription).toHaveBeenCalledOnce()
		expect(cancelCloudTranscription).not.toHaveBeenCalled()
	})
	it('cancels a superseded configuration, ignores its late result, and tests a fresh snapshot', async () => {
		const first = pendingTest()
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledOnce())
		const oldId = request().requestId
		const selected = { ...config, model: 'qwen-audio-3.1-asr-flash-filetrans' }
		first.rerender(<CloudAsrProviderTest config={selected} disabled={false} onBusyChange={first.onBusyChange} />)
		expect(cancelCloudTranscription).toHaveBeenCalledExactlyOnceWith(oldId)
		vi.mocked(transcribeCloud).mockResolvedValueOnce(transcript)
		clickTest()
		await screen.findByText('测试通过，已收到云端转录结果。')
		const newId = request().requestId
		expect(newId).not.toBe(oldId)
		expect(request().config).toEqual(selected)
		await act(async () => first.pending.resolve({ segments: [{ start: 0, stop: 100, text: 'obsolete text' }] }))
		expect(acknowledgeCloudTranscription).toHaveBeenCalledExactlyOnceWith(newId)
		expect((screen.getByLabelText('测试识别结果') as HTMLTextAreaElement).value).not.toContain('obsolete')
	})
	it('clears obsolete results when the parent reports unsaved edits', async () => {
		const view = render(<CloudAsrProviderTest config={config} disabled={false} />)
		clickTest()
		await screen.findByText('测试通过，已收到云端转录结果。')
		view.rerender(<CloudAsrProviderTest config={config} disabled />)
		expect(screen.queryByRole('status')).toBeNull()
		expect(screen.queryByLabelText('测试识别结果')).toBeNull()
	})
})
