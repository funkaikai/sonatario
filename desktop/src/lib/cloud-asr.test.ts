// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteConfig, readConfig, writeConfig } from './config-store'
import {
	acknowledgeCloudTranscription, cancelCloudTranscription, DEFAULT_CLOUD_CONFIGS, getCloudAsrSettings, getRecoverableCloudTasks,
	isCloudProvider, resumeCloudTranscription, saveCloudAsrProvider, saveCloudAsrStorage,
	transcribeCloud, useCloudTranscriptionSelection,
} from './cloud-asr'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))
vi.mock('@tauri-apps/plugin-store', () => ({ load: vi.fn() }))
beforeEach(() => { vi.resetAllMocks(); deleteConfig('transcription.service') })
afterEach(() => { cleanup(); deleteConfig('transcription.service') })

describe('cloud transcription selection and native boundary', () => {
	it('falls back to local for unknown stored services without rewriting config or storing credentials', () => {
		writeConfig('transcription.service', { apiKey: 'invalid-untrusted-object' })
		const { result } = renderHook(useCloudTranscriptionSelection)
		expect(result.current[0]).toBe('local')
		expect(isCloudProvider('aliyun')).toBe(true)
		expect(isCloudProvider('local')).toBe(false)
		expect(isCloudProvider('unsupported')).toBe(false)
		act(() => result.current[1]('iflytek'))
		expect(result.current[0]).toBe('iflytek')
		expect(readConfig('transcription.service', null)).toBe('iflytek')
		expect(invoke).not.toHaveBeenCalled()
	})
	it('saves only explicit updates through native credential commands and preserves blank credentials', async () => {
		const config = DEFAULT_CLOUD_CONFIGS.iflytek
		const update = { config, secrets: {}, clearCredentials: false }
		invoke.mockResolvedValue({ providers: [], storage: { config: null, hasCredentials: false, hasSecurityToken: false } })
		await getCloudAsrSettings()
		await saveCloudAsrProvider(update)
		await saveCloudAsrStorage({ config: null, clearSecurityToken: true })
		expect(invoke.mock.calls).toEqual([
			['cloud_asr_settings'], ['cloud_asr_save_provider', { update }],
			['cloud_asr_save_storage', { update: { config: null, clearSecurityToken: true } }],
		])
		expect(readConfig('transcription.service', 'local')).toBe('local')
	})
	it('sends an immutable task configuration and scopes cancel/resume to one request', async () => {
		const options = { requestId: 'file-1', path: '/media/example.mp3', config: { ...DEFAULT_CLOUD_CONFIGS.tencent } }
		const result = { segments: [{ start: 0, stop: 100, text: '原始正文' }] }
		invoke.mockResolvedValueOnce(result).mockResolvedValueOnce(undefined).mockResolvedValueOnce(result).mockResolvedValueOnce([])
		await expect(transcribeCloud(options)).resolves.toEqual(result)
		await cancelCloudTranscription('file-1')
		await expect(resumeCloudTranscription('file-1')).resolves.toEqual(result)
		await expect(getRecoverableCloudTasks()).resolves.toEqual([])
		await acknowledgeCloudTranscription('file-1')
		expect(invoke.mock.calls).toEqual([
			['cloud_asr_transcribe', { options }], ['cloud_asr_cancel', { requestId: 'file-1' }],
			['cloud_asr_resume', { requestId: 'file-1' }], ['cloud_asr_recoverable_tasks'],
			['cloud_asr_acknowledge', { requestId: 'file-1' }],
		])
	})
})
