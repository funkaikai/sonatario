import { invoke } from '@tauri-apps/api/core'

/** 密钥只在保存时发给本机命令，不读回、不写入应用偏好设置。 */
export interface PrivateCodexApiSettings {
	available: boolean
	executable: string
	baseUrl: string
	hasApiKey: boolean
}

export function privateCodexApiSettings() {
	return invoke<PrivateCodexApiSettings>('private_codex_api_settings')
}

export function savePrivateCodexApiSettings(baseUrl: string, apiKey: string | null) {
	return invoke<PrivateCodexApiSettings>('save_private_codex_api_settings', { baseUrl, apiKey })
}
