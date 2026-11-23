// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CLOUD_CONFIGS, type CloudProvider, type CloudProviderSecrets, type CloudSettingsView, type CloudStorageConfig, type CloudStorageUpdate } from '~/lib/cloud-asr'
import { cloudAsrHandlers, resetCloudAsrMock } from './cloud-asr'

beforeEach(() => {
	vi.useFakeTimers(); resetCloudAsrMock()
	mockIPC((command, args) => cloudAsrHandlers[command]?.(args as Record<string, unknown>))
})
afterEach(() => { resetCloudAsrMock(); clearMocks(); vi.useRealTimers() })
const save = (provider: 'iflytek' | 'aliyun' = 'iflytek') => invoke<CloudSettingsView>('cloud_asr_save_provider', {
	update: { config: { ...DEFAULT_CLOUD_CONFIGS[provider], appId: provider === 'iflytek' ? 'test-app' : '' }, secrets: { apiKey: 'mock-sensitive-key', apiSecret: 'mock-sensitive-secret' } },
})
const storageConfig: CloudStorageConfig = { kind: 'oss', region: 'cn-hangzhou', endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', bucket: 'mock-private-bucket', prefix: 'vibe-cloud-asr/' }
const saveStorage = (update: Omit<CloudStorageUpdate, 'config'> & { config?: CloudStorageConfig | null }) => invoke<CloudSettingsView>('cloud_asr_save_storage', {
	update: { config: storageConfig, ...update },
})

describe('browser cloud ASR simulation boundary', () => {
	it('returns configuration flags while never returning submitted provider or storage secrets', async () => {
		const value = await save()
		expect(value.providers.find((provider) => provider.config.provider === 'iflytek')?.hasCredentials).toBe(true)
		expect(JSON.stringify(value)).not.toContain('mock-sensitive')
		const updated = await invoke<CloudSettingsView>('cloud_asr_save_storage', { update: {
			config: { kind: 'oss', region: 'cn-hangzhou', endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', bucket: 'mock-private-bucket', prefix: 'vibe-cloud-asr/' },
			secrets: { accessKeyId: 'mock-sensitive-access', accessKeySecret: 'mock-sensitive-secret' },
		} })
		expect(updated.storage.hasCredentials).toBe(true)
		expect(JSON.stringify(updated)).not.toContain('mock-sensitive')
	})
	it('refuses an unconfigured provider and refuses URL-based providers without storage', async () => {
		const options = { requestId: 'test-missing', path: '/audio.wav', config: DEFAULT_CLOUD_CONFIGS.iflytek }
		await expect(invoke('cloud_asr_transcribe', { options })).rejects.toMatchObject({ code: 'cloud_credentials' })
		await save('aliyun')
		await expect(invoke('cloud_asr_transcribe', { options: { ...options, config: DEFAULT_CLOUD_CONFIGS.aliyun } })).rejects.toMatchObject({ code: 'cloud_storage_config' })
	})
	it('returns a complete demonstrator transcript and isolates cancel to the named task', async () => {
		await save()
		const first = invoke('cloud_asr_transcribe', { options: { requestId: 'test-first', path: '/audio.wav', config: DEFAULT_CLOUD_CONFIGS.iflytek } })
		const cancelled = expect(first).rejects.toMatchObject({ code: 'cancelled' })
		const second = invoke<{ segments: Array<{ text: string }> }>('cloud_asr_transcribe', { options: { requestId: 'test-second', path: '/audio.wav', config: DEFAULT_CLOUD_CONFIGS.iflytek } })
		await invoke('cloud_asr_cancel', { requestId: 'test-first' })
		await cancelled
		await vi.advanceTimersByTimeAsync(300)
		expect((await second).segments[0].text).toContain('没有上传音频或调用云服务')
		await expect(invoke('cloud_asr_acknowledge', { requestId: 'test-second' })).resolves.toBeUndefined()
	})
	it('preserves saved credential flags when inputs are blank and clears only by explicit command', async () => {
		await save()
		const update = { config: DEFAULT_CLOUD_CONFIGS.iflytek, secrets: {} }
		const preserved = await invoke<CloudSettingsView>('cloud_asr_save_provider', { update })
		expect(preserved.providers.find((value) => value.config.provider === 'iflytek')?.hasCredentials).toBe(true)
		const cleared = await invoke<CloudSettingsView>('cloud_asr_save_provider', { update: { ...update, clearCredentials: true } })
		expect(cleared.providers.find((value) => value.config.provider === 'iflytek')?.hasCredentials).toBe(false)
	})
})

describe('masked cloud credential hints', () => {
	it.each([
		['aliyun', { apiKey: 'key-start-sensitive-end-7890' }, { apiKey: 'key-…7890' }],
		['volcengine', { apiKey: 'volc-start-sensitive-end-1234' }, { apiKey: 'volc…1234' }],
		['tencent', { secretId: 'AKID-start-sensitive-end-5678', secretKey: 'secret-sensitive-end-9012' }, { secretId: 'AKID…5678', secretKey: 'secr…9012' }],
		['iflytek', { apiKey: 'ifly-start-sensitive-end-3456', apiSecret: 'asr-sensitive-end-7890' }, { apiKey: 'ifly…3456', apiSecret: 'asr-…7890' }],
	] as Array<[CloudProvider, CloudProviderSecrets, CloudProviderSecrets]>)('reads back only applicable masked hints for %s', async (provider, secrets, hints) => {
		const saved = await invoke<CloudSettingsView>('cloud_asr_save_provider', { update: {
			config: { ...DEFAULT_CLOUD_CONFIGS[provider], appId: provider === 'iflytek' ? 'test-app' : '' },
			secrets: { ...secrets, ...(provider === 'aliyun' ? { secretId: 'unrelated-secret-ignored' } : {}) },
		} })
		const view = saved.providers.find((entry) => entry.config.provider === provider)!
		expect(view.credentialHints).toEqual(hints)
		expect(view.hasCredentials).toBe(true)
		const read = await invoke<CloudSettingsView>('cloud_asr_settings')
		expect(read.providers.find((entry) => entry.config.provider === provider)?.credentialHints).toEqual(hints)
		for (const fullSecret of Object.values(secrets)) expect(JSON.stringify(read)).not.toContain(fullSecret)
		expect(JSON.stringify(read)).not.toContain('unrelated-secret-ignored')
	})
	it('preserves blank provider inputs, updates one hint independently, and clears explicitly', async () => {
		const config = DEFAULT_CLOUD_CONFIGS.tencent
		await invoke('cloud_asr_save_provider', { update: { config, secrets: { secretId: 'AKID-sensitive-original', secretKey: 'secret-sensitive-keep' } } })
		const update = { config, secrets: { secretId: 'new-id-sensitive-5678', secretKey: '' } }
		const changed = await invoke<CloudSettingsView>('cloud_asr_save_provider', { update })
		expect(changed.providers.find((entry) => entry.config.provider === 'tencent')?.credentialHints).toEqual({ secretId: 'new-…5678', secretKey: 'secr…keep' })
		const blank = await invoke<CloudSettingsView>('cloud_asr_save_provider', { update: { config, secrets: {} } })
		expect(blank).toEqual(changed)
		const cleared = await invoke<CloudSettingsView>('cloud_asr_save_provider', { update: { ...update, clearCredentials: true } })
		expect(cleared.providers.find((entry) => entry.config.provider === 'tencent')).toMatchObject({ hasCredentials: false, credentialHints: {} })
	})
	it.each([
		['1234567', '••••••••'], ['12345678', '12…78'], ['123456789012345', '12…45'],
		['1234567890123456', '1234…3456'], ['😀甲乙丙丁戊己庚', '😀甲…己庚'],
	])('masks short and Unicode credentials without returning the full value', async (secret, expected) => {
		const result = await invoke<CloudSettingsView>('cloud_asr_save_provider', { update: { config: DEFAULT_CLOUD_CONFIGS.aliyun, secrets: { apiKey: secret } } })
		expect(result.providers[0].credentialHints).toEqual({ apiKey: expected })
		expect(JSON.stringify(result)).not.toContain(secret)
	})
	it('preserves saved storage hints and replaces only the provided credential', async () => {
		const value = await saveStorage({ secrets: { accessKeyId: 'AKID-sensitive-1234', accessKeySecret: 'storage-sensitive-5678', securityToken: 'token-sensitive-9012' } })
		expect(value.storage.credentialHints).toEqual({ accessKeyId: 'AKID…1234', accessKeySecret: 'stor…5678', securityToken: 'toke…9012' })
		const blank = await saveStorage({ secrets: {} })
		expect(blank).toEqual(value)
		const replaced = await saveStorage({ secrets: { accessKeySecret: 'updated-sensitive-3456' } })
		expect(replaced.storage.credentialHints).toEqual({ accessKeyId: 'AKID…1234', accessKeySecret: 'upda…3456', securityToken: 'toke…9012' })
		expect(replaced.storage.hasCredentials).toBe(true)
		const read = await invoke<CloudSettingsView>('cloud_asr_settings')
		expect(read).toEqual(replaced)
		for (const fullSecret of ['AKID-sensitive-1234', 'storage-sensitive-5678', 'token-sensitive-9012', 'updated-sensitive-3456']) expect(JSON.stringify(read)).not.toContain(fullSecret)
	})
	it('clears the token independently and then clears all storage hints explicitly', async () => {
		await saveStorage({ secrets: { accessKeyId: 'AKID-sensitive-1234', accessKeySecret: 'storage-sensitive-5678', securityToken: 'token-sensitive-9012' } })
		const clearedToken = await saveStorage({ clearSecurityToken: true, secrets: { securityToken: 'ignored-token-sensitive-3456' } })
		expect(clearedToken.storage).toMatchObject({ hasCredentials: true, hasSecurityToken: false, credentialHints: { accessKeyId: 'AKID…1234', accessKeySecret: 'stor…5678' } })
		expect(clearedToken.storage.credentialHints).not.toHaveProperty('securityToken')
		const cleared = await saveStorage({ clearCredentials: true })
		expect(cleared.storage).toMatchObject({ hasCredentials: false, hasSecurityToken: false, credentialHints: {} })
	})
	it('forgets all previous storage hints after changing targets or removing the configuration', async () => {
		await saveStorage({ secrets: { accessKeyId: 'AKID-sensitive-1234', accessKeySecret: 'storage-sensitive-5678', securityToken: 'token-sensitive-9012' } })
		const changed = await saveStorage({ config: { ...storageConfig, bucket: 'different-private-bucket' }, secrets: {} })
		expect(changed.storage).toMatchObject({ hasCredentials: false, hasSecurityToken: false, credentialHints: {} })
		await saveStorage({ secrets: { accessKeyId: 'new-access-sensitive-3456', accessKeySecret: 'new-secret-sensitive-7890' } })
		const removed = await saveStorage({ config: null })
		expect(removed.storage).toEqual({ config: null, hasCredentials: false, hasSecurityToken: false, credentialHints: {} })
	})
})
