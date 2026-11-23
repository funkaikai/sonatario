// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskSource } from '~/lib/personal-workspace'

const mocks = vi.hoisted(() => ({ optional: vi.fn(), createTask: vi.fn() }))
vi.mock('~/providers/personal-workspace', () => ({ useOptionalPersonalWorkspace: mocks.optional }))
import NoteTaskAction from './note-task-action'
import { actionDraft, actionSourceKey, setActionDraft } from './personal-actions'

const source: TaskSource = { kind: 'transcript', path: '/projects/talk/transcript.vibe.json', title: '笔记标题' }
beforeEach(() => {
	vi.clearAllMocks()
	setActionDraft(actionSourceKey(source), '')
	setActionDraft('note:note-one', '')
	mocks.optional.mockReturnValue({ data: { notes: [{ id: 'note-one', title: '我的独立笔记' }], tasks: [] }, loading: false, error: null, createTask: mocks.createTask })
	mocks.createTask.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); setActionDraft(actionSourceKey(source), ''); setActionDraft('note:note-one', '') })

describe('note task action', () => {
	it('does not appear without a personal workspace provider', () => {
		mocks.optional.mockReturnValue(null)
		const view = render(<NoteTaskAction source={source} />)
		expect(view.container.innerHTML).toBe('')
	})
	it('retains typed text after closing and failed save, and retries with the original source', async () => {
		mocks.createTask.mockRejectedValueOnce(new Error('disk full'))
		render(<NoteTaskAction source={source} />)
		fireEvent.click(screen.getByRole('button', { name: '添加待办' }))
		expect((screen.getByLabelText('待办内容') as HTMLTextAreaElement).value).toBe('')
		fireEvent.change(screen.getByLabelText('待办内容'), { target: { value: '根据笔记写一份总结' } })
		fireEvent.click(screen.getByRole('button', { name: '稍后再写' }))
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
		fireEvent.click(screen.getByRole('button', { name: '添加待办' }))
		expect((screen.getByLabelText('待办内容') as HTMLTextAreaElement).value).toBe('根据笔记写一份总结')
		fireEvent.click(screen.getByRole('button', { name: '保存关联待办' }))
		await screen.findByText('待办未保存，输入已保留。请重试。')
		expect(actionDraft(actionSourceKey(source))).toBe('根据笔记写一份总结')
		fireEvent.click(screen.getByRole('button', { name: '保存关联待办' }))
		await screen.findByText('关联待办已保存，可在“行动”中查看。')
		expect(mocks.createTask).toHaveBeenNthCalledWith(2, '根据笔记写一份总结', source)
		expect(actionDraft(actionSourceKey(source))).toBe('')
	})
	it('prevents duplicate save until it finishes and does not move another note draft into this source', async () => {
		let finish!: () => void
		mocks.createTask.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve }))
		const view = render(<NoteTaskAction source={source} />)
		fireEvent.click(screen.getByRole('button', { name: '添加待办' }))
		fireEvent.change(screen.getByLabelText('待办内容'), { target: { value: '整理演讲笔记' } })
		const form = screen.getByRole('button', { name: '保存关联待办' }).closest('form')!
		fireEvent.submit(form)
		fireEvent.submit(form)
		expect(mocks.createTask).toHaveBeenCalledOnce()
		view.rerender(<NoteTaskAction source={{ kind: 'note', id: 'note-one' }} />)
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
		fireEvent.click(screen.getByRole('button', { name: '添加待办' }))
		fireEvent.change(screen.getByLabelText('待办内容'), { target: { value: '继续推敲我的观点' } })
		await act(async () => finish())
		expect(screen.getByRole('dialog')).toBeTruthy()
		expect((screen.getByLabelText('待办内容') as HTMLTextAreaElement).value).toBe('继续推敲我的观点')
		expect(actionDraft(actionSourceKey(source))).toBe('')
		fireEvent.click(screen.getByRole('button', { name: '保存关联待办' }))
		expect(mocks.createTask).toHaveBeenLastCalledWith('继续推敲我的观点', { kind: 'note', id: 'note-one' })
		await act(async () => finish())
	})
})
