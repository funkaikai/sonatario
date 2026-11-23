// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudioDevice } from '~/lib/audio'
import { useRecording } from './use-recording'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	emit: vi.fn(),
	permission: vi.fn(),
	startKeepAwake: vi.fn(),
	stopKeepAwake: vi.fn(),
	errorModal: vi.fn(),
	preference: {
		homeTab: 'record',
		realtimeTranscriptionEnabled: true,
		modelOptions: { lang: 'zh' },
	},
	realtime: {
		sessionId: null as string | null,
		starting: false,
		finalizing: false,
		start: vi.fn(),
		abort: vi.fn(),
		reset: vi.fn(),
	},
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ emit: mocks.emit }))
vi.mock('~/lib/permissions', () => ({ ensureSystemAudioPermission: mocks.permission }))
vi.mock('~/lib/keep-awake', () => ({
	KEEP_AWAKE: { record: 'record' },
	startKeepAwake: mocks.startKeepAwake,
	stopKeepAwake: mocks.stopKeepAwake,
}))
vi.mock('~/lib/config-store', async () => {
	const { useState } = await import('react')
	return { usePersisted: (_key: string, initial: unknown) => useState(initial) }
})
vi.mock('~/providers/error-modal', async () => {
	const { createContext } = await import('react')
	return { ErrorModalContext: createContext({ setState: mocks.errorModal }) }
})
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => mocks.preference }))
vi.mock('~/providers/recording-shortcut', () => ({ useRecordingShortcut: () => ({ realtime: mocks.realtime }) }))

const microphone: AudioDevice = { id: 'mic', name: '麦克风', isInput: true, isDefault: true }
const systemAudio: AudioDevice = { id: 'system', name: '系统声音', isInput: false, isDefault: true }
const sessionId = 'live-12345678-1234-1234-1234-123456789abc'

beforeEach(() => {
	vi.resetAllMocks()
	mocks.preference.realtimeTranscriptionEnabled = true
	mocks.realtime.sessionId = null
	mocks.realtime.starting = false
	mocks.realtime.finalizing = false
	mocks.permission.mockResolvedValue(true)
	mocks.realtime.start.mockResolvedValue(sessionId)
	mocks.realtime.abort.mockResolvedValue(undefined)
	mocks.invoke.mockImplementation(async (command: string) => command === 'get_audio_devices' ? [microphone, systemAudio] : undefined)
})

afterEach(() => {
	cleanup()
	vi.restoreAllMocks()
})

async function renderRecording() {
	const onBeforeStart = vi.fn()
	const hook = renderHook(() => useRecording(onBeforeStart))
	await waitFor(() => expect(hook.result.current.devices).toEqual([microphone, systemAudio]))
	return { ...hook, onBeforeStart }
}

describe('recording startup with Bailian realtime transcription', () => {
	it('does not connect to the cloud or capture audio when system audio permission is denied', async () => {
		mocks.permission.mockResolvedValue(false)
		const { result, onBeforeStart } = await renderRecording()

		await act(async () => result.current.startRecord())

		expect(mocks.permission).toHaveBeenCalledOnce()
		expect(mocks.realtime.start).not.toHaveBeenCalled()
		expect(mocks.invoke).not.toHaveBeenCalledWith('start_record', expect.anything())
		expect(mocks.startKeepAwake).not.toHaveBeenCalled()
		expect(onBeforeStart).not.toHaveBeenCalled()
		expect(result.current.isRecording).toBe(false)
	})

	it('does not start capture after a failed cloud handshake', async () => {
		mocks.realtime.start.mockResolvedValue(null)
		const { result } = await renderRecording()

		await act(async () => result.current.startRecord())

		expect(mocks.realtime.start).toHaveBeenCalledWith('zh')
		expect(mocks.invoke).not.toHaveBeenCalledWith('start_record', expect.anything())
		expect(mocks.stopKeepAwake).toHaveBeenCalledWith('record')
		expect(result.current.isRecording).toBe(false)
	})

	it('waits for the handshake and passes both devices and the same live session to capture once', async () => {
		let resolveHandshake!: (value: string) => void
		mocks.realtime.start.mockReturnValue(new Promise<string>((resolve) => { resolveHandshake = resolve }))
		const { result } = await renderRecording()
		act(() => result.current.setRecordingName('  会议记录  '))
		let starting!: Promise<void>

		await act(async () => {
			starting = result.current.startRecord()
			await Promise.resolve()
			await result.current.startRecord()
		})
		expect(mocks.realtime.start).toHaveBeenCalledOnce()
		expect(mocks.invoke).not.toHaveBeenCalledWith('start_record', expect.anything())
		expect(result.current.isRecording).toBe(false)

		await act(async () => {
			resolveHandshake(sessionId)
			await starting
		})

		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'start_record')).toEqual([[
			'start_record',
			{ devices: [microphone, systemAudio], recordingName: '会议记录', realtimeSessionId: sessionId },
		]])
		expect(result.current.isRecording).toBe(true)
	})

	it('releases the live session and wake lock if native capture cannot start', async () => {
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'get_audio_devices') return [microphone, systemAudio]
			if (command === 'start_record') throw new Error('capture unavailable')
		})
		vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const { result } = await renderRecording()

		await act(async () => result.current.startRecord())

		expect(mocks.realtime.abort).toHaveBeenCalledOnce()
		expect(mocks.stopKeepAwake).toHaveBeenCalledWith('record')
		expect(mocks.errorModal).toHaveBeenCalledWith({ log: 'Error: capture unavailable', open: true })
		expect(result.current.isRecording).toBe(false)
	})

	it('clears a previous live session and starts ordinary local recording when realtime is disabled', async () => {
		mocks.preference.realtimeTranscriptionEnabled = false
		mocks.realtime.sessionId = 'live-previous'
		const { result } = await renderRecording()

		await act(async () => result.current.startRecord())

		expect(mocks.realtime.reset).toHaveBeenCalledOnce()
		expect(mocks.realtime.start).not.toHaveBeenCalled()
		expect(mocks.invoke).toHaveBeenCalledWith('start_record', {
			devices: [microphone, systemAudio], recordingName: null, realtimeSessionId: null,
		})
		expect(mocks.realtime.reset.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.invoke.mock.invocationCallOrder[mocks.invoke.mock.calls.findIndex(([command]) => command === 'start_record')],
		)
		expect(result.current.isRecording).toBe(true)
	})
})
