// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createContext, useContext, useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MainPage from './page'
import { useNotebook } from '~/providers/notebook'
import { usePersonalWorkspace } from '~/providers/personal-workspace'
import { TooltipProvider } from '~/components/ui/tooltip'
import { PersonalEntries, UsageSidebarEntry } from './components/personal-navigation'

vi.mock('~/lib/personal-workspace-store', () => ({ readPersonalWorkspace: async () => ({ version: 1, notes: [], tasks: [] }) }))

const mocks = vi.hoisted(() => ({ useSession: vi.fn() }))
vi.mock('./session', () => ({
	useSession: mocks.useSession,
	SessionProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('~/components/layout', () => ({
	SIDEBAR_STORAGE_KEY: 'test:sidebar',
	TOGGLE_SIDEBAR_EVENT: 'test:toggle-sidebar',
	default: ({ children, sidebar, bottomBar, focusBottomBar, workspaceOverlay }: {
		children: ReactNode; sidebar: ReactNode; bottomBar: ReactNode; focusBottomBar?: boolean; workspaceOverlay?: ReactNode
	}) => (
		<div>
			{sidebar}
			<div aria-hidden={workspaceOverlay ? true : undefined} inert={workspaceOverlay ? true : undefined}>
				<main hidden={focusBottomBar}>{children}</main>
				{bottomBar}
			</div>
			{workspaceOverlay}
		</div>
	),
}))
vi.mock('./components/idle-hero', () => ({
	MediaInputProgress: () => <div data-testid="composer-progress">输入处理提示</div>,
	default: () => {
		const { queue, composer } = mocks.useSession()
		return <><button onClick={queue.enqueue}>导入音频</button>{composer && <div data-testid="composer-progress">输入处理提示</div>}</>
	},
}))
vi.mock('./components/session-view', () => ({
	default: () => {
		const { queue, startNew } = mocks.useSession()
		return (
			<div data-testid="session-view">
				<button disabled={!queue.selectedJob}>导出</button>
				<button onClick={startNew}>新建</button>
				{queue.selectedJob && <p>{queue.selectedJob.name}</p>}
			</div>
		)
	},
}))
vi.mock('./components/recents-sidebar', () => ({
	default: () => {
		const session = mocks.useSession()
		const notebook = useNotebook()
		const personal = usePersonalWorkspace()
		return <><PersonalEntries /><button onClick={notebook.show}>打开笔记库</button><button onClick={() => { personal.close(); session.startNew() }}>侧栏新建</button><button onClick={() => { personal.close(); session.resumeInput() }}>返回待处理输入</button>
			{session.queue.jobs.map((job: TestJob) => <button key={job.id} onClick={() => { personal.close(); session.queue.selectJob(job.id) }}>查看{job.name}</button>)}
			<TooltipProvider><UsageSidebarEntry /></TooltipProvider></>
	},
}))
vi.mock('./components/transcript-audio', () => ({ default: () => null }))
vi.mock('./components/notebook-library', () => ({ default: () => {
	const notebook = useNotebook()
	return <section aria-label="笔记库"><button onClick={notebook.close}>返回文稿</button></section>
} }))
vi.mock('~/providers/favorites', () => ({ FavoritesProvider: ({ children }: { children: ReactNode }) => children }))
vi.mock('./components/favorites-dialog', () => ({ default: () => null }))
vi.mock('./components/media-collection-dialog', () => ({ default: () => null }))
vi.mock('./components/transcript-chat', () => ({ default: ({ onFocusChange }: { onFocusChange: (value: boolean) => void }) => <div data-testid="document-chat">文稿对话
	<button onClick={() => onFocusChange(true)}>专注对话</button><button onClick={() => onFocusChange(false)}>返回原文</button></div> }))
vi.mock('./components/process-workspace', () => ({ default: ({ children, renderLayout }: { children: ReactNode; renderLayout: (content: ReactNode, actions: ReactNode) => ReactNode }) => renderLayout(<div data-testid="process-workspace">{children}</div>, null) }))

type Status = 'cancelled' | 'done' | 'running'
interface TestJob {
	id: string
	name: string
	status: Status
}
interface TestSession {
	mode: 'idle' | 'working' | 'done'
	dragging: boolean
	queue: { jobs: TestJob[]; selectedJob: TestJob | null; selectedId: string | null; enqueue: () => void; selectJob: (id: string) => void }
	startNew: () => void
	resumeInput: () => void
	composer?: { preparing: boolean; deciding?: boolean; files: { name: string; path: string }[]; items: { id: string; stage: string; error?: string }[]; notice: string | null; error?: string | null }
	recording?: { isRecording: boolean }
	realtime?: { starting: boolean; finalizing: boolean }
}
const Context = createContext<TestSession | null>(null)

function Fixture({ status, hasNotice = false, background = 'none', live = 'none' }: { status: Status; hasNotice?: boolean; background?: 'none' | 'failure' | 'preparing' | 'deciding' | 'files'; live?: 'none' | 'recording' | 'connecting' | 'finalizing' }) {
	const [jobs, setJobs] = useState<TestJob[]>([{ id: 'old', name: '原任务', status }])
	const [selectedId, setSelectedId] = useState<string | null>('old')
	const session: TestSession = {
		mode: jobs.length === 0 ? 'idle' : jobs.some((job) => job.status === 'running') ? 'working' : 'done',
		dragging: false,
		recording: { isRecording: live === 'recording' },
		realtime: { starting: live === 'connecting', finalizing: live === 'finalizing' },
		queue: {
			jobs,
			selectedId,
			selectedJob: jobs.find((job) => job.id === selectedId) ?? null,
			selectJob: setSelectedId,
			enqueue: () => {
				setJobs((all) => [...all, { id: 'new', name: '新任务', status: 'running' }])
				setSelectedId('new')
			},
		},
		startNew: () => setSelectedId(null),
		resumeInput: () => setSelectedId(null),
		composer: hasNotice || background !== 'none' ? { preparing: background === 'preparing', deciding: background === 'deciding',
			files: background === 'files' ? [{ name: '其他音频', path: '/other.wav' }] : [],
			items: background === 'failure' ? [{ id: 'other', stage: 'error', error: 'HTTP 412' }] : [],
			notice: hasNotice ? '请补充视频链接' : null } : undefined,
	}
	return (
		<Context.Provider value={session}>
			<button onClick={session.queue.enqueue}>模拟后台任务更新</button>
			<MainPage />
		</Context.Provider>
	)
}

beforeEach(() => {
	mocks.useSession.mockImplementation(() => useContext(Context))
	window.localStorage.clear()
})
afterEach(cleanup)

function renderReader(component: ReactNode) {
	const result = render(component)
	fireEvent.click(screen.getByRole('button', { name: '查看原任务' }))
	return result
}

describe('starting a new transcription session', () => {
	it('starts in the personal inbox without mounting the media reader or chat', () => {
		render(<Fixture status="done" />)
		expect(screen.getByRole('region', { name: '收件箱' })).toBeTruthy()
		expect(screen.queryByTestId('session-view')).toBeNull()
		expect(screen.queryByTestId('document-chat')).toBeNull()
	})
	it('keeps the inbox open when a background job changes the queue selection', () => {
		render(<Fixture status="running" />)
		fireEvent.click(screen.getByRole('button', { name: '模拟后台任务更新' }))
		expect(screen.getByRole('region', { name: '收件箱' })).toBeTruthy()
		expect(screen.queryByTestId('session-view')).toBeNull()
	})
	it('uses the main pane for the library and restores the selected reader and chat on return', () => {
		renderReader(<Fixture status="done" />)
		fireEvent.click(screen.getByRole('button', { name: '打开笔记库' }))
		expect(screen.getByRole('region', { name: '笔记库' })).toBeTruthy()
		expect(screen.queryByTestId('session-view')).toBeNull()
		expect(screen.queryByTestId('document-chat')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '返回文稿' }))
		expect(screen.getByText('原任务')).toBeTruthy()
		expect(screen.getByTestId('document-chat')).toBeTruthy()
	})
	it.each(['返回', '用量'])('keeps the same reader and reading position when leaving usage via %s', (exit) => {
		renderReader(<Fixture status="done" />)
		const reader = screen.getByTestId('session-view')
		reader.scrollTop = 740
		const usage = screen.getByRole('button', { name: '用量' })
		fireEvent.click(usage)
		expect(usage.getAttribute('aria-pressed')).toBe('true')
		expect(screen.getByRole('region', { name: 'Token 用量' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: '导出' })).toBeNull()
		expect(screen.queryByRole('button', { name: '专注对话' })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: exit }))
		expect(usage.getAttribute('aria-pressed')).toBe('false')
		expect(screen.queryByRole('region', { name: 'Token 用量' })).toBeNull()
		expect(screen.getByRole('button', { name: '导出' })).toBeTruthy()
		expect(screen.getByTestId('session-view')).toBe(reader)
		expect(reader.scrollTop).toBe(740)
		expect(screen.getByTestId('document-chat')).toBeTruthy()
	})
	it('returns to the same inbox or library that opened usage', () => {
		render(<Fixture status="done" />)
		const inbox = screen.getByRole('region', { name: '收件箱' })
		fireEvent.click(screen.getByRole('button', { name: '用量' }))
		fireEvent.click(screen.getByRole('button', { name: '返回' }))
		expect(screen.getByRole('region', { name: '收件箱' })).toBe(inbox)

		fireEvent.click(screen.getByRole('button', { name: '查看原任务' }))
		fireEvent.click(screen.getByRole('button', { name: '打开笔记库' }))
		const library = screen.getByRole('region', { name: '笔记库' })
		fireEvent.click(screen.getByRole('button', { name: '用量' }))
		fireEvent.click(screen.getByRole('button', { name: '用量' }))
		expect(screen.getByRole('region', { name: '笔记库' })).toBe(library)
	})
	it('leaves usage immediately when a different sidebar destination is selected', () => {
		render(<Fixture status="done" />)
		fireEvent.click(screen.getByRole('button', { name: '用量' }))
		fireEvent.click(screen.getByRole('button', { name: '查看原任务' }))
		expect(screen.queryByRole('region', { name: 'Token 用量' })).toBeNull()
		expect(screen.getByText('原任务')).toBeTruthy()
	})
	it('hides the mounted reader and process workspace while chat is focused and restores them', () => {
		renderReader(<Fixture status="done" />)
		const reader = screen.getByTestId('session-view')
		fireEvent.click(screen.getByRole('button', { name: '专注对话' }))
		expect(screen.getByRole('main', { hidden: true }).hidden).toBe(true)
		expect(screen.getByTestId('session-view')).toBe(reader)
		expect(screen.getByTestId('document-chat')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '返回原文' }))
		expect(screen.getByRole('main').hidden).toBe(false)
		fireEvent.click(screen.getByRole('button', { name: '专注对话' }))
		fireEvent.click(screen.getByRole('button', { name: '侧栏新建' }))
		expect(screen.getByRole('main').hidden).toBe(false)
		expect(screen.getByRole('button', { name: '导入音频' })).toBeTruthy()
	})
	it('keeps the unified sidebar open after submitting a second task', () => {
		renderReader(<Fixture status="running" />)
		fireEvent.click(screen.getByRole('button', { name: /^新建$/ }))
		fireEvent.click(screen.getByRole('button', { name: '导入音频' }))
		expect(screen.getByRole('button', { name: '侧栏新建' })).toBeTruthy()
		expect(window.localStorage.getItem('test:sidebar')).not.toBe('collapsed')
	})

	it('opens a fresh composer while a background task remains in progress', () => {
		renderReader(<Fixture status="running" />)
		fireEvent.click(screen.getByRole('button', { name: /^新建$/ }))
		expect(screen.getByRole('button', { name: '导入音频' })).toBeTruthy()
		expect(screen.queryByTestId('session-view')).toBeNull()
		expect(screen.queryByTestId('document-chat')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '导入音频' }))
		expect(screen.getByText('新任务')).toBeTruthy()
	})

	it.each(['recording', 'connecting', 'finalizing'] as const)('shows the recording panel above an existing result while %s', (live) => {
		renderReader(<Fixture status="done" live={live} />)
		expect(screen.getByRole('button', { name: '导入音频' })).toBeTruthy()
		expect(screen.queryByTestId('session-view')).toBeNull()
	})
	it('keeps input guidance on the input page and restores it without clearing the selected result', () => {
		renderReader(<Fixture status="done" hasNotice />)
		expect(screen.queryByTestId('composer-progress')).toBeNull()
		expect(screen.getByTestId('session-view')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '返回待处理输入' }))
		expect(screen.getByTestId('composer-progress')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '查看原任务' }))
		expect(screen.queryByTestId('composer-progress')).toBeNull()
		expect(screen.getByText('原任务')).toBeTruthy()
	})
	it.each(['failure', 'preparing', 'deciding', 'files'] as const)('keeps the selected transcript and document chat visible while another input has %s', (background) => {
		renderReader(<Fixture status="running" background={background} />)
		expect(screen.getByTestId('session-view')).toBeTruthy()
		expect(screen.getByTestId('document-chat')).toBeTruthy()
		expect(screen.queryByTestId('composer-progress')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '返回待处理输入' }))
		expect(screen.getByTestId('composer-progress')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '查看原任务' }))
		expect(screen.getByText('原任务')).toBeTruthy()
		expect(screen.queryByTestId('composer-progress')).toBeNull()
	})
	it.each(['cancelled', 'done'] as const)('returns directly to import after a %s job, then opens a new task', (status) => {
		renderReader(<Fixture status={status} />)
		expect(screen.getByText('原任务')).toBeTruthy()
		expect(screen.getByTestId('document-chat')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: /^新建$/ }))
		expect(screen.getByRole('button', { name: '导入音频' })).toBeTruthy()
		expect(screen.queryByTestId('session-view')).toBeNull()
		expect(screen.queryByTestId('document-chat')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '导入音频' }))
		expect(screen.getByText('新任务')).toBeTruthy()
		expect(screen.getByTestId('document-chat')).toBeTruthy()
		expect(screen.queryByRole('button', { name: '导入音频' })).toBeNull()
	})

	it('also resets through the sidebar after a cancelled task', () => {
		renderReader(<Fixture status="cancelled" />)
		fireEvent.click(screen.getByRole('button', { name: '侧栏新建' }))
		expect(screen.getByRole('button', { name: '导入音频' })).toBeTruthy()
		expect(screen.queryByTestId('session-view')).toBeNull()
	})
})
