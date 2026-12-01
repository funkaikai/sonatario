// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import { createNote, type NoteDocument } from '~/lib/notes'
import type { Job } from '../hooks/transcribe-queue-types'
import type { TranscriptViewOptions } from '../hooks/use-transcript-view'
import NoteView from './note-view'
import { hasUnsavedNoteDrafts, setNoteEditorDraft } from './note-editor-state'

const mocks = vi.hoisted(() => ({ session: vi.fn(), setJobNote: vi.fn(), copy: vi.fn(), save: vi.fn(), write: vi.fn(), success: vi.fn(), error: vi.fn() }))
vi.mock('../session', () => ({ useSession: mocks.session }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => ({ textAreaDirection: 'ltr' }) }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: mocks.copy }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }))
vi.mock('@tauri-apps/plugin-fs', () => ({ writeTextFile: mocks.write }))
vi.mock('@tauri-apps/api/path', () => ({ downloadDir: async () => '/downloads', join: async (...parts: string[]) => parts.join('/') }))
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }))
const options: TranscriptViewOptions = { textSize: 'md', showTimestamps: true, showSpeakers: true,
	setTextSize: vi.fn(), setShowTimestamps: vi.fn(), setShowSpeakers: vi.fn() }
const makeJob = (id = 'editor'): Job => ({ id, name: 'Url-课程', path: '/lesson.mp4', status: 'done', progress: 100,
	segments: [{ start: 0, stop: 100, text: '原始转录' }] })
let job: Job
let saved: boolean
function renderNote() { return render(<NoteView key={job.id} job={job} query="" options={options} />) }

beforeEach(() => {
	vi.clearAllMocks()
	job = makeJob()
	saved = true
	mocks.session.mockImplementation(() => ({ queue: { jobs: [job], setJobNote: mocks.setJobNote } }))
	mocks.setJobNote.mockImplementation(async (_id: string, note: NoteDocument | ((job: Job) => NoteDocument)) => {
		try { job = { ...job, note: typeof note === 'function' ? note(job) : note, noteUnsaved: !saved }; return saved }
		catch { return false }
	})
	mocks.copy.mockResolvedValue(undefined)
	mocks.save.mockResolvedValue(null)
	mocks.write.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); setNoteEditorDraft('editor', undefined); setNoteEditorDraft('other', undefined) })

describe('独立笔记编辑', () => {
	it('uses a valid reading draft initially and saves an independent body and tags without a CLI', async () => {
		job.readingDraft = { text: '整理过的正文', source: readingSource(job.segments), agent: 'codex', skillVersion: READING_SKILL_VERSION }
		const source = structuredClone(job.segments)
		const reading = structuredClone(job.readingDraft)
		const view = renderNote()
		expect(screen.getByText('整理过的正文')).toBeTruthy()
		expect(mocks.setJobNote).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '编辑笔记' }))
		fireEvent.change(screen.getByRole('textbox', { name: '编辑笔记正文' }), { target: { value: '# 我的思考\n\n补充内容' } })
		fireEvent.change(screen.getByRole('textbox', { name: '笔记标签' }), { target: { value: '学习，产品,学习' } })
		expect(hasUnsavedNoteDrafts()).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		await waitFor(() => expect(screen.queryByRole('textbox', { name: '编辑笔记正文' })).toBeNull())
		view.rerender(<NoteView key={job.id} job={job} query="" options={options} />)
		expect(job.note?.text).toBe('# 我的思考\n\n补充内容')
		expect(job.note?.tags).toEqual(['学习', '产品'])
		expect(job.segments).toEqual(source)
		expect(job.readingDraft).toEqual(reading)
		expect(hasUnsavedNoteDrafts()).toBe(false)
		expect(screen.getByRole('heading', { name: '我的思考' })).toBeTruthy()
	})

	it('keeps failed edits for retry and never reports success before disk persistence succeeds', async () => {
		saved = false
		const view = renderNote()
		fireEvent.click(screen.getByRole('button', { name: '编辑笔记' }))
		fireEvent.change(screen.getByRole('textbox', { name: '编辑笔记正文' }), { target: { value: '尚未保存的内容' } })
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('尚未保存'))
		view.rerender(<NoteView key={job.id} job={job} query="" options={options} />)
		expect((screen.getByRole('textbox', { name: '编辑笔记正文' }) as HTMLTextAreaElement).value).toBe('尚未保存的内容')
		expect(mocks.success).not.toHaveBeenCalled()
		expect(hasUnsavedNoteDrafts()).toBe(true)
		saved = true
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('笔记已保存'))
		expect(mocks.setJobNote).toHaveBeenCalledTimes(2)
	})

	it('restores a draft after switching projects and cancels only that draft', () => {
		const first = job
		const view = renderNote()
		fireEvent.click(screen.getByRole('button', { name: '编辑笔记' }))
		fireEvent.change(screen.getByRole('textbox', { name: '编辑笔记正文' }), { target: { value: '第一篇未保存的内容' } })
		job = makeJob('other')
		view.rerender(<NoteView key={job.id} job={job} query="" options={options} />)
		expect(screen.queryByRole('textbox', { name: '编辑笔记正文' })).toBeNull()
		job = first
		view.rerender(<NoteView key={job.id} job={job} query="" options={options} />)
		expect((screen.getByRole('textbox', { name: '编辑笔记正文' }) as HTMLTextAreaElement).value).toBe('第一篇未保存的内容')
		fireEvent.click(screen.getByRole('button', { name: '取消编辑' }))
		expect(screen.queryByText('第一篇未保存的内容')).toBeNull()
		expect(hasUnsavedNoteDrafts()).toBe(false)
		expect(mocks.setJobNote).not.toHaveBeenCalled()
	})

	it('retains an intentional empty note and enforces label bounds', async () => {
		job.note = createNote(job, '', [])
		renderNote()
		expect(screen.getByText(/这篇笔记还没有正文/)).toBeTruthy()
		expect(screen.queryByText('原始转录')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '编辑笔记' }))
		fireEvent.change(screen.getByRole('textbox', { name: '笔记标签' }), { target: { value: '长'.repeat(41) } })
		expect((screen.getByRole('button', { name: '保存笔记' }) as HTMLButtonElement).disabled).toBe(true)
		expect(screen.getByRole('alert').textContent).toContain('40 字')
		fireEvent.change(screen.getByRole('textbox', { name: '笔记标签' }), { target: { value: '' } })
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		await waitFor(() => expect(mocks.setJobNote).toHaveBeenCalledOnce())
		expect(job.note?.text).toBe('')
	})

	it('exports exactly the displayed Markdown and never loads embedded images or HTML', async () => {
		job.note = createNote(job, '## 标题\n\n![外部图片](https://example.com/track)\n\n<script>alert(1)</script>', [])
		mocks.save.mockResolvedValue('/exports/note.md')
		const { container } = renderNote()
		expect(container.querySelector('img')).toBeNull()
		expect(container.querySelector('script')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '复制笔记' }))
		await waitFor(() => expect(mocks.copy).toHaveBeenCalledExactlyOnceWith(job.note!.text))
		fireEvent.click(screen.getByRole('button', { name: '导出 Markdown' }))
		await waitFor(() => expect(mocks.write).toHaveBeenCalledExactlyOnceWith('/exports/note.md', job.note!.text))
		expect(mocks.save.mock.calls[0][0].defaultPath).toBe('/downloads/课程.md')
	})

	it('checks concurrent note changes inside the queue updater and refuses to overwrite them', async () => {
		renderNote()
		fireEvent.click(screen.getByRole('button', { name: '编辑笔记' }))
		fireEvent.change(screen.getByRole('textbox', { name: '编辑笔记正文' }), { target: { value: '用户编辑' } })
		job = { ...job, note: createNote(job, '已收录的回答', []) }
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('笔记已有更新'))
		expect(job.note?.text).toBe('已收录的回答')
		expect((screen.getByRole('textbox', { name: '编辑笔记正文' }) as HTMLTextAreaElement).value).toBe('用户编辑')
	})

	it('keeps saving state across tab remounts and never cancels an in-flight edit', async () => {
		let finish!: (saved: boolean) => void
		mocks.setJobNote.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve }))
		const view = renderNote()
		fireEvent.click(screen.getByRole('button', { name: '编辑笔记' }))
		fireEvent.change(screen.getByRole('textbox', { name: '编辑笔记正文' }), { target: { value: '等待落盘' } })
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		view.unmount()
		renderNote()
		expect((screen.getByRole('button', { name: '取消编辑' }) as HTMLButtonElement).disabled).toBe(true)
		expect((screen.getByRole('textbox', { name: '编辑笔记正文' }) as HTMLTextAreaElement).disabled).toBe(true)
		await act(async () => finish(true))
		await waitFor(() => expect(screen.queryByRole('textbox', { name: '编辑笔记正文' })).toBeNull())
	})

	it('warns before unloading dirty edits and can retry an in-memory note from preview', async () => {
		const view = renderNote()
		fireEvent.click(screen.getByRole('button', { name: '编辑笔记' }))
		fireEvent.change(screen.getByRole('textbox', { name: '编辑笔记正文' }), { target: { value: '关闭前未保存' } })
		const event = new Event('beforeunload', { cancelable: true })
		act(() => window.dispatchEvent(event))
		expect(event.defaultPrevented).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '取消编辑' }))
		job = { ...job, note: createNote(job, '磁盘写失败的内容', []), noteUnsaved: true }
		view.rerender(<NoteView key={job.id} job={job} query="" options={options} />)
		expect(screen.getByRole('alert').textContent).toContain('尚未保存到本机')
		fireEvent.click(screen.getByRole('button', { name: '重试保存' }))
		await waitFor(() => expect(mocks.setJobNote).toHaveBeenCalledOnce())
		expect(job.noteUnsaved).toBe(false)
	})
})
