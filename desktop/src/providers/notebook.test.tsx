// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptEntry } from '~/lib/transcripts-store'
const mocks = vi.hoisted(() => ({ read: vi.fn(), audio: vi.fn(), hydrate: vi.fn(), error: vi.fn(), session: vi.fn() }))
vi.mock('~/lib/transcripts-store', () => ({ readTranscript: mocks.read, resolveProjectAudio: mocks.audio }))
vi.mock('~/pages/main/session', () => ({ useSession: mocks.session }))
vi.mock('sonner', () => ({ toast: { error: mocks.error } }))
import { NotebookProvider, NotebookEntry, OPEN_NOTE_EVENT, useNotebook } from './notebook'
const entry: TranscriptEntry = { path: '/notes/a/transcript.vibe.json', name: '文件夹标题', createdAt: new Date('2026-11-01T00:00:00Z') }
const record = { version: 1, name: '旧正文标题', sourcePath: '/old.mp3', createdAt: '2026-11-01T00:00:00Z', segments: [] }
function Controls() {
	const notebook = useNotebook()
	return <><NotebookEntry /><output>{notebook.open ? 'open' : 'closed'}</output><button onClick={() => void notebook.select(entry)}>选择笔记</button><button onClick={notebook.close}>关闭库</button></>
}
function Fixture() {
	const [selectedJob, setSelectedJob] = useState<{ savedPath: string } | null>(null)
	mocks.session.mockReturnValue({ queue: { selectedJob, selectedId: selectedJob?.savedPath ?? null, hydrate: (...args: unknown[]) => { mocks.hydrate(...args); setSelectedJob({ savedPath: entry.path }); return 'job' } } })
	return <NotebookProvider><Controls /><button onClick={() => setSelectedJob({ savedPath: '/other/transcript.vibe.json' })}>外部选择任务</button></NotebookProvider>
}
beforeEach(() => { vi.clearAllMocks(); mocks.read.mockResolvedValue(record); mocks.audio.mockResolvedValue('/notes/a/audio.mp3') })
afterEach(cleanup)
describe('notebook navigation', () => {
	it('opens the durable project and requests note tab only after selection commits', async () => {
		const listener = vi.fn()
		window.addEventListener(OPEN_NOTE_EVENT, listener)
		render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '笔记库' }))
		expect(screen.getByText('open')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '选择笔记' }))
		await waitFor(() => expect(listener).toHaveBeenCalledOnce())
		expect(mocks.hydrate).toHaveBeenCalledWith({ ...record, name: entry.name }, entry.path, '/notes/a/audio.mp3')
		expect((listener.mock.calls[0][0] as CustomEvent).detail.savedPath).toBe(entry.path)
		expect(screen.getByText('closed')).toBeTruthy()
		window.removeEventListener(OPEN_NOTE_EVENT, listener)
	})
	it('keeps the library open when a record is unreadable', async () => {
		mocks.read.mockResolvedValue(null)
		render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '笔记库' }))
		fireEvent.click(screen.getByRole('button', { name: '选择笔记' }))
		await waitFor(() => expect(mocks.error).toHaveBeenCalledOnce())
		expect(screen.getByText('open')).toBeTruthy()
		expect(mocks.hydrate).not.toHaveBeenCalled()
	})
	it('ignores delayed opens after the user closes the library', async () => {
		let resolve!: (value: typeof record) => void
		mocks.read.mockImplementation(() => new Promise((done) => { resolve = done }))
		render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '笔记库' }))
		fireEvent.click(screen.getByRole('button', { name: '选择笔记' }))
		fireEvent.click(screen.getByRole('button', { name: '关闭库' }))
		await act(async () => resolve(record))
		expect(mocks.hydrate).not.toHaveBeenCalled()
	})
	it('closes the library when another entry or a newly started task becomes selected', () => {
		render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '笔记库' }))
		expect(screen.getByText('open')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '外部选择任务' }))
		expect(screen.getByText('closed')).toBeTruthy()
	})
	it('allows isolated legacy sidebar mounts without a provider', () => {
		const { container } = render(<NotebookEntry />)
		expect(container.innerHTML).toBe('')
	})
})
