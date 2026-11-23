// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNote, type NoteDocument } from '~/lib/notes'
import type { Job } from '../hooks/transcribe-queue-types'
import NoteCollectAnswer from './note-collect-answer'
import { setNoteEditorDraft } from './note-editor-state'
const mocks = vi.hoisted(() => ({ session: vi.fn(), save: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() }))
vi.mock('../session', () => ({ useSession: mocks.session }))
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error, warning: mocks.warning } }))
let sequence = 0
let job: Job
beforeEach(() => {
	vi.clearAllMocks()
	job = { id: `collection-${++sequence}`, name: '文稿', path: '/doc.mp3', status: 'done', progress: 100, segments: [{ start: 0, stop: 100, text: '原文' }] }
	mocks.session.mockImplementation(() => ({ queue: { jobs: [job], setJobNote: mocks.save } }))
	mocks.save.mockImplementation(async (_id: string, update: NoteDocument | ((job: Job) => NoteDocument)) => {
		job = { ...job, note: typeof update === 'function' ? update(job) : update, noteUnsaved: false }
		return true
	})
})
afterEach(() => { cleanup(); setNoteEditorDraft(job.id, undefined) })

describe('AI 回答收录', () => {
	it('collects on click, retains source material, and prevents duplicate collection', async () => {
		const segments = structuredClone(job.segments)
		const view = render(<NoteCollectAnswer job={job} question="有什么要点？" answer="关键内容" />)
		expect(mocks.save).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '收录到笔记' }))
		await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('已收录到笔记'))
		view.rerender(<NoteCollectAnswer job={job} question="有什么要点？" answer="关键内容" />)
		expect(job.note?.text).toBe('原文\n\n## 有什么要点？\n\n关键内容')
		expect(job.segments).toEqual(segments)
		expect((screen.getByRole('button', { name: '已收录到笔记' }) as HTMLButtonElement).disabled).toBe(true)
	})

	it('retries a failed write without appending the same answer twice', async () => {
		mocks.save.mockImplementationOnce(async (_id: string, update: (job: Job) => NoteDocument) => {
			job = { ...job, note: update(job), noteUnsaved: true }
			return false
		})
		const view = render(<NoteCollectAnswer job={job} question="问题" answer="答案" />)
		fireEvent.click(screen.getByRole('button', { name: '收录到笔记' }))
		await waitFor(() => expect(screen.getByRole('button', { name: '重试收录' })).toBeTruthy())
		view.rerender(<NoteCollectAnswer job={job} question="问题" answer="答案" />)
		expect(mocks.success).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '重试收录' }))
		await waitFor(() => expect(mocks.success).toHaveBeenCalledOnce())
		expect(job.note?.text.match(/## 问题/g)).toHaveLength(1)
		expect(mocks.save).toHaveBeenCalledTimes(2)
	})

	it('blocks duplicate clicks and collects consecutive answers from the latest project state', async () => {
		let finish!: () => void
		mocks.save.mockImplementationOnce(async (_id: string, update: (job: Job) => NoteDocument) => {
			await new Promise<void>((resolve) => { finish = resolve })
			job = { ...job, note: update(job) }
			return true
		})
		render(<><NoteCollectAnswer job={job} question="问题一" answer="答案一" /><NoteCollectAnswer job={job} question="问题二" answer="答案二" /></>)
		const [first, second] = screen.getAllByRole('button', { name: '收录到笔记' })
		act(() => { first.click(); first.click(); second.click() })
		await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce())
		await act(async () => finish())
		await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2))
		expect(job.note?.text).toContain('## 问题一\n\n答案一')
		expect(job.note?.text).toContain('## 问题二\n\n答案二')
	})

	it('keeps a full note readable and reports a collection limit without crashing the chat', async () => {
		job.note = createNote(job, 'x'.repeat(2 * 1024 * 1024), [])
		mocks.save.mockImplementationOnce(async (_id: string, update: (job: Job) => NoteDocument) => {
			try { update(job); return true } catch { return false }
		})
		render(<NoteCollectAnswer job={job} question="超过上限" answer="答案" />)
		fireEvent.click(screen.getByRole('button', { name: '收录到笔记' }))
		await waitFor(() => expect(mocks.error).toHaveBeenCalledOnce())
		expect(screen.getByRole('button', { name: '重试收录' })).toBeTruthy()
		expect(job.note.text.length).toBe(2 * 1024 * 1024)
	})

	it('requires resolving an open editor draft before collecting into the same note', async () => {
		setNoteEditorDraft(job.id, { text: '个人编辑', tags: '', baseText: '原文', baseTags: [] })
		job.note = createNote(job, '原文', [])
		render(<NoteCollectAnswer job={job} question="问题" answer="答案" />)
		fireEvent.click(screen.getByRole('button', { name: '收录到笔记' }))
		await waitFor(() => expect(mocks.warning).toHaveBeenCalledOnce())
		expect(mocks.save).not.toHaveBeenCalled()
		expect(job.note.text).toBe('原文')
	})
})
