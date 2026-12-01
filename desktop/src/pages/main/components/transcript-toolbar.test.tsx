// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import type { Job } from '../hooks/use-transcribe-queue'
import type { TranscriptTab, TranscriptViewOptions } from '../hooks/use-transcript-view'
import TranscriptToolbar from './transcript-toolbar'

const mocks = vi.hoisted(() => ({ cancelJob: vi.fn(), cancelJobs: vi.fn(), startNew: vi.fn(), setTab: vi.fn(), inputBusy: false, busy: false, jobs: [] as Job[] }))
vi.mock('../session', () => ({ useSession: () => ({
	queue: { jobs: mocks.jobs, running: true, cancelJob: mocks.cancelJob, cancelJobs: mocks.cancelJobs }, summaries: { enabled: false, pending: {}, errors: {} },
	startNew: mocks.startNew, inputBusy: mocks.inputBusy, busy: mocks.busy,
}) }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => ({
	textAreaDirection: 'ltr', setTextAreaDirection: vi.fn(), autoExport: { enabled: false },
	exportOptions: { format: 'normal', content: 'transcript', showTimestamps: true, showSpeakers: true },
}) }))
vi.mock('../hooks/use-transcript-export', () => ({ useTranscriptExport: () => ({ preview: '' }) }))
vi.mock('./transcript-export-dialog', () => ({ default: () => null }))
vi.mock('./reading-draft-view', () => ({ ReadingDraftActions: () => null }))
vi.mock('~/components/resummarize-dialog', () => ({ default: () => null }))

afterEach(cleanup)
beforeEach(() => {
	vi.clearAllMocks(); mocks.inputBusy = false; mocks.busy = false; mocks.jobs = []
	mocks.cancelJobs.mockImplementation((ids: string[]) => ids.forEach((id) => mocks.cancelJob(id)))
})
function view(tab: TranscriptTab, speaker?: number, empty = false, status: Job['status'] = 'done') {
	const job: Job = { id: 'job', name: '采访', path: '/audio.wav', status, progress: 100,
		segments: empty ? [] : [{ start: 0, stop: 100, text: '内容', ...(speaker !== undefined ? { speaker } : {}) }],
		transcriptionSource: { provider: 'aliyun', model: 'qwen-audio-3.1-asr-flash-filetrans' },
	}
	const options: TranscriptViewOptions = { textSize: 'md', showTimestamps: true, showSpeakers: true,
		setTextSize: vi.fn(), setShowTimestamps: vi.fn(), setShowSpeakers: vi.fn(),
	}
	mocks.jobs = [job]
	render(<TooltipProvider><TranscriptToolbar job={job} query="" setQuery={vi.fn()} options={options} tab={tab} setTab={mocks.setTab} /></TooltipProvider>)
	if (status === 'done') fireEvent.click(screen.getByRole('button', { name: m.viewOptions() }))
	return options
}

describe('transcript view options', () => {
	it.each(['queued', 'running'] as const)('confirms cancelling the selected %s job and keeps new input available during background work', (status) => {
		mocks.busy = true
		view('transcript', undefined, true, status)
		fireEvent.click(screen.getByRole('button', { name: m.cancel() }))
		expect(screen.getByRole('dialog', { name: '取消转录？' })).toBeTruthy()
		expect(mocks.cancelJob).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '继续转录' }))
		expect(mocks.cancelJob).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: m.cancel() }))
		fireEvent.click(screen.getByRole('button', { name: '确定取消' }))
		expect(mocks.cancelJob).toHaveBeenCalledExactlyOnceWith('job')
		expect(mocks.cancelJobs).toHaveBeenCalledExactlyOnceWith(['job'])
		const startNew = screen.getByRole('button', { name: m.newSession() })
		expect(startNew.hasAttribute('disabled')).toBe(false)
		fireEvent.click(startNew)
		expect(mocks.startNew).toHaveBeenCalledOnce()
	})

	it.each([undefined, -1, 0.5, Number.NaN])('hides the speaker control without a valid speaker label (%s), regardless of model support', (speaker) => {
		view('transcript', speaker)
		expect(screen.queryByText(m.showSpeakers())).toBeNull()
		expect(screen.queryByRole('switch', { name: m.showSpeakers() })).toBeNull()
		expect(screen.getByRole('switch', { name: m.showTimestamps() }).hasAttribute('disabled')).toBe(false)
	})
	it('allows toggling available timestamps and speakers, including speaker zero', () => {
		const options = view('transcript', 0)
		fireEvent.click(screen.getByRole('switch', { name: m.showSpeakers() }))
		fireEvent.click(screen.getByRole('switch', { name: m.showTimestamps() }))
		expect(options.setShowSpeakers).toHaveBeenCalledExactlyOnceWith(false)
		expect(options.setShowTimestamps).toHaveBeenCalledExactlyOnceWith(false)
	})
	it.each(['reading', 'summary'] as const)('hides controls that cannot affect the %s view', (tab) => {
		view(tab, 0)
		expect(screen.queryByText(m.showSpeakers())).toBeNull()
		expect(screen.queryByText(m.showTimestamps())).toBeNull()
		expect(screen.getByText(m.textSize())).toBeTruthy()
		expect(screen.getByText(m.textDirection())).toBeTruthy()
	})
	it('allows speaker labels in illustrated notes while keeping picture time ranges fixed', () => {
		const options = view('illustrated', 0)
		expect(screen.queryByText(m.showTimestamps())).toBeNull()
		fireEvent.click(screen.getByRole('switch', { name: m.showSpeakers() }))
		expect(options.setShowSpeakers).toHaveBeenCalledExactlyOnceWith(false)
	})
	it('opens illustrated notes without a CLI or reading draft', () => {
		view('transcript')
		fireEvent.click(screen.getByRole('button', { name: '图文笔记' }))
		expect(mocks.setTab).toHaveBeenCalledExactlyOnceWith('illustrated')
	})
	it('keeps original source accessible from a note without configuring a CLI', () => {
		view('note')
		expect(screen.queryByText(m.showTimestamps())).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '原始转录' }))
		expect(mocks.setTab).toHaveBeenCalledExactlyOnceWith('transcript')
	})
	it('returns to the original transcript from illustrated notes and hides the plain-text export action', () => {
		view('illustrated')
		expect(screen.queryByRole('button', { name: m.exportDialogTitle() })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '返回原始转录' }))
		expect(mocks.setTab).toHaveBeenCalledExactlyOnceWith('transcript')
	})
	it('does not offer metadata controls for an empty transcript', () => {
		view('transcript', undefined, true)
		expect(screen.queryByRole('switch')).toBeNull()
	})
})
