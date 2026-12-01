import { invoke } from '@tauri-apps/api/core'
import { usePersisted } from './config-store'
import type { Transcript } from './transcript'

export const CLOUD_PROVIDERS = ['aliyun', 'volcengine', 'tencent', 'iflytek'] as const
export type CloudProvider = typeof CLOUD_PROVIDERS[number]
export type TranscriptionService = 'local' | CloudProvider
export const CLOUD_PROVIDER_LABELS: Record<CloudProvider, string> = {
	aliyun: '阿里云百炼', volcengine: '火山引擎豆包', tencent: '腾讯云', iflytek: '讯飞',
}

export interface CloudProviderConfig {
	provider: CloudProvider
	model: string
	region: string
	workspaceId: string
	appId: string
	resourceId: string
}

export const DEFAULT_CLOUD_CONFIGS: Record<CloudProvider, CloudProviderConfig> = {
	aliyun: { provider: 'aliyun', model: 'paraformer-v2', region: 'cn-beijing', workspaceId: '', appId: '', resourceId: '' },
	volcengine: { provider: 'volcengine', model: 'bigmodel', region: '', workspaceId: '', appId: '', resourceId: 'volc.seedasr.auc' },
	tencent: { provider: 'tencent', model: '16k_zh_en_2.0', region: '', workspaceId: '', appId: '', resourceId: '' },
	iflytek: { provider: 'iflytek', model: 'autodialect', region: '', workspaceId: '', appId: '', resourceId: '' },
}

export interface CloudProviderSecrets { apiKey?: string; secretId?: string; secretKey?: string; apiSecret?: string }
export interface CloudProviderView {
	config: CloudProviderConfig
	hasCredentials: boolean
	/** Native-generated display hints only; never use these as credential updates. */
	credentialHints?: Partial<Record<keyof CloudProviderSecrets, string>>
}
export interface CloudStorageConfig { kind: 'oss' | 'tos'; region: string; endpoint: string; bucket: string; prefix: string }
export interface CloudStorageSecrets { accessKeyId?: string; accessKeySecret?: string; securityToken?: string }
export interface CloudStorageView {
	config: CloudStorageConfig | null
	hasCredentials: boolean
	hasSecurityToken: boolean
	credentialHints?: Partial<Record<keyof CloudStorageSecrets, string>>
}
export interface CloudSettingsView { providers: CloudProviderView[]; storage: CloudStorageView }
export interface CloudProviderUpdate { config: CloudProviderConfig; secrets?: CloudProviderSecrets; clearCredentials?: boolean }
export interface CloudStorageUpdate {
	config: CloudStorageConfig | null
	secrets?: CloudStorageSecrets
	clearCredentials?: boolean
	clearSecurityToken?: boolean
}
export interface CloudTranscribeOptions { requestId: string; path: string; config: CloudProviderConfig }
export const CLOUD_STAGE_LABELS = {
	preparing: '正在准备音频', uploading: '正在上传音频', submitting: '正在提交云端任务',
	queued: '云端任务排队中', processing: '云端正在转录', downloading: '正在读取转录结果', fetching: '正在读取转录结果',
	recognizing: '云端正在转录', completed: '云转录已完成', finalizing: '正在整理转录结果', cleanup: '正在清理临时音频',
} as const
export interface CloudProgress { requestId: string; provider: CloudProvider; stage: string; progress: number | null }
export interface RecoverableCloudTask { requestId: string; config: CloudProviderConfig; createdAt: number }

export function isCloudProvider(value: unknown): value is CloudProvider {
	return CLOUD_PROVIDERS.includes(value as CloudProvider)
}

/** 普通偏好只保存引擎选择；凭据与各服务配置由本机命令管理。 */
export function useCloudTranscriptionSelection(): [TranscriptionService, (service: TranscriptionService) => void] {
	const [value, setValue] = usePersisted<unknown>('transcription.service', 'local')
	return [isCloudProvider(value) ? value : 'local', (service) => {
		if (service === 'local' || isCloudProvider(service)) setValue(service)
	}]
}

export function getCloudAsrSettings() {
	return invoke<CloudSettingsView>('cloud_asr_settings')
}
export function saveCloudAsrProvider(update: CloudProviderUpdate) {
	return invoke<CloudSettingsView>('cloud_asr_save_provider', { update })
}
export function saveCloudAsrStorage(update: CloudStorageUpdate) {
	return invoke<CloudSettingsView>('cloud_asr_save_storage', { update })
}
export function transcribeCloud(options: CloudTranscribeOptions) {
	return invoke<Transcript>('cloud_asr_transcribe', { options })
}
export function cancelCloudTranscription(requestId: string) {
	return invoke<void>('cloud_asr_cancel', { requestId })
}
export function resumeCloudTranscription(requestId: string) {
	return invoke<Transcript>('cloud_asr_resume', { requestId })
}
export function getRecoverableCloudTasks() {
	return invoke<RecoverableCloudTask[]>('cloud_asr_recoverable_tasks')
}
export function acknowledgeCloudTranscription(requestId: string) {
	return invoke<void>('cloud_asr_acknowledge', { requestId })
}
