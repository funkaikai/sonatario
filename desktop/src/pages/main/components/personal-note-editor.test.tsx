// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonalNote } from '~/lib/personal-workspace'
const mocks = vi.hoisted(() => ({ workspace: vi.fn(), update: vi.fn(), show: vi.fn(), clipboard: vi.fn() }))
vi.mock('~/providers/personal-workspace', () => ({ usePersonalWorkspace: mocks.workspace }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: mocks.clipboard }))
vi.mock('./note-task-action', () => ({ default: ({ source }: { source: { id: string } }) => <span>关联行动 {source.id}</span> }))
import PersonalNoteEditor from './personal-note-editor'
import { hasPersonalDrafts, personalEditorDraft, setPersonalDraftSaving, setPersonalEditorDraft, updateCaptureDraft } from './personal-editor-state'

const notes: PersonalNote[] = ['a', 'b'].map((id) => ({ id, title: `笔记${id}`, origin: 'text', state: 'organized', document: { version: 1, text: `正文${id}`, tags: [], collectedAnswers: [], createdAt: '2026-11-23T00:00:00Z', updatedAt: '2026-11-23T00:00:00Z' } }))
let workspace: { data: { notes: PersonalNote[] }; selectedNoteId: string; loading: boolean; error: string; updateNote: typeof mocks.update; show: typeof mocks.show }

beforeEach(() => {
	vi.clearAllMocks()
	for (const note of notes) { setPersonalEditorDraft(note.id, undefined); setPersonalDraftSaving(note.id, false) }
	updateCaptureDraft({ text: '', pending: false })
	workspace = { data: { notes }, selectedNoteId: 'a', loading: false, error: '', updateNote: mocks.update, show: mocks.show }
	mocks.workspace.mockImplementation(() => workspace)
	mocks.update.mockResolvedValue(notes[0])
	mocks.clipboard.mockResolvedValue(undefined)
})
afterEach(cleanup)

function edit(text: string) {
	fireEvent.click(screen.getByRole('button', { name: '编辑笔记' }))
	fireEvent.change(screen.getByLabelText('独立笔记正文'), { target: { value: text } })
}

describe('independent personal note editor', () => {
	it('retains each note draft across switching and unmounting', () => {
		const view = render(<PersonalNoteEditor />)
		edit('笔记a的未保存编辑')
		workspace.selectedNoteId = 'b'
		view.rerender(<PersonalNoteEditor />)
		expect(screen.getByRole('heading', { name: '笔记b' })).toBeTruthy()
		edit('笔记b的新想法')
		view.unmount()
		workspace.selectedNoteId = 'a'
		render(<PersonalNoteEditor />)
		expect((screen.getByLabelText('独立笔记正文') as HTMLTextAreaElement).value).toBe('笔记a的未保存编辑')
		expect(personalEditorDraft('b')?.text).toBe('笔记b的新想法')
		expect(hasPersonalDrafts()).toBe(true)
	})
	it('passes the original revision, keeps failed edits, and retries explicitly', async () => {
		mocks.update.mockRejectedValueOnce(new Error('disk failure'))
		render(<PersonalNoteEditor />)
		edit('值得保留的编辑')
		fireEvent.change(screen.getByLabelText('独立笔记标题'), { target: { value: '修改后的标题' } })
		fireEvent.change(screen.getByLabelText('独立笔记标签'), { target: { value: '思考，学习,思考' } })
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		await screen.findByText('笔记尚未保存到本机，编辑内容已保留，请重试。')
		expect(mocks.update).toHaveBeenCalledWith('a', { title: '修改后的标题', text: '值得保留的编辑', tags: ['思考', '学习'] }, notes[0].document.updatedAt)
		expect(personalEditorDraft('a')?.text).toBe('值得保留的编辑')
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		await screen.findByText('笔记已保存到本机')
		expect(personalEditorDraft('a')).toBeUndefined()
	})
	it('does not discard pending edits before a write succeeds or submit duplicates', async () => {
		let finish!: (value: PersonalNote) => void
		mocks.update.mockImplementation(() => new Promise<PersonalNote>((resolve) => { finish = resolve }))
		render(<PersonalNoteEditor />)
		edit('等待保存')
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		expect(mocks.update).toHaveBeenCalledOnce()
		expect(personalEditorDraft('a')?.text).toBe('等待保存')
		await act(async () => finish(notes[0]))
		expect(personalEditorDraft('a')).toBeUndefined()
	})
	it('retains conflicting content for copying instead of overwriting a newer note', async () => {
		mocks.update.mockRejectedValue({ code: 'conflict' })
		render(<PersonalNoteEditor />)
		edit('冲突时仍保留的内容')
		fireEvent.click(screen.getByRole('button', { name: '保存笔记' }))
		await screen.findByText('笔记已有更新。本次编辑已保留，请先复制你的内容，再取消编辑查看最新笔记。')
		fireEvent.click(screen.getByRole('button', { name: '复制内容' }))
		await waitFor(() => expect(mocks.clipboard).toHaveBeenCalledWith('冲突时仍保留的内容'))
		expect(personalEditorDraft('a')?.text).toBe('冲突时仍保留的内容')
	})
	it('confirms discarding and disables remote images in Markdown preview', async () => {
		render(<PersonalNoteEditor />)
		edit('**想法**\n\n![远程图片](https://example.com/private-image.png)')
		fireEvent.click(screen.getByRole('button', { name: '预览' }))
		expect(screen.getByLabelText('笔记预览').querySelector('strong')?.textContent).toBe('想法')
		expect(screen.queryByRole('img')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '取消编辑' }))
		await screen.findByRole('dialog')
		expect(personalEditorDraft('a')).toBeDefined()
		fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
		expect(personalEditorDraft('a')).toBeDefined()
		fireEvent.click(screen.getByRole('button', { name: '取消编辑' }))
		fireEvent.click(screen.getByRole('button', { name: '放弃编辑' }))
		expect(personalEditorDraft('a')).toBeUndefined()
	})
})
