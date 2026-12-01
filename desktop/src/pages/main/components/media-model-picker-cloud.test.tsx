// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOUD_PROVIDERS, DEFAULT_CLOUD_CONFIGS, type CloudSettingsView } from '~/lib/cloud-asr'
import type { Session } from '../session'
import MediaModelPicker from './media-model-picker'

const mocks = vi.hoisted(() => ({
	useSession: vi.fn(), listInstalledModels: vi.fn(), isModelFileUsable: vi.fn(),
	invoke: vi.fn(), openSettingsSection: vi.fn(), getCloudAsrSettings: vi.fn(),
}))
vi.mock('../session', () => ({ useSession: mocks.useSession }))
vi.mock('~/lib/app', () => ({ openSettingsSection: mocks.openSettingsSection }))
vi.mock('~/lib/cloud-asr', async (original) => ({ ...await original<typeof import('~/lib/cloud-asr')>(), getCloudAsrSettings: mocks.getCloudAsrSettings }))
vi.mock('~/lib/model', () => ({
	listInstalledModels: mocks.listInstalledModels, isModelFileUsable: mocks.isModelFileUsable,
	getFriendlyModelName: (name: string) => name.replace('ggml-', '').replace('.bin', ''),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/path', () => ({ join: (...parts: string[]) => Promise.resolve(parts.join('/')) }))

let session: Session
let settings: CloudSettingsView
beforeEach(() => {
	vi.resetAllMocks()
	session = {
		busy: false,
		preference: { transcriptionService: 'local', modelPath: null, modelDisplayNames: {},
			setTranscriptionService: vi.fn(), setModelPath: vi.fn(), setModelMetadata: vi.fn() },
	} as unknown as Session
	settings = { providers: CLOUD_PROVIDERS.map((provider) => ({ config: { ...DEFAULT_CLOUD_CONFIGS[provider] }, hasCredentials: provider === 'iflytek' })),
		storage: { config: null, hasCredentials: false, hasSecurityToken: false } }
	mocks.useSession.mockImplementation(() => session)
	mocks.listInstalledModels.mockResolvedValue([])
	mocks.getCloudAsrSettings.mockResolvedValue(settings)
	mocks.invoke.mockResolvedValue({ capabilities: { requires_vad: false } })
})
afterEach(cleanup)

describe('首页云转录服务选择', () => {
	it('allows choosing the next cloud service while another transcription continues', async () => {
		session.busy = true
		session.inputBusy = false
		render(<MediaModelPicker onBusyChange={vi.fn()} />)
		expect(screen.getByRole('button', { name: '选择语音识别模型' }).hasAttribute('disabled')).toBe(false)
		fireEvent.click(screen.getByRole('button', { name: '选择语音识别模型' }))
		fireEvent.click(await screen.findByRole('button', { name: /^讯飞/ }))
		expect(session.preference.setTranscriptionService).toHaveBeenCalledExactlyOnceWith('iflytek')
		expect(mocks.invoke).not.toHaveBeenCalled()
	})

	it('selects a configured cloud service without any installed local model or engine load', async () => {
		render(<MediaModelPicker onBusyChange={vi.fn()} />)
		expect(screen.getByRole('button', { name: '选择语音识别模型' }).textContent).toContain('选择转录服务')
		expect(mocks.getCloudAsrSettings).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '选择语音识别模型' }))
		const cloud = await screen.findByRole('button', { name: /^讯飞/ })
		expect(cloud.hasAttribute('disabled')).toBe(false)
		fireEvent.click(cloud)
		expect(session.preference.setTranscriptionService).toHaveBeenCalledExactlyOnceWith('iflytek')
		expect(session.preference.setModelPath).not.toHaveBeenCalled()
		expect(session.preference.setModelMetadata).not.toHaveBeenCalled()
		expect(mocks.invoke).not.toHaveBeenCalled()
	})
	it('opens credential setup for an unconfigured service without selecting it', async () => {
		render(<MediaModelPicker onBusyChange={vi.fn()} />)
		fireEvent.click(screen.getByRole('button', { name: '选择语音识别模型' }))
		fireEvent.click(await screen.findByRole('button', { name: /^阿里云百炼/ }))
		expect(mocks.openSettingsSection).toHaveBeenCalledExactlyOnceWith('transcription')
		expect(session.preference.setTranscriptionService).not.toHaveBeenCalled()
		expect(session.preference.setModelPath).not.toHaveBeenCalled()
	})
	it('switches back to a retained local model and removes the cloud selection', async () => {
		session.preference.transcriptionService = 'iflytek'
		session.preference.modelPath = '/models/ggml-small.bin'
		mocks.listInstalledModels.mockResolvedValue([{ path: '/models/ggml-small.bin', name: 'ggml-small.bin', valid: true, reason: null }])
		render(<MediaModelPicker onBusyChange={vi.fn()} />)
		expect(screen.getByRole('button', { name: '选择语音识别模型' }).textContent).toContain('讯飞')
		fireEvent.click(screen.getByRole('button', { name: '选择语音识别模型' }))
		const local = await screen.findByRole('button', { name: /^small/ })
		expect(local.getAttribute('aria-pressed')).toBe('false')
		expect(screen.getByRole('button', { name: /^讯飞/ }).getAttribute('aria-pressed')).toBe('true')
		fireEvent.click(local)
		expect(session.preference.setTranscriptionService).toHaveBeenCalledExactlyOnceWith('local')
		expect(session.preference.setModelPath).not.toHaveBeenCalled()
		expect(mocks.invoke).not.toHaveBeenCalled()
	})
	it('switches from cloud to a new local model after reading its metadata, without loading weights', async () => {
		session.busy = true
		session.inputBusy = false
		session.preference.transcriptionService = 'iflytek'
		mocks.listInstalledModels.mockResolvedValue([{ path: '/models/ggml-small.bin', name: 'ggml-small.bin', valid: true, reason: null }])
		const onBusyChange = vi.fn()
		render(<MediaModelPicker onBusyChange={onBusyChange} />)
		fireEvent.click(screen.getByRole('button', { name: '选择语音识别模型' }))
		fireEvent.click(await screen.findByRole('button', { name: /^small/ }))
		await waitFor(() => expect(session.preference.setTranscriptionService).toHaveBeenCalledExactlyOnceWith('local'))
		expect(session.preference.setModelPath).toHaveBeenCalledExactlyOnceWith('/models/ggml-small.bin')
		expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('get_model_metadata', { modelPath: '/models/ggml-small.bin' })
		expect(onBusyChange.mock.calls).toEqual([[true], [false]])
	})
})
