// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonalNote } from '~/lib/personal-workspace'
const mocks = vi.hoisted(() => ({ workspace: vi.fn(), create: vi.fn(), organize: vi.fn(), open: vi.fn(), reload: vi.fn() }))
vi.mock('~/providers/personal-workspace', () => ({ usePersonalWorkspace: mocks.workspace }))
import PersonalInbox from './personal-inbox'
import { captureDraft, updateCaptureDraft } from './personal-editor-state'

const note: PersonalNote = { id: 'capture-note', title: '一句新的想法', origin: 'text', state: 'inbox', document: { version: 1, text: '正文内容', tags: [], collectedAnswers: [], createdAt: '2026-11-23T00:00:00Z', updatedAt: '2026-11-23T00:00:00Z' } }
let workspace: { data: { notes: PersonalNote[] }; loading: boolean; error: string; createNote: typeof mocks.create; organizeNote: typeof mocks.organize; openNote: typeof mocks.open; reload: typeof mocks.reload }

beforeEach(() => {
	vi.clearAllMocks()
	updateCaptureDraft({ text: '', error: '', saved: '', pending: false })
	workspace = { data: { notes: [note] }, loading: false, error: '', createNote: mocks.create, organizeNote: mocks.organize, openNote: mocks.open, reload: mocks.reload }
	mocks.workspace.mockImplementation(() => workspace)
	mocks.create.mockResolvedValue(note)
	mocks.organize.mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('personal inbox', () => {
	it('creates an untitled capture only after explicit save and clears after local persistence', async () => {
		let finish!: (value: PersonalNote) => void
		mocks.create.mockImplementation(() => new Promise<PersonalNote>((resolve) => { finish = resolve }))
		render(<PersonalInbox onRecord={vi.fn()} />)
		fireEvent.change(screen.getByLabelText('快速记录'), { target: { value: '不需要先想一个标题' } })
		expect(mocks.create).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '保存到收件箱' }))
		expect(mocks.create).toHaveBeenCalledWith({ text: '不需要先想一个标题', state: 'inbox' })
		expect((screen.getByLabelText('快速记录') as HTMLTextAreaElement).value).toBe('不需要先想一个标题')
		expect(screen.queryByText('已保存到本机收件箱')).toBeNull()
		await act(async () => finish(note))
		expect((screen.getByLabelText('快速记录') as HTMLTextAreaElement).value).toBe('')
		expect(screen.getByText('已保存到本机收件箱')).toBeTruthy()
	})
	it('keeps input after a failed save, including after navigating away and returning', async () => {
		mocks.create.mockRejectedValue(new Error('disk failure'))
		const view = render(<PersonalInbox onRecord={vi.fn()} />)
		fireEvent.change(screen.getByLabelText('快速记录'), { target: { value: '未保存的念头' } })
		fireEvent.click(screen.getByRole('button', { name: '保存到收件箱' }))
		await screen.findByText('记录尚未保存到本机，输入已保留，请重试。')
		view.unmount()
		render(<PersonalInbox onRecord={vi.fn()} />)
		expect((screen.getByLabelText('快速记录') as HTMLTextAreaElement).value).toBe('未保存的念头')
		mocks.create.mockResolvedValue(note)
		fireEvent.click(screen.getByRole('button', { name: '保存到收件箱' }))
		await screen.findByText('已保存到本机收件箱')
		expect(captureDraft().text).toBe('')
	})
	it('allows direct independent notes and opens the saved note without transcription', async () => {
		render(<PersonalInbox onRecord={vi.fn()} />)
		fireEvent.change(screen.getByLabelText('快速记录'), { target: { value: '已经想明白的内容' } })
		fireEvent.click(screen.getByRole('button', { name: '保存为笔记' }))
		await waitFor(() => expect(mocks.open).toHaveBeenCalledWith(note.id))
		expect(mocks.create).toHaveBeenCalledWith({ text: '已经想明白的内容', state: 'organized' })
	})
	it('finishes an in-flight save without pulling navigation back after leaving the inbox', async () => {
		let finish!: (value: PersonalNote) => void
		mocks.create.mockImplementation(() => new Promise<PersonalNote>((resolve) => { finish = resolve }))
		const view = render(<PersonalInbox onRecord={vi.fn()} />)
		fireEvent.change(screen.getByLabelText('快速记录'), { target: { value: '稍后保存的独立笔记' } })
		fireEvent.click(screen.getByRole('button', { name: '保存为笔记' }))
		view.unmount()
		await act(async () => finish(note))
		expect(mocks.open).not.toHaveBeenCalled()
		expect(captureDraft().text).toBe('')
		expect(captureDraft().saved).toBe('已保存为本机笔记')
	})
	it('protects unreadable data, keeps the editor available, and routes voice through existing capture', () => {
		workspace.error = '无法读取个人空间'
		const record = vi.fn()
		render(<PersonalInbox onRecord={record} />)
		fireEvent.change(screen.getByLabelText('快速记录'), { target: { value: '等待恢复后再保存' } })
		fireEvent.click(screen.getByRole('button', { name: '保存到收件箱' }))
		expect(mocks.create).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '语音记录' }))
		expect(record).toHaveBeenCalledOnce()
		fireEvent.click(screen.getByRole('button', { name: '重试读取个人空间' }))
		expect(mocks.reload).toHaveBeenCalledOnce()
	})
	it('organizes only the selected inbox record and preserves it when saving fails', async () => {
		mocks.organize.mockRejectedValue(new Error('disk failure'))
		render(<PersonalInbox onRecord={vi.fn()} />)
		fireEvent.click(screen.getByRole('button', { name: '整理为笔记' }))
		await screen.findByText('暂时无法整理这条记录，原内容仍在收件箱中，请重试。')
		expect(mocks.organize).toHaveBeenCalledWith(note.id)
		expect(screen.getByRole('heading', { name: note.title })).toBeTruthy()
	})
})
