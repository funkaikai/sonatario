// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { open } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import {
	acknowledgeCloudTranscription, cancelCloudTranscription, CLOUD_PROVIDERS, CLOUD_PROVIDER_LABELS, DEFAULT_CLOUD_CONFIGS,
	getCloudAsrSettings, getRecoverableCloudTasks, saveCloudAsrProvider, saveCloudAsrStorage, transcribeCloud,
	type CloudProvider, type CloudSettingsView, type TranscriptionService,
} from '~/lib/cloud-asr'
import type { Transcript } from '~/lib/transcript'
import { CloudAsrSection } from './cloud-asr'
import { CloudAsrProviderPage } from './cloud-asr-provider-page'
import { CloudStorageSection } from './cloud-storage'

const selection = vi.hoisted(() => ({ service: 'local' as TranscriptionService, setService: vi.fn() }))
vi.mock('~/lib/cloud-asr', async (original) => ({
	...await original<typeof import('~/lib/cloud-asr')>(),
	getCloudAsrSettings: vi.fn(), saveCloudAsrProvider: vi.fn(), saveCloudAsrStorage: vi.fn(),
	getRecoverableCloudTasks: vi.fn().mockResolvedValue([]),
	transcribeCloud: vi.fn(), cancelCloudTranscription: vi.fn(), acknowledgeCloudTranscription: vi.fn(),
	useCloudTranscriptionSelection: () => [selection.service, selection.setService],
}))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }))
// Radix focuses its options by scrolling them into view; jsdom has no layout API.
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
function settings(): CloudSettingsView {
	return {
		providers: CLOUD_PROVIDERS.map((provider) => ({ config: { ...DEFAULT_CLOUD_CONFIGS[provider] }, hasCredentials: provider === 'aliyun' })),
		storage: { config: null, hasCredentials: false, hasSecurityToken: false },
	}
}
function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => { resolve = done })
	return { promise, resolve }
}
beforeEach(() => {
	selection.service = 'local'
	vi.mocked(getRecoverableCloudTasks).mockResolvedValue([])
	vi.mocked(getCloudAsrSettings).mockResolvedValue(settings())
	vi.mocked(saveCloudAsrProvider).mockImplementation(async (update) => ({ ...settings(), providers: settings().providers.map((entry) => entry.config.provider === update.config.provider ? { config: update.config, hasCredentials: !update.clearCredentials } : entry) }))
	vi.mocked(saveCloudAsrStorage).mockImplementation(async (update) => ({ ...settings(), storage: { config: update.config, hasCredentials: true, hasSecurityToken: false } }))
	vi.mocked(open).mockResolvedValue(null)
	vi.mocked(transcribeCloud).mockResolvedValue({ segments: [{ start: 0, stop: 100, text: '测试识别结果。' }] })
	vi.mocked(cancelCloudTranscription).mockResolvedValue()
	vi.mocked(acknowledgeCloudTranscription).mockResolvedValue()
	vi.mocked(listen).mockResolvedValue(() => {})
})
afterEach(() => { cleanup(); vi.resetAllMocks() })
async function renderProvider(provider: CloudProvider) {
	render(<CloudAsrProviderPage provider={provider} onOpenStorage={vi.fn()} />)
	return within(await screen.findByLabelText(`${CLOUD_PROVIDER_LABELS[provider]}文件转录配置`))
}

describe('cloud transcription provider list', () => {
	it('loads once without revealing forms or starting automatic refreshes', async () => {
		const onOpenProvider = vi.fn()
		const view = render(<CloudAsrSection onOpenProvider={onOpenProvider} />)
		await screen.findByRole('button', { name: '配置阿里云百炼' })
		view.rerender(<CloudAsrSection onOpenProvider={onOpenProvider} />)
		fireEvent.focus(window)
		await act(async () => {})
		expect(getCloudAsrSettings).toHaveBeenCalledTimes(1)
		expect(screen.getByText('已配置 · 未验证连接')).toBeTruthy()
		expect(screen.getAllByText('需要设置')).toHaveLength(3)
		expect(screen.queryByLabelText('API Key')).toBeNull()
		expect(screen.queryByLabelText('临时对象存储配置')).toBeNull()
		expect(view.container.querySelector('details, summary')).toBeNull()
		expect(saveCloudAsrProvider).not.toHaveBeenCalled()
		expect(saveCloudAsrStorage).not.toHaveBeenCalled()
	})
	it('opens the matching provider from its setup or management button and identifies the selected service', async () => {
		selection.service = 'aliyun'
		const onOpenProvider = vi.fn()
		render(<CloudAsrSection onOpenProvider={onOpenProvider} />)
		const manage = await screen.findByRole('button', { name: '配置阿里云百炼' })
		expect(manage.textContent).toBe('管理')
		expect(screen.getByText('当前使用')).toBeTruthy()
		for (const provider of CLOUD_PROVIDERS) {
			const button = screen.getByRole('button', { name: `配置${CLOUD_PROVIDER_LABELS[provider]}` })
			if (provider !== 'aliyun') expect(button.textContent).toBe('设置')
			fireEvent.click(button)
			expect(onOpenProvider).toHaveBeenLastCalledWith(provider)
		}
		expect(onOpenProvider).toHaveBeenCalledTimes(4)
		expect(selection.setService).not.toHaveBeenCalled()
		expect(saveCloudAsrProvider).not.toHaveBeenCalled()
	})
	it('allows a manual retry after a failed read without exposing the native error', async () => {
		vi.mocked(getCloudAsrSettings).mockRejectedValueOnce(new Error('secret-in-native-error'))
		render(<CloudAsrSection onOpenProvider={vi.fn()} />)
		const alert = await screen.findByRole('alert')
		expect(alert.textContent).not.toContain('secret-in-native-error')
		expect(getCloudAsrSettings).toHaveBeenCalledTimes(1)
		fireEvent.click(screen.getByRole('button', { name: '重新检查' }))
		await screen.findByRole('button', { name: '配置阿里云百炼' })
		expect(getCloudAsrSettings).toHaveBeenCalledTimes(2)
		expect(screen.queryByRole('alert')).toBeNull()
	})
})

describe('cloud transcription provider configuration page', () => {
	it('saves credentials with an optional workspace and has no intent-model verification control', async () => {
		const aliyun = await renderProvider('aliyun')
		const workspace = aliyun.getByLabelText('业务空间 ID（可选）') as HTMLInputElement
		expect(workspace.placeholder).toBe('留空使用默认业务空间')
		expect(workspace.value).toBe('')
		expect(aliyun.queryByRole('button', { name: /验证意图判断/ })).toBeNull()
		expect(aliyun.queryByText(/首页转录意图判断/)).toBeNull()
		fireEvent.change(aliyun.getByLabelText('API Key'), { target: { value: 'synthetic-key' } })
		fireEvent.click(aliyun.getByRole('button', { name: '保存阿里云百炼配置' }))
		await waitFor(() => expect(saveCloudAsrProvider).toHaveBeenCalledTimes(1))
		expect(vi.mocked(saveCloudAsrProvider).mock.calls[0][0]).toMatchObject({ config: { workspaceId: '' }, secrets: { apiKey: 'synthetic-key' }, clearCredentials: false })
		await waitFor(() => expect((aliyun.getByLabelText('API Key') as HTMLInputElement).value).toBe(''))
		expect(aliyun.getByText('配置已保存，可点击“测试转录”检查实际识别流程。')).toBeTruthy()
	})
	it('switches to Qwen Filetrans while retaining saved credentials and reopens the saved model', async () => {
		const model = 'qwen-audio-3.1-asr-flash-filetrans'
		const form = await renderProvider('aliyun')
		fireEvent.keyDown(form.getByRole('combobox', { name: '模型' }), { key: 'Enter' })
		const option = await screen.findByRole('option', { name: 'Qwen-Audio 3.1 ASR' })
		fireEvent.keyDown(option, { key: 'Enter' })
		expect(form.getByText(`文件转录 · ${model}`)).toBeTruthy()
		expect(form.getByRole('link', { name: '官方文档' }).getAttribute('href')).toContain('qwen-audio-asr-filetrans-http-api')
		fireEvent.click(form.getByRole('button', { name: '保存阿里云百炼配置' }))
		await waitFor(() => expect(saveCloudAsrProvider).toHaveBeenCalledTimes(1))
		expect(vi.mocked(saveCloudAsrProvider).mock.calls[0][0]).toMatchObject({ config: { model, region: 'cn-beijing' }, secrets: {}, clearCredentials: false })
		const configured = await vi.mocked(saveCloudAsrProvider).mock.results[0].value
		cleanup()
		vi.mocked(getCloudAsrSettings).mockResolvedValue(configured)
		const reopened = await renderProvider('aliyun')
		expect(reopened.getByRole('combobox', { name: '模型' }).textContent).toContain('Qwen-Audio 3.1 ASR')
		expect(reopened.getByLabelText('API Key').getAttribute('placeholder')).toBe('已保存，留空保留')
	})
	it('keeps existing credentials when blank and clears typed keys after a successful explicit save', async () => {
		const aliyun = await renderProvider('aliyun')
		fireEvent.click(aliyun.getByRole('button', { name: '保存阿里云百炼配置' }))
		await waitFor(() => expect(saveCloudAsrProvider).toHaveBeenCalledTimes(1))
		expect(vi.mocked(saveCloudAsrProvider).mock.calls[0][0].secrets).toEqual({})
		await waitFor(() => expect(aliyun.getByRole('button', { name: '保存阿里云百炼配置' }).hasAttribute('disabled')).toBe(false))
		fireEvent.change(aliyun.getByLabelText('API Key'), { target: { value: 'synthetic-key-only' } })
		fireEvent.click(aliyun.getByRole('button', { name: '保存阿里云百炼配置' }))
		await waitFor(() => expect((aliyun.getByLabelText('API Key') as HTMLInputElement).value).toBe(''))
		expect(vi.mocked(saveCloudAsrProvider).mock.calls[1][0].secrets).toEqual({ apiKey: 'synthetic-key-only' })
		expect(aliyun.getByLabelText('API Key').getAttribute('type')).toBe('password')
		expect(aliyun.getByLabelText('API Key').getAttribute('placeholder')).toBe('已保存，留空保留')
		expect(screen.queryByText('synthetic-key-only')).toBeNull()
	})
	it.each([
		['volcengine', ['API Key'], ['App ID', 'Access Token']],
		['tencent', ['SecretId', 'SecretKey'], ['API Key']],
		['iflytek', ['App ID', 'API Key', 'API Secret'], ['SecretId']],
	] as Array<[CloudProvider, string[], string[]]>)('shows only the credential fields required by %s', async (provider, present, absent) => {
		const current = await renderProvider(provider)
		for (const label of present) expect(current.getByLabelText(label)).toBeTruthy()
		for (const label of absent) expect(current.queryByLabelText(label)).toBeNull()
	})
	it('requires a second explicit action before clearing saved credentials', async () => {
		const aliyun = await renderProvider('aliyun')
		fireEvent.change(aliyun.getByLabelText('业务空间 ID（可选）'), { target: { value: 'unsaved-space' } })
		fireEvent.click(aliyun.getByRole('button', { name: '清除阿里云百炼凭据' }))
		expect(saveCloudAsrProvider).not.toHaveBeenCalled()
		fireEvent.click(aliyun.getByRole('button', { name: '确认清除凭据' }))
		await waitFor(() => expect(saveCloudAsrProvider).toHaveBeenCalledTimes(1))
		expect(vi.mocked(saveCloudAsrProvider).mock.calls[0][0]).toMatchObject({ secrets: {}, clearCredentials: true })
		expect(vi.mocked(saveCloudAsrProvider).mock.calls[0][0].config.workspaceId).toBe('')
	})
	it('keeps typed input after a failed save and does not expose raw native errors or refresh automatically', async () => {
		vi.mocked(saveCloudAsrProvider).mockRejectedValue(new Error('secret-in-native-error'))
		const aliyun = await renderProvider('aliyun')
		fireEvent.change(aliyun.getByLabelText('API Key'), { target: { value: 'synthetic-key-only' } })
		fireEvent.click(aliyun.getByRole('button', { name: '保存阿里云百炼配置' }))
		const alert = await screen.findByRole('alert')
		expect(alert.textContent).not.toContain('secret-in-native-error')
		expect(getCloudAsrSettings).toHaveBeenCalledTimes(1)
		expect(aliyun.getByRole('button', { name: '保存阿里云百炼配置' }).hasAttribute('disabled')).toBe(false)
		expect((aliyun.getByLabelText('API Key') as HTMLInputElement).value).toBe('synthetic-key-only')
	})
	it.each([
		['aliyun', { apiKey: 'sk-a…1234' }, ['API Key']],
		['volcengine', { apiKey: 'volc…5678' }, ['API Key']],
		['tencent', { secretId: 'AKID…1234', secretKey: 'abcd…5678' }, ['SecretId', 'SecretKey']],
		['iflytek', { apiKey: 'abcd…1234', apiSecret: 'efgh…5678' }, ['API Key', 'API Secret']],
	] as const)('shows saved %s hints while a blank save sends no masked credentials', async (provider, hints, labels) => {
		const configured = settings()
		const entry = configured.providers.find((value) => value.config.provider === provider)!
		entry.hasCredentials = true; entry.credentialHints = hints
		vi.mocked(getCloudAsrSettings).mockResolvedValue(configured)
		vi.mocked(saveCloudAsrProvider).mockResolvedValue(configured)
		const form = await renderProvider(provider)
		for (const [index, hint] of Object.values(hints).entries()) {
			const input = form.getByLabelText(labels[index]) as HTMLInputElement
			expect(input.placeholder).toBe(hint)
			expect(input.value).toBe('')
			expect(input.type).toBe('password')
		}
		fireEvent.click(form.getByRole('button', { name: `保存${CLOUD_PROVIDER_LABELS[provider]}配置` }))
		await waitFor(() => expect(saveCloudAsrProvider).toHaveBeenCalledTimes(1))
		expect(vi.mocked(saveCloudAsrProvider).mock.calls[0][0].secrets).toEqual({})
	})
	it('replaces the saved hint after saving a new key and removes it after explicit clearing', async () => {
		const configured = settings()
		configured.providers[0].credentialHints = { apiKey: 'old-…1234' }
		vi.mocked(getCloudAsrSettings).mockResolvedValue(configured)
		vi.mocked(saveCloudAsrProvider).mockImplementation(async (update) => ({
			...configured, providers: configured.providers.map((entry) => entry.config.provider === 'aliyun'
				? { ...entry, hasCredentials: !update.clearCredentials, credentialHints: update.clearCredentials ? {} : { apiKey: 'new-…5678' } } : entry),
		}))
		const form = await renderProvider('aliyun')
		const input = form.getByLabelText('API Key') as HTMLInputElement
		expect(input.placeholder).toBe('old-…1234')
		fireEvent.change(input, { target: { value: 'new-synthetic-key-5678' } })
		fireEvent.click(form.getByRole('button', { name: '保存阿里云百炼配置' }))
		await waitFor(() => expect(input.placeholder).toBe('new-…5678'))
		expect(input.value).toBe('')
		expect(vi.mocked(saveCloudAsrProvider).mock.calls[0][0].secrets).toEqual({ apiKey: 'new-synthetic-key-5678' })
		fireEvent.click(form.getByRole('button', { name: '清除阿里云百炼凭据' }))
		fireEvent.click(form.getByRole('button', { name: '确认清除凭据' }))
		await waitFor(() => expect(input.placeholder).toBe('填写 API Key'))
	})
})

describe('cloud provider manual transcription test integration', () => {
	it.each(CLOUD_PROVIDERS)('runs %s only after explicit selection with its saved config', async (provider) => {
		const configured = settings()
		configured.providers.forEach((entry) => { entry.hasCredentials = true })
		vi.mocked(getCloudAsrSettings).mockResolvedValue(configured)
		vi.mocked(open).mockResolvedValue('/test/short-audio.wav')
		const form = await renderProvider(provider)
		const button = form.getByRole('button', { name: '测试转录' })
		expect(button.hasAttribute('disabled')).toBe(false)
		expect(open).not.toHaveBeenCalled()
		expect(transcribeCloud).not.toHaveBeenCalled()
		fireEvent.click(button)
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledTimes(1))
		expect(vi.mocked(transcribeCloud).mock.calls[0][0]).toEqual({
			requestId: expect.stringMatching(/^cloud-[0-9a-f-]{36}$/),
			path: '/test/short-audio.wav', config: configured.providers.find((entry) => entry.config.provider === provider)!.config,
		})
		await form.findByText('测试识别结果。')
		await waitFor(() => expect(acknowledgeCloudTranscription).toHaveBeenCalledTimes(1))
		expect(saveCloudAsrProvider).not.toHaveBeenCalled()
		expect(selection.setService).not.toHaveBeenCalled()
	})
	it('requires saving new credentials before testing an unconfigured provider', async () => {
		const form = await renderProvider('iflytek')
		const test = form.getByRole('button', { name: '测试转录' })
		expect(test.hasAttribute('disabled')).toBe(true)
		expect(form.getByText('请先填写并保存凭据，再进行测试转录。')).toBeTruthy()
		fireEvent.change(form.getByLabelText('App ID'), { target: { value: 'test-app-id' } })
		fireEvent.change(form.getByLabelText('API Key'), { target: { value: 'synthetic-test-key' } })
		fireEvent.change(form.getByLabelText('API Secret'), { target: { value: 'synthetic-test-secret' } })
		expect(test.hasAttribute('disabled')).toBe(true)
		fireEvent.click(test)
		expect(open).not.toHaveBeenCalled()
		expect(transcribeCloud).not.toHaveBeenCalled()
		fireEvent.click(form.getByRole('button', { name: '保存讯飞配置' }))
		await waitFor(() => expect(form.getByRole('button', { name: '测试转录' }).hasAttribute('disabled')).toBe(false))
		expect(form.queryByText('请先填写并保存凭据，再进行测试转录。')).toBeNull()
		expect(open).not.toHaveBeenCalled()
	})
	it('requires saving changed config and keys but ignores surrounding config whitespace', async () => {
		const form = await renderProvider('aliyun')
		fireEvent.change(form.getByLabelText('地域'), { target: { value: ' cn-beijing ' } })
		expect(form.getByRole('button', { name: '测试转录' }).hasAttribute('disabled')).toBe(false)
		fireEvent.change(form.getByLabelText('业务空间 ID（可选）'), { target: { value: 'test-workspace' } })
		expect(form.getByRole('button', { name: '测试转录' }).hasAttribute('disabled')).toBe(true)
		expect(form.getByText('配置或凭据有未保存的修改，请先保存后再测试。')).toBeTruthy()
		fireEvent.click(form.getByRole('button', { name: '保存阿里云百炼配置' }))
		await waitFor(() => expect(form.getByRole('button', { name: '测试转录' }).hasAttribute('disabled')).toBe(false))
		fireEvent.change(form.getByLabelText('API Key'), { target: { value: 'replacement-synthetic-key' } })
		expect(form.getByRole('button', { name: '测试转录' }).hasAttribute('disabled')).toBe(true)
		fireEvent.click(form.getByRole('button', { name: '保存阿里云百炼配置' }))
		await waitFor(() => expect(form.getByRole('button', { name: '测试转录' }).hasAttribute('disabled')).toBe(false))
		expect((form.getByLabelText('API Key') as HTMLInputElement).value).toBe('')
		expect(open).not.toHaveBeenCalled()
		expect(transcribeCloud).not.toHaveBeenCalled()
	})
	it('locks config, credentials and destructive actions while a manual test is active', async () => {
		const transcription = deferred<Transcript>()
		vi.mocked(open).mockResolvedValue('/test/short-audio.wav')
		vi.mocked(transcribeCloud).mockReturnValue(transcription.promise)
		const form = await renderProvider('aliyun')
		fireEvent.click(form.getByRole('button', { name: '清除阿里云百炼凭据' }))
		fireEvent.click(form.getByRole('button', { name: '测试转录' }))
		await waitFor(() => expect(transcribeCloud).toHaveBeenCalledTimes(1))
		for (const label of ['API Key', '地域', '业务空间 ID（可选）']) {
			expect(form.getByLabelText(label).hasAttribute('disabled')).toBe(true)
		}
		expect(form.getByRole('combobox', { name: '模型' }).hasAttribute('disabled')).toBe(true)
		for (const name of ['保存阿里云百炼配置', '确认清除凭据', '保留']) {
			expect(form.getByRole('button', { name }).hasAttribute('disabled')).toBe(true)
			fireEvent.click(form.getByRole('button', { name }))
		}
		expect(saveCloudAsrProvider).not.toHaveBeenCalled()
		await act(async () => { transcription.resolve({ segments: [{ start: 0, stop: 100, text: '识别已完成。' }] }); await transcription.promise })
		await waitFor(() => expect(form.getByLabelText('API Key').hasAttribute('disabled')).toBe(false))
	})
	it('removes a previous test result when saving replacement credentials with the same config', async () => {
		vi.mocked(open).mockResolvedValue('/test/short-audio.wav')
		const form = await renderProvider('aliyun')
		fireEvent.click(form.getByRole('button', { name: '测试转录' }))
		await form.findByText('测试识别结果。')
		await waitFor(() => expect(form.getByLabelText('API Key').hasAttribute('disabled')).toBe(false))
		fireEvent.change(form.getByLabelText('API Key'), { target: { value: 'replacement-synthetic-key' } })
		fireEvent.click(form.getByRole('button', { name: '保存阿里云百炼配置' }))
		await waitFor(() => expect(form.getByRole('button', { name: '测试转录' }).hasAttribute('disabled')).toBe(false))
		expect(form.queryByText('测试识别结果。')).toBeNull()
		expect(transcribeCloud).toHaveBeenCalledTimes(1)
	})
})

describe('independent cloud storage settings', () => {
	it('saves private storage configuration without silently creating lifecycle rules', async () => {
		render(<CloudStorageSection />)
		const storage = within(await screen.findByLabelText('临时对象存储配置'))
		expect(screen.queryByLabelText('阿里云百炼文件转录配置')).toBeNull()
		fireEvent.change(storage.getByLabelText('Bucket 名称'), { target: { value: 'test-private-bucket' } })
		fireEvent.change(storage.getByLabelText('Access Key ID'), { target: { value: 'test-access-key' } })
		fireEvent.change(storage.getByLabelText('Access Key Secret'), { target: { value: 'test-access-secret' } })
		fireEvent.click(storage.getByRole('button', { name: '保存存储配置' }))
		await waitFor(() => expect(saveCloudAsrStorage).toHaveBeenCalledTimes(1))
		expect(vi.mocked(saveCloudAsrStorage).mock.calls[0][0]).toMatchObject({ config: { kind: 'oss', prefix: 'vibe-cloud-asr/', endpoint: 'https://oss-cn-hangzhou.aliyuncs.com' }, secrets: { accessKeyId: 'test-access-key', accessKeySecret: 'test-access-secret' } })
		await waitFor(() => expect((storage.getByLabelText('Access Key Secret') as HTMLInputElement).value).toBe(''))
		expect(storage.getByText(/2 天自动删除/).textContent).toContain('不会自动创建规则')
	})
	it('preserves saved credentials on an empty save and only clears an existing token explicitly', async () => {
		const configured = settings()
		configured.storage = {
			config: { kind: 'oss', region: 'cn-beijing', endpoint: 'https://oss-cn-beijing.aliyuncs.com', bucket: 'test-private-bucket', prefix: 'vibe-cloud-asr/' },
			hasCredentials: true, hasSecurityToken: true,
			credentialHints: { accessKeyId: 'LTAI…1234', accessKeySecret: 'abcd…5678', securityToken: 'CAIS…9012' },
		}
		vi.mocked(getCloudAsrSettings).mockResolvedValue(configured)
		vi.mocked(saveCloudAsrStorage).mockImplementation(async (update) => ({ ...configured, storage: {
			...configured.storage, hasSecurityToken: !update.clearSecurityToken,
			credentialHints: { ...configured.storage.credentialHints, securityToken: update.clearSecurityToken ? undefined : 'CAIS…9012' },
		} }))
		render(<CloudStorageSection />)
		const storage = within(await screen.findByLabelText('临时对象存储配置'))
		for (const [label, hint] of [['Access Key ID', 'LTAI…1234'], ['Access Key Secret', 'abcd…5678'], ['Security Token（可选）', 'CAIS…9012']]) {
			const input = storage.getByLabelText(label) as HTMLInputElement
			expect(input.placeholder).toBe(hint)
			expect(input.value).toBe('')
		}
		fireEvent.click(storage.getByRole('button', { name: '保存存储配置' }))
		await waitFor(() => expect(saveCloudAsrStorage).toHaveBeenCalledTimes(1))
		expect(vi.mocked(saveCloudAsrStorage).mock.calls[0][0]).toMatchObject({ secrets: {}, clearCredentials: false, clearSecurityToken: false })
		await waitFor(() => expect(storage.getByRole('button', { name: '清除 Security Token' }).hasAttribute('disabled')).toBe(false))
		fireEvent.click(storage.getByRole('button', { name: '清除 Security Token' }))
		expect(saveCloudAsrStorage).toHaveBeenCalledTimes(1)
		fireEvent.click(storage.getByRole('button', { name: '确认清除' }))
		await waitFor(() => expect(saveCloudAsrStorage).toHaveBeenCalledTimes(2))
		expect(vi.mocked(saveCloudAsrStorage).mock.calls[1][0]).toMatchObject({ config: configured.storage.config, secrets: {}, clearCredentials: false, clearSecurityToken: true })
		await waitFor(() => expect((storage.getByLabelText('Security Token（可选）') as HTMLInputElement).placeholder).toBe('填写 Security Token（可选）'))
		expect((storage.getByLabelText('Access Key ID') as HTMLInputElement).placeholder).toBe('LTAI…1234')
	})
})
