// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	callback: undefined as undefined | ((event: { payload: unknown }) => void),
	save: vi.fn(),
	notify: vi.fn(),
	preference: { saveTranscripts: true, projectsPath: '/projects', modelPath: '/models/local-qwen' },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async (_name, callback) => { mocks.callback = callback; return () => {} }) }))
vi.mock('~/lib/transcripts-store', () => ({ saveTranscript: mocks.save, notifyTranscriptsChanged: mocks.notify }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => mocks.preference }))
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }))
import HandoffTranscriptSaver from './handoff-transcript-saver'

const source = { provider: 'aliyun', model: 'qwen-audio-3.1-asr-flash-streaming', region: 'cn-beijing' }
const done = {
	state: 'done', savedPath: '/tmp/phone.wav', name: '手机录音',
	segments: [{ start: 0, stop: 800, text: '确认的文字' }], transcriptionSource: source,
}
beforeEach(() => {
	mocks.callback = undefined
	mocks.save.mockReset().mockResolvedValue({ recordPath: '/projects/record.json' })
	mocks.notify.mockReset()
	mocks.preference.saveTranscripts = true
})
afterEach(cleanup)

async function emit(payload: unknown) {
	await waitFor(() => expect(mocks.callback).toBeDefined())
	await act(async () => mocks.callback?.({ payload }))
}

describe('phone realtime project persistence', () => {
	it('preserves actual cloud provenance independently of the selected local model, and saves once', async () => {
		render(<HandoffTranscriptSaver />)
		await emit(done)
		await emit(done)
		expect(mocks.save).toHaveBeenCalledTimes(1)
		expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
			transcriptionSource: source, modelPath: null, segments: done.segments,
			sourcePath: '/tmp/phone.wav', moveSourceMedia: true,
		}))
		expect(mocks.notify).toHaveBeenCalledOnce()
	})
	it('saves confirmed text from an interrupted recording and ignores progress or empty results', async () => {
		render(<HandoffTranscriptSaver />)
		await emit({ ...done, state: 'transcribing' })
		await emit({ ...done, segments: [] })
		expect(mocks.save).not.toHaveBeenCalled()
		await emit({ ...done, name: '手机录音（未完成）' })
		expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ name: expect.stringContaining('手机录音（未完成）'), segments: done.segments }))
	})
	it('honors disabled project saving', async () => {
		mocks.preference.saveTranscripts = false
		render(<HandoffTranscriptSaver />)
		await emit(done)
		expect(mocks.save).not.toHaveBeenCalled()
	})
})
