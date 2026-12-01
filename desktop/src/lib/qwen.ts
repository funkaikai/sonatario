import { invoke } from '@tauri-apps/api/core'
import type { InstalledModel, ModelMetadata } from './model'
import { CONFIG_KEYS } from './config-keys'
import { acceptSavedConfig, readConfig } from './config-store'

export const QWEN_MODEL_NAME = 'Qwen3-ASR-1.7B'

export interface QwenModelStatus {
	path: string
	installed: boolean
	reason: string | null
}

export type QwenDownloadResult = { status: 'completed'; path: string } | { status: 'cancelled' }
export interface QwenModelSelection { path: string; metadata: ModelMetadata }

export function isQwenModelPath(path: string) {
	const saved = readConfig<string | null>(CONFIG_KEYS.qwenModelPath, null)
	if (saved && path.replace(/[\\/]+$/, '') === saved.replace(/[\\/]+$/, '')) return true
	return (
		path
			.replace(/[\\/]+$/, '')
			.split(/[\\/]/)
			.pop()
			?.toLowerCase() === QWEN_MODEL_NAME.toLowerCase()
	)
}

export function getQwenModelStatus(modelPath?: string) {
	return modelPath === undefined ? invoke<QwenModelStatus>('qwen_model_status') : invoke<QwenModelStatus>('qwen_model_status', { modelPath })
}

export async function saveLocalQwenModel(modelPath: string): Promise<QwenModelSelection> {
	const selected = await invoke<QwenModelSelection>('qwen_save_local_model', { modelPath })
	acceptSavedConfig({ [CONFIG_KEYS.qwenModelPath]: selected.path, [CONFIG_KEYS.modelPath]: selected.path, [CONFIG_KEYS.transcriptionService]: 'local' })
	return selected
}

export function downloadQwenModel() {
	return invoke<QwenDownloadResult>('download_qwen_model')
}

export async function listInstalledQwenModels(folder: string): Promise<InstalledModel[]> {
	try {
		return await invoke<InstalledModel[]>('list_qwen_models', { folder })
	} catch (error) {
		console.error('failed to list Qwen models:', error)
		return []
	}
}
