// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionTask, PersonalNote } from '~/lib/personal-workspace'

const mocks = vi.hoisted(() => ({ workspace: vi.fn(), createTask: vi.fn(), toggleTask: vi.fn(), openNote: vi.fn(), openTranscript: vi.fn(), reload: vi.fn() }))
vi.mock('~/providers/personal-workspace', () => ({ usePersonalWorkspace: mocks.workspace }))
import PersonalActions, { actionDraft, hasUnsavedActionDrafts, setActionDraft } from './personal-actions'

const stamp = '2026-11-23T10:00:00Z'
const note: PersonalNote = { id: 'note-one', title: '阅读后想做的事', state: 'organized', origin: 'text', document: { version: 1, text: '笔记正文', tags: [], createdAt: stamp, updatedAt: stamp, collectedAnswers: [] } }
const tasks: ActionTask[] = [
	{ id: 'one', text: '查阅原始论文', status: 'open', source: { kind: 'note', id: note.id }, createdAt: stamp, updatedAt: stamp },
	{ id: 'two', text: '复习演讲内容', status: 'done', source: { kind: 'transcript', path: '/projects/talk/transcript.vibe.json', title: '周末演讲' }, createdAt: stamp, updatedAt: stamp, completedAt: stamp },
]
let workspace: { data: { version: 1; notes: PersonalNote[]; tasks: ActionTask[] }; loading: boolean; error: string | null; createTask: typeof mocks.createTask; toggleTask: typeof mocks.toggleTask; openNote: typeof mocks.openNote; reload: typeof mocks.reload }
beforeEach(() => {
	vi.clearAllMocks()
	setActionDraft('actions', '')
	workspace = { data: { version: 1, notes: [note], tasks }, loading: false, error: null, createTask: mocks.createTask, toggleTask: mocks.toggleTask, openNote: mocks.openNote, reload: mocks.reload }
	mocks.workspace.mockImplementation(() => workspace)
	mocks.createTask.mockResolvedValue(undefined)
	mocks.toggleTask.mockResolvedValue(undefined)
	mocks.openTranscript.mockResolvedValue(undefined)
	mocks.reload.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); setActionDraft('actions', '') })

describe('personal actions', () => {
	it('retains an action across navigation and disk failure, then saves it once on retry', async () => {
		mocks.createTask.mockRejectedValueOnce(new Error('disk full'))
		const view = render(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		fireEvent.change(screen.getByLabelText('添加待办'), { target: { value: '  整理今天的\n想法  ' } })
		view.unmount()
		render(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		expect((screen.getByLabelText('添加待办') as HTMLTextAreaElement).value).toBe('  整理今天的\n想法  ')
		fireEvent.click(screen.getByRole('button', { name: '保存待办' }))
		await screen.findByText('待办未保存，输入已保留。请重试。')
		expect(hasUnsavedActionDrafts()).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '保存待办' }))
		await screen.findByText('待办已保存到本机。')
		expect(mocks.createTask).toHaveBeenNthCalledWith(1, '整理今天的 想法')
		expect(mocks.createTask).toHaveBeenCalledTimes(2)
		expect(actionDraft('actions')).toBe('')
		expect(hasUnsavedActionDrafts()).toBe(false)
	})
	it('blocks repeated creates while a disk write remains pending, including across remounts', async () => {
		let finish!: () => void
		mocks.createTask.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve }))
		const view = render(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		fireEvent.change(screen.getByLabelText('添加待办'), { target: { value: '写一段观察' } })
		fireEvent.submit(screen.getByRole('button', { name: '保存待办' }).closest('form')!)
		view.unmount()
		render(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		expect((screen.getByRole('button', { name: '正在保存…' }) as HTMLButtonElement).disabled).toBe(true)
		fireEvent.submit(screen.getByRole('button', { name: '正在保存…' }).closest('form')!)
		expect(mocks.createTask).toHaveBeenCalledTimes(1)
		await act(async () => finish())
		expect(actionDraft('actions')).toBe('')
	})
	it('filters completed actions, reopens them deliberately and navigates back to note or transcript', async () => {
		render(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		expect(screen.queryByText('复习演讲内容')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '打开来源：阅读后想做的事' }))
		expect(mocks.openNote).toHaveBeenCalledWith(note.id)
		fireEvent.click(screen.getByRole('button', { name: /^已完成/ }))
		expect(screen.queryByText('查阅原始论文')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '打开来源：周末演讲' }))
		expect(mocks.openTranscript).toHaveBeenCalledWith('/projects/talk/transcript.vibe.json')
		fireEvent.click(screen.getByRole('checkbox', { name: '重新打开待办：复习演讲内容' }))
		await screen.findByText('待办已重新打开。')
		expect(mocks.toggleTask).toHaveBeenCalledWith('two')
	})
	it('reports unavailable note and transcript sources without dropping the action', async () => {
		workspace.data = { ...workspace.data, notes: [] }
		mocks.openTranscript.mockRejectedValue(new Error('missing file'))
		render(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		fireEvent.click(screen.getByRole('button', { name: '打开来源：关联笔记' }))
		expect(screen.getByText('关联笔记暂时找不到，待办仍已保留。')).toBeTruthy()
		expect(mocks.openNote).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: /^已完成/ }))
		fireEvent.click(screen.getByRole('button', { name: '打开来源：周末演讲' }))
		await screen.findByText('关联文稿暂时无法打开，请检查原文件是否已移动。待办仍已保留。')
		expect(screen.getByText('复习演讲内容')).toBeTruthy()
	})
	it('keeps checkbox status unchanged when a write fails and blocks repeated pending toggles', async () => {
		let fail!: (reason: Error) => void
		mocks.toggleTask.mockImplementation(() => new Promise<void>((_, reject) => { fail = reject }))
		render(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		const checkbox = screen.getByRole('checkbox', { name: '完成待办：查阅原始论文' })
		fireEvent.click(checkbox)
		fireEvent.click(checkbox)
		expect(mocks.toggleTask).toHaveBeenCalledTimes(1)
		expect(checkbox.getAttribute('aria-checked')).toBe('false')
		await act(async () => fail(new Error('disk error')))
		await screen.findByText('状态未能保存，待办保持原样。请重试。')
		expect(checkbox.getAttribute('aria-checked')).toBe('false')
	})
	it('blocks new writes on read failure and validates long and blank inputs', async () => {
		workspace.error = 'corrupt file'
		const view = render(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		expect((screen.getByRole('button', { name: '保存待办' }) as HTMLButtonElement).disabled).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
		await waitFor(() => expect(mocks.reload).toHaveBeenCalledOnce())
		workspace.error = null
		view.rerender(<PersonalActions onOpenTranscript={mocks.openTranscript} />)
		fireEvent.change(screen.getByLabelText('添加待办'), { target: { value: '字'.repeat(2001) } })
		expect(screen.getByText('待办不能超过 2000 字')).toBeTruthy()
		fireEvent.submit(screen.getByRole('button', { name: '保存待办' }).closest('form')!)
		fireEvent.change(screen.getByLabelText('添加待办'), { target: { value: '   ' } })
		fireEvent.submit(screen.getByRole('button', { name: '保存待办' }).closest('form')!)
		expect(mocks.createTask).not.toHaveBeenCalled()
	})
})
