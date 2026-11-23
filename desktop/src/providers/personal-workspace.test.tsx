// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyPersonalWorkspace, newPersonalNote, PersonalWorkspaceError, type WorkspaceData } from '~/lib/personal-workspace'

const store = vi.hoisted(() => ({ read: vi.fn(), mutate: vi.fn() }))
vi.mock('~/lib/personal-workspace-store', () => ({ readPersonalWorkspace: store.read, mutatePersonalWorkspace: store.mutate }))
import { PersonalWorkspaceProvider, useOptionalPersonalWorkspace, usePersonalWorkspace, type PersonalWorkspaceNavigation } from './personal-workspace'

let current!: PersonalWorkspaceNavigation
let durable: WorkspaceData
function Consumer() { current = usePersonalWorkspace(); return null }
beforeEach(() => {
	vi.clearAllMocks(); durable = emptyPersonalWorkspace()
	store.read.mockImplementation(async () => durable)
	let lane: Promise<unknown> = Promise.resolve()
	store.mutate.mockImplementation((mutate: (data: WorkspaceData) => { data: WorkspaceData; result: unknown }) => {
		const pending = lane.catch(() => undefined).then(async () => {
			const result = mutate(durable)
			durable = result.data
			return result
		})
		lane = pending
		return pending
	})
})
afterEach(cleanup)
async function fixture(initialSection: 'inbox' | null = null) {
	render(<PersonalWorkspaceProvider initialSection={initialSection}><Consumer /></PersonalWorkspaceProvider>)
	await waitFor(() => expect(current.loading).toBe(false))
}

describe('personal workspace state', () => {
	it('opens configured entry and navigates independently of media sessions', async () => {
		await fixture('inbox')
		expect(current.section).toBe('inbox')
		act(() => current.show('actions'))
		expect(current.section).toBe('actions')
		let noteId = ''
		await act(async () => { noteId = (await current.createNote({ text: '想法' })).id })
		act(() => current.openNote(noteId))
		expect(current.selectedNoteId).toBe(noteId)
		expect(current.section).toBe('note')
		act(() => current.close())
		expect(current.section).toBeNull()
		expect(current.data.notes).toHaveLength(1)
	})
	it('publishes a capture only after disk persistence succeeds and preserves failed user input outside state', async () => {
		await fixture()
		let publish!: () => void
		store.mutate.mockImplementationOnce((mutate) => new Promise((resolve) => {
			publish = () => { const result = mutate(durable); durable = result.data; resolve(result) }
		}))
		let pending!: ReturnType<PersonalWorkspaceNavigation['createNote']>
		act(() => { pending = current.createNote({ text: '尚未保存' }) })
		expect(current.data.notes).toHaveLength(0)
		await act(async () => { publish(); await pending })
		expect(current.data.notes[0].document.text).toBe('尚未保存')
		store.mutate.mockRejectedValueOnce(new PersonalWorkspaceError('write', '保存到本机失败'))
		await act(async () => { await expect(current.createNote({ text: '失败输入' })).rejects.toThrow('保存到本机失败') })
		expect(current.data.notes.map((note) => note.document.text)).toEqual(['尚未保存'])
		await act(async () => { await current.createNote({ text: '失败输入' }) })
		expect(current.data.notes).toHaveLength(2)
	})
	it('blocks writes after failed initial read and recovers only after successful reload', async () => {
		store.read.mockRejectedValueOnce(new PersonalWorkspaceError('read', '损坏文件已保留'))
		await fixture()
		expect(current.error).toBe('损坏文件已保留')
		await expect(current.createNote({ text: '不能覆盖' })).rejects.toThrow('尚未加载成功')
		expect(store.mutate).not.toHaveBeenCalled()
		await act(async () => { await current.reload(); await current.createNote({ text: '恢复后保存' }) })
		expect(current.error).toBe('')
		expect(current.data.notes[0].document.text).toBe('恢复后保存')
	})
	it('checks saved timestamp inside the mutation lane and retains the newest note on edit conflicts', async () => {
		await fixture()
		await act(async () => { await current.createNote({ text: '原文' }) })
		const original = current.data.notes[0]
		await act(async () => {
			await current.updateNote(original.id, { title: '新标题', text: '第一次修改', tags: ['思考'] }, original.document.updatedAt)
			await expect(current.updateNote(original.id, { title: '旧标题', text: '迟到的修改', tags: [] }, original.document.updatedAt)).rejects.toMatchObject({ code: 'conflict' })
		})
		expect(current.data.notes[0]).toMatchObject({ title: '新标题', document: { text: '第一次修改', tags: ['思考'] } })
	})
	it('persists related action completion/reopen and note organization without media or CLI', async () => {
		await fixture()
		await act(async () => { await current.createNote({ text: '独立想法' }) })
		const note = current.data.notes[0]
		await act(async () => { await current.organizeNote(note.id); await current.createTask('做一件事', { kind: 'note', id: note.id }) })
		expect(current.data.notes[0].state).toBe('organized')
		const action = current.data.tasks[0]
		expect(action.source).toEqual({ kind: 'note', id: note.id })
		await act(async () => { await current.toggleTask(action.id) })
		expect(current.data.tasks[0].status).toBe('done')
		await act(async () => { await current.toggleTask(action.id) })
		expect(current.data.tasks[0].status).toBe('open')
		expect(current.data.tasks[0].completedAt).toBeUndefined()
	})
	it('ignores a stale reload when a completed write has already published newer data', async () => {
		await fixture()
		let resolveRead!: (data: WorkspaceData) => void
		store.read.mockImplementationOnce(() => new Promise((done) => { resolveRead = done }))
		let resolveWrite!: () => void
		store.mutate.mockImplementationOnce((mutate) => new Promise((done) => {
			resolveWrite = () => { const result = mutate(durable); durable = result.data; done(result) }
		}))
		let capture!: Promise<unknown>
		act(() => { capture = current.createNote({ text: '最新内容' }) })
		let reload!: Promise<void>
		act(() => { reload = current.reload() })
		await act(async () => { resolveWrite(); await capture; resolveRead(emptyPersonalWorkspace()); await reload })
		expect(current.data.notes[0].document.text).toBe('最新内容')
	})
	it('blocks further writes if a later mutation discovers corrupted storage', async () => {
		await fixture()
		store.mutate.mockRejectedValueOnce(new PersonalWorkspaceError('read', '读取错误，停止保存'))
		await act(async () => { await expect(current.createTask('事情')).rejects.toThrow('停止保存') })
		expect(current.error).toBe('读取错误，停止保存')
		await expect(current.createTask('下一件事')).rejects.toThrow('尚未加载成功')
		expect(store.mutate).toHaveBeenCalledOnce()
	})
	it('loads existing personal notes after remount and supports optional context outside the shell', async () => {
		durable.notes.push(newPersonalNote(durable, { text: '已持久化的想法' }))
		await fixture()
		expect(current.data.notes[0].document.text).toBe('已持久化的想法')
		cleanup()
		let optional: unknown
		function Optional() { optional = useOptionalPersonalWorkspace(); return null }
		render(<Optional />)
		expect(optional).toBeNull()
	})
})
