// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptEntry, TranscriptRecord } from '~/lib/transcripts-store'
import { PersonalWorkspaceProvider } from '~/providers/personal-workspace'
import { emptyPersonalWorkspace, newPersonalNote, type WorkspaceData } from '~/lib/personal-workspace'
let durable: WorkspaceData
vi.mock('~/lib/personal-workspace-store', () => ({
	readPersonalWorkspace: async () => durable,
	mutatePersonalWorkspace: async (change: (data: WorkspaceData) => { data: WorkspaceData; result: unknown }) => { const next = change(durable); durable = next.data; return next },
}))
const mocks = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), select: vi.fn(), close: vi.fn(), startNew: vi.fn(), session: vi.fn() }))
vi.mock('~/lib/transcripts-store', () => ({ listTranscripts: mocks.list, readTranscript: mocks.read, TRANSCRIPTS_CHANGED_EVENT: 'transcripts-changed' }))
vi.mock('~/providers/notebook', () => ({ useNotebook: () => ({ select: mocks.select, close: mocks.close }) }))
vi.mock('../session', () => ({ useSession: mocks.session }))
import NotebookLibrary from './notebook-library'
const entries: TranscriptEntry[] = [
	{ path: '/notes/a/transcript.vibe.json', name: 'Url-原始演讲', createdAt: new Date('2026-11-01T00:00:00Z'), grouping: { group: { id: 'course', title: '课程' }, order: 1 } },
	{ path: '/notes/b/transcript.vibe.json', name: 'File-旧录音', createdAt: new Date('2026-11-02T00:00:00Z') },
]
const records: TranscriptRecord[] = entries.map((entry) => ({ version: 1, name: entry.name, sourcePath: '/a.mp3', createdAt: entry.createdAt.toISOString(), segments: [{ start: 0, stop: 1, text: '转录正文' }] }))
let session: { preference: { projectsPath: string }; queue: { jobs: unknown[]; selectedJob: unknown }; startNew: ReturnType<typeof vi.fn> }
beforeEach(() => {
	vi.clearAllMocks()
	durable = emptyPersonalWorkspace()
	session = { preference: { projectsPath: '/notes' }, queue: { jobs: [], selectedJob: null }, startNew: mocks.startNew }
	mocks.session.mockImplementation(() => session)
	mocks.list.mockResolvedValue(entries)
	mocks.read.mockImplementation(async (path: string) => records[entries.findIndex((entry) => entry.path === path)])
})
afterEach(cleanup)
describe('notebook library', () => {
	it('shows personal writing alongside legacy media notes and filters their origins', async () => {
		durable.notes.push(newPersonalNote(durable, { text: '周末的独立想法', tags: ['个人'] }))
		render(<PersonalWorkspaceProvider><NotebookLibrary /></PersonalWorkspaceProvider>)
		await screen.findByRole('heading', { name: '周末的独立想法' })
		await screen.findByRole('heading', { name: '原始演讲' })
		fireEvent.change(screen.getByLabelText('笔记来源'), { target: { value: 'personal' } })
		expect(screen.queryByRole('heading', { name: '原始演讲' })).toBeNull()
		fireEvent.change(screen.getByLabelText('搜索笔记'), { target: { value: '独立' } })
		expect(screen.getByRole('heading', { name: '周末的独立想法' })).toBeTruthy()
	})
	it('creates an independent blank note without launching transcription', async () => {
		render(<PersonalWorkspaceProvider><NotebookLibrary /></PersonalWorkspaceProvider>)
		await screen.findByRole('heading', { name: '原始演讲' })
		await waitFor(() => expect((screen.getByRole('button', { name: '新增笔记' }) as HTMLButtonElement).disabled).toBe(false))
		fireEvent.click(screen.getByRole('button', { name: '新增笔记' }))
		await waitFor(() => expect(durable.notes).toHaveLength(1))
		expect(durable.notes[0].document.text).toBe('')
		expect(durable.notes[0].state).toBe('organized')
		expect(mocks.startNew).not.toHaveBeenCalled()
	})
	it('reads old local records, filters groups, then opens the original saved project', async () => {
		render(<NotebookLibrary />)
		await screen.findByRole('heading', { name: '原始演讲' })
		fireEvent.change(screen.getByLabelText('笔记分组'), { target: { value: 'course' } })
		expect(screen.queryByRole('heading', { name: '旧录音' })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: /原始演讲/ }))
		expect(mocks.select).toHaveBeenCalledWith(entries[0])
		expect(mocks.startNew).not.toHaveBeenCalled()
	})
	it('searches the latest in-memory note instead of an older persisted snapshot', async () => {
		session.queue.jobs = [{ savedPath: entries[0].path, note: { version: 1, text: '尚未落盘的个人知识', tags: ['研究'], createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-23T00:00:00Z', collectedAnswers: [] } }]
		render(<NotebookLibrary />)
		await screen.findByRole('heading', { name: '原始演讲' })
		fireEvent.change(screen.getByLabelText('搜索笔记'), { target: { value: '个人知识' } })
		expect(screen.getByRole('heading', { name: '原始演讲' })).toBeTruthy()
		expect(screen.queryByRole('heading', { name: '旧录音' })).toBeNull()
	})
	it('does not let an old root response replace the new library and reports unreadable records', async () => {
		let resolve!: (entries: TranscriptEntry[]) => void
		mocks.list.mockImplementationOnce(() => new Promise<TranscriptEntry[]>((done) => { resolve = done }))
		const { rerender } = render(<NotebookLibrary />)
		session.preference = { projectsPath: '/new' }
		mocks.list.mockResolvedValue([entries[1]])
		mocks.read.mockResolvedValue(null)
		rerender(<NotebookLibrary />)
		await screen.findByText('1 篇记录暂时无法读取，已保留原文件。可刷新重试。')
		await act(async () => resolve([entries[0]]))
		expect(screen.queryByRole('heading', { name: '原始演讲' })).toBeNull()
		expect(mocks.read).toHaveBeenCalledTimes(1)
	})
	it('only refreshes after a change event and never starts transcription while browsing', async () => {
		render(<NotebookLibrary />)
		await screen.findByRole('heading', { name: '原始演讲' })
		expect(mocks.startNew).not.toHaveBeenCalled()
		act(() => window.dispatchEvent(new Event('transcripts-changed')))
		await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2))
		fireEvent.click(screen.getByRole('button', { name: '新增笔记' }))
		expect(mocks.close).toHaveBeenCalledOnce()
		expect(mocks.startNew).toHaveBeenCalledOnce()
	})
})
