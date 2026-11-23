// Browser demonstration only: retain presence flags and masked hints, never persist keys or send audio to a cloud service.
import {
	CLOUD_PROVIDERS, DEFAULT_CLOUD_CONFIGS, type CloudProvider, type CloudProviderUpdate, type CloudSettingsView,
	type CloudStorageUpdate, type CloudTranscribeOptions,
} from '~/lib/cloud-asr'
import type { CommandHandlerMap } from '../types'

function emptySettings(): CloudSettingsView {
	return { providers: CLOUD_PROVIDERS.map((provider) => ({ config: { ...DEFAULT_CLOUD_CONFIGS[provider] }, hasCredentials: false, credentialHints: {} })),
		storage: { config: null, hasCredentials: false, hasSecurityToken: false, credentialHints: {} } }
}
let settings = emptySettings()
const tasks = new Map<string, { timer: ReturnType<typeof setTimeout>; reject: (error: unknown) => void }>()
const secretNames: Record<CloudProvider, Array<'apiKey' | 'apiSecret' | 'secretId' | 'secretKey'>> = {
	aliyun: ['apiKey'], volcengine: ['apiKey'], tencent: ['secretId', 'secretKey'], iflytek: ['apiKey', 'apiSecret'],
}
const copy = () => structuredClone(settings)
const error = (code: string, message: string) => ({ code, message })

function credentialHint(value: string) {
	const characters = Array.from(value)
	if (characters.length < 8) return '••••••••'
	const visible = characters.length >= 16 ? 4 : 2
	return `${characters.slice(0, visible).join('')}…${characters.slice(-visible).join('')}`
}

/** Only the test harness calls reset; the app does not persist simulated credentials. */
export function resetCloudAsrMock() {
	for (const task of tasks.values()) { clearTimeout(task.timer); task.reject(error('cancelled', '演示任务已取消。')) }
	tasks.clear()
	settings = emptySettings()
}

export const cloudAsrHandlers: CommandHandlerMap = {
	cloud_asr_settings: () => copy(),
	cloud_asr_save_provider: (args) => {
		const update = args.update as CloudProviderUpdate
		const provider = update?.config?.provider
		if (!CLOUD_PROVIDERS.includes(provider) || !update.config.model.trim()) throw error('cloud_config', '请填写有效的服务配置。')
		const old = settings.providers.find((entry) => entry.config.provider === provider)!
		const provided = secretNames[provider].filter((key) => update.secrets?.[key])
		if (!update.clearCredentials && provided.length > 0 && provided.length !== secretNames[provider].length && !old.hasCredentials) {
			throw error('cloud_credentials', '请完整填写首次使用的凭据。')
		}
		old.config = { ...update.config }
		old.hasCredentials = update.clearCredentials ? false : old.hasCredentials || provided.length === secretNames[provider].length
		old.credentialHints = update.clearCredentials ? {} : { ...old.credentialHints }
		if (!update.clearCredentials) {
			for (const key of provided) old.credentialHints[key] = credentialHint(update.secrets![key]!)
		}
		return copy()
	},
	cloud_asr_save_storage: (args) => {
		const update = args.update as CloudStorageUpdate
		if (!update.config) { settings.storage = { config: null, hasCredentials: false, hasSecurityToken: false, credentialHints: {} }; return copy() }
		const host = update.config.kind === 'oss' ? `oss-${update.config.region}.aliyuncs.com` : `tos-${update.config.region}.volces.com`
		if (update.config.endpoint !== `https://${host}` || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(update.config.bucket)) {
			throw error('cloud_storage_config', '请填写官方 HTTPS 存储 Endpoint 和有效桶名。')
		}
		const old = settings.storage
		const replaced = old.config && (old.config.kind !== update.config.kind || old.config.endpoint !== update.config.endpoint || old.config.bucket !== update.config.bucket || old.config.region !== update.config.region)
		const credentialHints: NonNullable<CloudSettingsView['storage']['credentialHints']> = update.clearCredentials || replaced ? {} : { ...old.credentialHints }
		if (!update.clearCredentials) {
			for (const key of ['accessKeyId', 'accessKeySecret', 'securityToken'] as const) {
				if (update.secrets?.[key]) credentialHints[key] = credentialHint(update.secrets[key])
			}
			if (update.clearSecurityToken) delete credentialHints.securityToken
		}
		settings.storage = {
			config: { ...update.config },
			hasCredentials: !update.clearCredentials && ((!replaced && old.hasCredentials) || Boolean(update.secrets?.accessKeyId && update.secrets?.accessKeySecret)),
			hasSecurityToken: !update.clearCredentials && !update.clearSecurityToken && ((!replaced && old.hasSecurityToken) || Boolean(update.secrets?.securityToken)),
			credentialHints,
		}
		return copy()
	},
	cloud_asr_transcribe: (args) => {
		const options = args.options as CloudTranscribeOptions
		const entry = settings.providers.find((value) => value.config.provider === options?.config?.provider)
		if (!entry?.hasCredentials) throw error('cloud_credentials', '请先在设置中保存所选云服务的凭据。')
		if ((entry.config.provider === 'aliyun' || entry.config.provider === 'volcengine') && !settings.storage.hasCredentials) {
			throw error('cloud_storage_config', '请先配置临时音频对象存储。')
		}
		if (!/^[a-zA-Z0-9_-]{1,128}$/.test(options.requestId) || tasks.has(options.requestId)) throw error('cloud_task', '任务标识无效或正在使用。')
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				tasks.delete(options.requestId)
				resolve({ segments: [{ start: 0, stop: 500, text: '这是浏览器演示的文件转录结果，没有上传音频或调用云服务。' }] })
			}, 250)
			tasks.set(options.requestId, { timer, reject })
		})
	},
	cloud_asr_cancel: (args) => {
		const id = String(args.requestId)
		const task = tasks.get(id)
		if (task) { clearTimeout(task.timer); tasks.delete(id); task.reject(error('cancelled', '云转录已取消；已受理的云端任务可能继续处理并计费。')) }
	},
	cloud_asr_recoverable_tasks: () => [],
	cloud_asr_resume: () => { throw error('cloud_task_missing', '浏览器演示没有可恢复的云端任务。') },
	cloud_asr_acknowledge: () => {},
}
