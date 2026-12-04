// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createContext } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { PersonalWorkspaceProvider } from '~/providers/personal-workspace'
import { m } from '~/paraglide/messages.js'
import type { TranscriptEntry } from '~/lib/transcripts-store'
import type { Job } from '../hooks/use-transcribe-queue'
import type { Session } from '../session'
import RecentsSidebar from './recents-sidebar'

const mocks = vi.hoisted(() => ({
	useSession: vi.fn(), list: vi.fn(), read: vi.fn(), rename: vi.fn(), remove: vi.fn(), ask: vi.fn(), group: vi.fn(),
}))
vi.mock('../session', () => ({ useSession: mocks.useSession }))
vi.mock('~/components/layout', () => ({ TOGGLE_SIDEBAR_EVENT: 'test:sidebar' }))
vi.mock('~/providers/updater', () => ({ UpdaterContext: createContext({ updateApp: vi.fn(), availableUpdate: false }) }))
vi.mock('~/lib/app', () => ({ openSettingsSection: vi.fn() }))
vi.mock('~/lib/personal-workspace-store', () => ({ readPersonalWorkspace: async () => ({ version: 1, notes: [], tasks: [] }) }))
vi.mock('~/lib/transcripts-store', () => ({
	listTranscripts: mocks.list, readTranscript: mocks.read, renameTranscript: mocks.rename, deleteTranscript: mocks.remove,
	resolveProjectAudio: vi.fn().mockResolvedValue('/projects/meeting/audio.wav'), TRANSCRIPTS_CHANGED_EVENT: 'test:transcripts',
	notifyTranscriptsChanged: () => window.dispatchEvent(new Event('test:transcripts')),
}))
vi.mock('~/lib/transcript-grouping', async (original) => ({ ...(await original<typeof import('~/lib/transcript-grouping')>()), writeTranscriptGrouping: mocks.group }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: mocks.ask }))
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: vi.fn().mockResolvedValue(true) }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/path', () => ({ dirname: async (path: string) => path.slice(0, path.lastIndexOf('/')) }))
vi.mock('@tanstack/react-virtual', () => ({ useVirtualizer: ({ count }: { count: number }) => ({
	getTotalSize: () => count * 52,
	getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 52 })),
	measureElement: () => undefined,
}) }))
vi.mock('./media-source-mark', () => ({ default: () => null }))
vi.mock('./retranscribe-dialog', () => ({ default: () => null }))

const entry: TranscriptEntry = { path: '/projects/meeting/transcript.vibe.json', name: '会议', createdAt: new Date(0) }
let session: Session
function task(changes: Partial<Job> = {}): Job {
	return { id: 'task', name: '转录任务', path: '/outside/audio.wav', savedPath: entry.path,
		status: 'running', progress: 5, segments: [], ...changes }
}
function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => { resolve = done })
	return { resolve, promise }
}
function view() { return render(<TooltipProvider><RecentsSidebar /></TooltipProvider>) }
async function openMenu(name?: string) {
	await screen.findAllByRole('button', { name: m.transcriptActions() })
	const trigger = name ? within(screen.getByRole('button', { name }).parentElement!).getByRole('button', { name: m.transcriptActions() }) : screen.getByRole('button', { name: m.transcriptActions() })
	fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
	await screen.findByRole('menuitem', { name: m.rename() })
}
beforeEach(() => {
	vi.clearAllMocks()
	window.localStorage.clear()
	mocks.list.mockResolvedValue([entry])
	mocks.read.mockResolvedValue({ name: entry.name, sourcePath: '/outside/audio.wav', segments: [] })
	mocks.ask.mockResolvedValue(true)
	mocks.rename.mockResolvedValue({ ...entry, name: '新标题' })
	mocks.remove.mockResolvedValue(true)
	mocks.group.mockReset().mockResolvedValue(undefined)
	session = {
		busy: true, inputBusy: false, startNew: vi.fn(), resumeInput: vi.fn(), preference: { projectsPath: '/projects' },
		queue: { jobs: [], selectedJob: null, selectedId: null, hydrate: vi.fn(), renameJob: vi.fn(), selectJob: vi.fn(), cancelJob: vi.fn(), cancelJobs: vi.fn(), cancelAll: vi.fn() },
		proofreading: { pending: {}, cancel: vi.fn() },
	} as unknown as Session
	mocks.useSession.mockImplementation(() => session)
})
afterEach(cleanup)

it('places the only usage entry beside settings in the sidebar footer', async () => {
	render(<TooltipProvider><PersonalWorkspaceProvider><RecentsSidebar /></PersonalWorkspaceProvider></TooltipProvider>)
	await screen.findByRole('button', { name: '会议' })
	const footer = within(screen.getByRole('group', { name: '侧栏工具' }))
	const usage = footer.getByRole('button', { name: '用量' })
	expect(footer.getByRole('button', { name: m.settings() })).toBeTruthy()
	expect(screen.getAllByRole('button', { name: '用量' })).toEqual([usage])
	fireEvent.click(usage)
	expect(usage.getAttribute('aria-pressed')).toBe('true')
})

describe('project folder access', () => {
	it('shows an access error and reloads existing projects when the window regains focus', async () => {
		mocks.list.mockImplementationOnce(async (_path, onError) => {
			onError(new Error('Permission denied'))
			return []
		})
		view()
		expect((await screen.findByRole('alert')).textContent).toContain('允许 Sonatario')
		fireEvent(window, new Event('focus'))
		await screen.findByRole('button', { name: '会议' })
		expect(screen.queryByRole('alert')).toBeNull()
	})
})

describe('moving saved transcripts between groups', () => {
	const collection = { platform: 'bilibili' as const, id: 'parts:BV1Apsg6vEhi', title: '易经课程', url: 'https://www.bilibili.com/video/BV1Apsg6vEhi/', index: 2 }
	const grouped: TranscriptEntry = { ...entry, path: '/projects/course/transcript.vibe.json', name: '第二课', collection }
	const target = { id: `collection:bilibili:${collection.id}`, title: collection.title }
	it('moves a standalone transcript into an existing collapsed group and opens that group', async () => {
		window.localStorage.setItem('vibe_recent_collections_collapsed', JSON.stringify([target.id]))
		mocks.list.mockResolvedValue([entry, grouped])
		mocks.group.mockImplementation(async (_path, grouping) => { mocks.list.mockResolvedValue([{ ...entry, grouping }, grouped]) })
		view()
		await screen.findByRole('button', { name: '会议' })
		await openMenu('会议')
		fireEvent.click(screen.getByRole('menuitem', { name: '移动到分组' }))
		const popup = await screen.findByRole('dialog', { name: '移动到分组' })
		fireEvent.click(within(popup).getByRole('radio', { name: /易经课程/ }))
		fireEvent.click(within(popup).getByRole('button', { name: '移动' }))
		await waitFor(() => expect(mocks.group).toHaveBeenCalledExactlyOnceWith(entry.path, { group: target, order: expect.any(Number) }))
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
		expect(screen.getByRole('button', { name: /易经课程/ }).getAttribute('aria-expanded')).toBe('true')
		expect(screen.getByText('2 篇')).toBeTruthy()
		expect(mocks.rename).not.toHaveBeenCalled()
		expect(mocks.remove).not.toHaveBeenCalled()
	})
	it('removes an auto-grouped transcript without changing its source collection', async () => {
		mocks.list.mockResolvedValue([grouped])
		mocks.group.mockImplementation(async (_path, grouping) => { mocks.list.mockResolvedValue([{ ...grouped, grouping }]) })
		view()
		await openMenu()
		fireEvent.click(screen.getByRole('menuitem', { name: '移动到分组' }))
		const popup = await screen.findByRole('dialog')
		fireEvent.click(within(popup).getByRole('radio', { name: /不分组/ }))
		fireEvent.click(within(popup).getByRole('button', { name: '移出分组' }))
		await waitFor(() => expect(mocks.group).toHaveBeenCalledWith(grouped.path, { group: null, order: expect.any(Number) }))
		await waitFor(() => expect(screen.queryByRole('button', { name: /易经课程/ })).toBeNull())
		expect(grouped.collection).toEqual(collection)
		expect(screen.getByRole('button', { name: '第二课' })).toBeTruthy()
	})
	it('keeps the move dialog open if a task starts using the project before confirmation', async () => {
		mocks.list.mockResolvedValue([entry, grouped])
		const rendered = view()
		await screen.findByRole('button', { name: '会议' })
		await openMenu('会议')
		fireEvent.click(screen.getByRole('menuitem', { name: '移动到分组' }))
		const popup = await screen.findByRole('dialog')
		fireEvent.click(within(popup).getByRole('radio', { name: /易经课程/ }))
		session = { ...session, queue: { ...session.queue, jobs: [task({ savedPath: undefined, path: '/projects/meeting/audio.wav' })] } }
		rendered.rerender(<TooltipProvider><RecentsSidebar /></TooltipProvider>)
		fireEvent.click(within(popup).getByRole('button', { name: '移动' }))
		await screen.findByRole('alert')
		expect(mocks.group).not.toHaveBeenCalled()
	})
})

describe('historical project mutations during transcription', () => {
	it.each([
		{ savedPath: entry.path },
		{ savedPath: undefined, path: '/projects/meeting/audio.wav' },
		{ savedPath: undefined, path: '/projects/meeting/sub/../audio.wav', status: 'queued' as const },
	])('keeps the active project browsable while disabling its rename/delete actions (%j)', async (changes) => {
		session.queue.jobs = [task(changes)]
		view()
		if (session.queue.jobs[0].savedPath === entry.path) {
			fireEvent.click(screen.getByRole('button', { name: /^转录任务/ }))
			expect(session.queue.selectJob).toHaveBeenCalledWith('task')
			expect(screen.queryByRole('button', { name: m.transcriptActions() })).toBeNull()
			return
		}
		const open = await screen.findByRole('button', { name: '会议' })
		expect(open.hasAttribute('disabled')).toBe(false)
		fireEvent.click(open)
		await waitFor(() => expect(session.queue.hydrate).toHaveBeenCalled())
		await openMenu()
		expect(screen.getByRole('menuitem', { name: m.rename() }).getAttribute('aria-disabled')).toBe('true')
		expect(screen.getByRole('menuitem', { name: m.delete() }).getAttribute('aria-disabled')).toBe('true')
		expect(screen.getByRole('menuitem', { name: m.showInFolder() }).getAttribute('aria-disabled')).not.toBe('true')
	})

	it.each([
		{ savedPath: '/projects/meeting-other/transcript.vibe.json', path: '/projects/meeting-other/audio.wav' },
		{ status: 'done' as const },
		{ savedPath: undefined, path: '/projects/meeting/../different/audio.wav' },
	])('keeps unrelated or completed projects editable (%j)', async (changes) => {
		session.queue.jobs = [task(changes)]
		view()
		await openMenu()
		expect(screen.getByRole('menuitem', { name: m.rename() }).getAttribute('aria-disabled')).not.toBe('true')
		expect(screen.getByRole('menuitem', { name: m.delete() }).getAttribute('aria-disabled')).not.toBe('true')
	})

	it('rechecks the latest tasks after the delete confirmation resolves', async () => {
		const confirmation = deferred<boolean>()
		mocks.ask.mockReturnValueOnce(confirmation.promise)
		const rendered = view()
		await openMenu()
		fireEvent.click(screen.getByRole('menuitem', { name: m.delete() }))
		expect(mocks.ask).toHaveBeenCalledOnce()
		session = { ...session, queue: { ...session.queue, jobs: [task()] } }
		rendered.rerender(<TooltipProvider><RecentsSidebar /></TooltipProvider>)
		await act(async () => { confirmation.resolve(true); await confirmation.promise })
		expect(mocks.remove).not.toHaveBeenCalled()
		expect(session.proofreading.cancel).not.toHaveBeenCalled()
	})

	it('rechecks the latest tasks when committing an already open rename editor', async () => {
		const rendered = view()
		await openMenu()
		fireEvent.click(screen.getByRole('menuitem', { name: m.rename() }))
		const input = screen.getByRole('textbox', { name: m.transcriptName() })
		fireEvent.change(input, { target: { value: '新标题' } })
		session = { ...session, queue: { ...session.queue, jobs: [task({ savedPath: undefined, path: '/projects/meeting/audio.wav' })] } }
		rendered.rerender(<TooltipProvider><RecentsSidebar /></TooltipProvider>)
		fireEvent.keyDown(input, { key: 'Enter' })
		expect(mocks.rename).not.toHaveBeenCalled()
		expect(session.queue.renameJob).not.toHaveBeenCalled()
	})
})

describe('tasks in the left sidebar', () => {
	it('groups saved and running collection members with collapsible headers', async () => {
		const collection = { platform: 'bilibili' as const, id: 'season:1:2', title: '公开课合集', url: 'https://space.bilibili.com/1/lists/2?type=season', index: 1 }
		mocks.list.mockResolvedValue([{ ...entry, name: '第一课', collection }])
		session.queue.jobs = [task({ id: 'second', savedPath: undefined, name: '第二课', collection: { ...collection, index: 2 } })]
		view()
		const header = await screen.findByRole('button', { name: /公开课合集/ })
		expect(header.getAttribute('aria-expanded')).toBe('true')
		expect(screen.queryByRole('region', { name: '本次转录任务' })).toBeNull()
		expect(screen.getByText('2 篇 · 1 篇处理中')).toBeTruthy()
		fireEvent.click(header)
		expect(screen.queryByRole('button', { name: /^第一课/ })).toBeNull()
		expect(screen.queryByRole('button', { name: /^第二课/ })).toBeNull()
		fireEvent.change(screen.getByPlaceholderText(m.searchRecents()), { target: { value: '第二课' } })
		fireEvent.click(screen.getByRole('button', { name: /^第二课/ }))
		expect(session.queue.selectJob).toHaveBeenCalledWith('second')
	})

	it('shows each task’s own cloud stage or local progress and cancels only the chosen task', () => {
		session.queue.jobs = [
			task({ id: 'cloud', savedPath: undefined, name: '云任务', cloudStage: 'uploading', cloudProgress: 35 }),
			task({ id: 'local', savedPath: undefined, name: '本地任务', progress: 62 }),
			task({ id: 'waiting', savedPath: undefined, name: '排队任务', status: 'queued' }),
		]
		view()
		const tasks = screen.getByRole('region', { name: '本次转录任务' })
		expect(within(tasks).getByText(/35%/)).toBeTruthy()
		expect(within(tasks).getByText(/62%/)).toBeTruthy()
		fireEvent.click(within(tasks).getByRole('button', { name: '取消 排队任务' }))
		expect(session.queue.cancelJob).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: /^确定取消$/ }))
		expect(session.queue.cancelJobs).toHaveBeenCalledExactlyOnceWith(['waiting'])
		expect(session.queue.selectJob).not.toHaveBeenCalled()
		expect(session.queue.cancelAll).not.toHaveBeenCalled()
	})

	it('keeps cancel-all available while one task is cancelling and others remain', () => {
		session.queue.jobs = [task({ id: 'a', cancelling: true }), task({ id: 'b', savedPath: undefined, name: '另一任务', status: 'queued' })]
		view()
		const cancelAll = screen.getByRole('button', { name: '取消全部' })
		expect(cancelAll.hasAttribute('disabled')).toBe(false)
		expect(screen.getByRole('button', { name: '取消 转录任务' }).hasAttribute('disabled')).toBe(true)
		fireEvent.click(cancelAll)
		expect(session.queue.cancelJob).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: /^确定取消$/ }))
		expect(session.queue.cancelJobs).toHaveBeenCalledExactlyOnceWith(['b'])
		expect(session.queue.cancelAll).not.toHaveBeenCalled()
	})

	it('returns to failed or active input without clearing it or cancelling transcription', () => {
		const selected = task({ status: 'done', name: '已完成的文稿' })
		session.queue.jobs = [selected]
		session.queue.selectedJob = selected
		session.composer = { text: '保留的分享文案', files: [], items: [{ id: 'other', kind: 'url', label: 'B 站', stage: 'error', error: 'HTTP 412' }], preparing: false } as unknown as Session['composer']
		view()
		fireEvent.click(screen.getByRole('button', { name: '返回待处理输入' }))
		expect(session.resumeInput).toHaveBeenCalledOnce()
		expect(session.composer.text).toBe('保留的分享文案')
		expect(session.queue.cancelJob).not.toHaveBeenCalled()
		expect(session.startNew).not.toHaveBeenCalled()
	})

	it('shows a saved active task once, then returns the completed project to recents', async () => {
		session.queue.jobs = [task()]
		const rendered = view()
		await waitFor(() => expect(mocks.list).toHaveBeenCalled())
		expect(screen.getByRole('button', { name: /^转录任务/ })).toBeTruthy()
		expect(screen.queryByRole('button', { name: '会议' })).toBeNull()
		session = { ...session, queue: { ...session.queue, jobs: [task({ status: 'done' })] } }
		rendered.rerender(<TooltipProvider><RecentsSidebar /></TooltipProvider>)
		expect(screen.getByRole('button', { name: '会议' })).toBeTruthy()
		expect(screen.queryByRole('region', { name: '本次转录任务' })).toBeNull()
	})

	it.each(['done', 'error', 'cancelled'] as const)('keeps an unsaved %s task accessible without an extra column', (status) => {
		session.queue.jobs = [task({ status, savedPath: undefined })]
		view()
		fireEvent.click(screen.getByRole('button', { name: /^转录任务/ }))
		expect(session.queue.selectJob).toHaveBeenCalledWith('task')
		expect(screen.queryByRole('button', { name: '取消 转录任务' })).toBeNull()
	})
})
