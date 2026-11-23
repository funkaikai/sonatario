// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from './transcribe-queue-types'
const mocks = vi.hoisted(() => ({ session: vi.fn(), personal: vi.fn(), notebook: vi.fn() }))
vi.mock('../session', () => ({ useSession: mocks.session }))
vi.mock('~/providers/personal-workspace', () => ({ usePersonalWorkspace: mocks.personal }))
vi.mock('~/providers/notebook', () => ({ useNotebook: mocks.notebook }))
import { useVoiceInbox } from './use-voice-inbox'

let session: { inputBusy: boolean; panel: string; savingRecording: boolean; recording: { isRecording: boolean }; realtime: { starting: boolean }; queue: { jobs: Job[]; selectedId: string | null }; startNew: ReturnType<typeof vi.fn>; setPanel: ReturnType<typeof vi.fn> }
let personal: { createNote: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; show: ReturnType<typeof vi.fn>; section: string | null }
const job: Job = { id: 'new-recording', name: 'Record-语音想法', source: 'record', path: '/projects/audio.wav', status: 'done', progress: 100, savedPath: '/projects/a/transcript.vibe.json', segments: [{ start: 0, stop: 10, text: '下次试试这个想法。' }] }
beforeEach(() => {
	vi.clearAllMocks()
	session = { inputBusy: false, panel: 'none', savingRecording: false, recording: { isRecording: false }, realtime: { starting: false }, queue: { jobs: [], selectedId: null }, startNew: vi.fn(), setPanel: vi.fn((panel: string) => { session.panel = panel }) }
	personal = { createNote: vi.fn().mockResolvedValue({ id: 'note' }), close: vi.fn(), show: vi.fn(), section: null }
	mocks.session.mockImplementation(() => session); mocks.personal.mockImplementation(() => personal); mocks.notebook.mockReturnValue({ close: vi.fn() })
})
afterEach(cleanup)
describe('voice inbox bridge', () => {
	it('collects only a new finalized recording and retains its media reference', async () => {
		session.queue.jobs = [{ ...job, id: 'old' }]
		const { result, rerender } = renderHook(useVoiceInbox)
		act(() => result.current.begin())
		expect(session.setPanel).toHaveBeenCalledWith('record')
		session.queue.jobs = [...session.queue.jobs, { ...job, status: 'running' }]
		rerender()
		expect(personal.createNote).not.toHaveBeenCalled()
		session.queue.jobs = [session.queue.jobs[0], job]; session.queue.selectedId = job.id
		rerender()
		await waitFor(() => expect(personal.createNote).toHaveBeenCalledWith({ text: '下次试试这个想法。', title: '语音想法', origin: 'recording', transcriptPath: job.savedPath }))
		await waitFor(() => expect(personal.show).toHaveBeenCalledWith('inbox'))
		rerender(); expect(personal.createNote).toHaveBeenCalledOnce()
	})
	it('retains a recoverable failure and never captures unrelated downloaded media', async () => {
		personal.createNote.mockRejectedValueOnce(new Error('disk'))
		const { result, rerender } = renderHook(useVoiceInbox)
		act(() => result.current.begin())
		session.queue.jobs = [{ ...job, source: 'url' }]; rerender()
		expect(personal.createNote).not.toHaveBeenCalled()
		session.queue.jobs = [job]; rerender()
		await waitFor(() => expect(result.current.notice).not.toBeNull())
		expect(personal.show).not.toHaveBeenCalled()
		rerender(); expect(personal.createNote).toHaveBeenCalledOnce()
	})
	it('does not interrupt a personal note opened while transcription finishes', async () => {
		const { result, rerender } = renderHook(useVoiceInbox)
		act(() => result.current.begin())
		personal.section = 'note'; session.queue.jobs = [job]; session.queue.selectedId = job.id; rerender()
		await waitFor(() => expect(personal.createNote).toHaveBeenCalledOnce())
		expect(personal.show).not.toHaveBeenCalled()
	})
	it('bounds a recording title before collecting it as a note', async () => {
		const { result, rerender } = renderHook(useVoiceInbox)
		act(() => result.current.begin())
		session.queue.jobs = [{ ...job, name: `Record-${'语'.repeat(220)}` }]; rerender()
		await waitFor(() => expect(personal.createNote).toHaveBeenCalledOnce())
		expect(personal.createNote.mock.calls[0][0].title).toHaveLength(200)
	})
})
