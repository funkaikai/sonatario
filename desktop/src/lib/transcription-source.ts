import type { CloudProviderConfig, TranscriptionService } from './cloud-asr'

export interface AsrTranscriptionSource { provider: TranscriptionService; model: string; region?: string }
export interface SubtitleTranscriptionSource {
	provider: 'subtitle'
	model: 'platform-manual'
	platform: 'bilibili' | 'youtube'
	language: string
	kind: 'manual'
	validation: 'structural-v1'
	region?: undefined
}
export type TranscriptionSource = AsrTranscriptionSource | SubtitleTranscriptionSource
export function cloudSource(config: CloudProviderConfig): TranscriptionSource {
	return { provider: config.provider, model: config.model, ...(config.region ? { region: config.region } : {}) }
}
export function parseTranscriptionSource(value: unknown): TranscriptionSource | undefined {
	if (!value || typeof value !== 'object') return undefined
	const source = value as Record<string, unknown>
	if (source.provider === 'subtitle') {
		if (source.model !== 'platform-manual' || !['bilibili', 'youtube'].includes(String(source.platform))
			|| typeof source.language !== 'string' || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(source.language)
			|| source.language.length > 35 || ['ai', 'und', 'mul', 'zxx'].includes(source.language.split('-')[0].toLowerCase())
			|| source.kind !== 'manual' || source.validation !== 'structural-v1') return undefined
		return { provider: 'subtitle', model: 'platform-manual', platform: source.platform as SubtitleTranscriptionSource['platform'],
			language: source.language, kind: 'manual', validation: 'structural-v1' }
	}
	if (!['local', 'aliyun', 'volcengine', 'tencent', 'iflytek'].includes(String(source.provider))) return undefined
	if (typeof source.model !== 'string' || source.model.length > 128 || !/^[\w.-]+$/.test(source.model)) return undefined
	return { provider: source.provider as TranscriptionService, model: source.model,
		...(typeof source.region === 'string' && /^[\w.-]{0,128}$/.test(source.region) ? { region: source.region } : {}) }
}
export function usesCloud(preference: { transcriptionService?: TranscriptionService }) {
	return Boolean(preference.transcriptionService && preference.transcriptionService !== 'local')
}
export function canTranscribe(preference: { modelPath?: string | null; transcriptionService?: TranscriptionService }) {
	return usesCloud(preference) || Boolean(preference.modelPath)
}
