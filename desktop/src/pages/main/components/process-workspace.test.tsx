// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessFlowInput } from '../lib/process-flow'
import ProcessWorkspace from './process-workspace'

const mocks = vi.hoisted(() => ({ session: {} as ProcessFlowInput, notebookOpen: false, personalSection: null as string | null }))
vi.mock('../session', () => ({ useSession: () => mocks.session }))
vi.mock('~/providers/notebook', () => ({ useOptionalNotebook: () => ({ open: mocks.notebookOpen }) }))
vi.mock('~/providers/personal-workspace', () => ({ useOptionalPersonalWorkspace: () => ({ section: mocks.personalSection }) }))
vi.mock('./process-flow-panel', () => ({
	default: ({ flow }: { flow: { title: string } }) => <section aria-label="处理流程">
		<p>{flow.title}</p>
	</section>,
}))

function Fixture() {
	return <ProcessWorkspace renderLayout={(content, actions) => <><header>{actions}</header>{content}</>}><p>阅读内容</p></ProcessWorkspace>
}

let wide = true
const listeners = new Set<() => void>()
function resize(value: boolean) {
	wide = value
	act(() => { listeners.forEach((listener) => listener()) })
}

beforeEach(() => {
	wide = true
	mocks.notebookOpen = false
	mocks.personalSection = null
	mocks.session = { queue: { selectedJob: { id: 'task-1', name: '当前任务', status: 'running', segments: [] } } }
	vi.stubGlobal('matchMedia', () => ({
		get matches() { return wide },
		addEventListener: (_: string, listener: () => void) => listeners.add(listener),
		removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
	}))
})
afterEach(() => { cleanup(); listeners.clear(); vi.unstubAllGlobals() })

describe('process workspace', () => {
	it.each(['inbox', 'note', 'actions'])('hides media progress while viewing %s', (section) => {
		mocks.personalSection = section
		render(<Fixture />)
		expect(screen.queryByRole('complementary')).toBeNull()
		expect(screen.queryByRole('button')).toBeNull()
	})
	it('hides task flow controls while browsing the note library', () => {
		mocks.notebookOpen = true
		render(<Fixture />)
		expect(screen.queryByRole('complementary')).toBeNull()
		expect(screen.queryByRole('button')).toBeNull()
		expect(screen.getByText('阅读内容')).toBeTruthy()
	})
	it('docks, collapses and reopens without losing the main content', () => {
		render(<Fixture />)
		expect(screen.getByRole('complementary', { name: '任务进度' })).toBeTruthy()
		const toggle = screen.getByRole('button', { name: '收起本篇任务' })
		expect(toggle.closest('header')).toBeTruthy()
		expect(toggle.textContent).toBe('')
		expect(toggle.getAttribute('aria-expanded')).toBe('true')
		fireEvent.click(screen.getByRole('button', { name: '收起本篇任务' }))
		expect(screen.queryByRole('complementary')).toBeNull()
		expect(screen.getByText('阅读内容')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '展开本篇任务' }))
		expect(screen.getByRole('complementary')).toBeTruthy()
	})

	it('opens a dismissible drawer at narrow widths and returns to a dock on resize', () => {
		wide = false
		render(<Fixture />)
		expect(screen.queryByRole('complementary')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '展开本篇任务' }))
		expect(screen.getByRole('dialog', { name: '本篇任务' })).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: 'Close' }))
		expect(screen.queryByRole('dialog')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '展开本篇任务' }))
		resize(true)
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(screen.getByRole('complementary')).toBeTruthy()
	})

	it('updates the displayed task when the selected session changes', () => {
		const view = render(<Fixture />)
		mocks.session.queue!.selectedJob = { id: 'task-2', name: '切换后的任务', status: 'done', segments: [] }
		view.rerender(<Fixture />)
		expect(screen.getByText('切换后的任务')).toBeTruthy()
		expect(screen.queryByText('当前任务')).toBeNull()
	})

	it('shows executed tasks for the selected article and expands one at a time', () => {
		mocks.session.proofreading = { pending: { 'task-1': true }, progress: { 'task-1': { done: 1, total: 3 } } }
		mocks.session.illustrations = { notes: { 'task-1': { frames: [1, 2] } } }
		mocks.session.summaries = { enabled: true }
		const view = render(<Fixture />)
		expect(screen.queryByRole('button', { name: /摘要/ })).toBeNull()
		expect(screen.queryByRole('button', { name: /飞书同步/ })).toBeNull()
		expect(screen.queryByText(/1 \/ 3/)).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '阅读稿 进行中' }))
		expect(screen.getByText(/1 \/ 3/)).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '图文笔记 已完成' }))
		expect(screen.getByText(/已保存 2 张截图/)).toBeTruthy()
		expect(screen.queryByText(/1 \/ 3/)).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '转录 进行中' }))
		expect(screen.getByRole('list', { name: '转录步骤' })).toBeTruthy()
		mocks.session.queue!.selectedJob = { id: 'task-2', name: '新的文稿', status: 'done', segments: [], summary: '本篇摘要' }
		view.rerender(<Fixture />)
		expect(screen.queryByRole('list', { name: '转录步骤' })).toBeNull()
		expect(screen.queryByRole('button', { name: /图文笔记/ })).toBeNull()
		expect(screen.getByRole('button', { name: '摘要 已完成' })).toBeTruthy()
	})

	it.each([true, false])('opens sync details only for the requested visible article (wide=%s)', (isWide) => {
		wide = isWide
		mocks.session.queue!.selectedJob!.cloudNoteId = 'linked-note'
		render(<Fixture />)
		if (isWide) fireEvent.click(screen.getByRole('button', { name: '收起本篇任务' }))
		const openDetails = (jobId: string) => act(() => {
			window.dispatchEvent(new CustomEvent('sonatario:show-cloud-sync', { detail: { jobId } }))
		})
		openDetails('another-article')
		expect(screen.queryByRole('button', { name: /飞书同步/ })).toBeNull()
		openDetails('task-1')
		expect(screen.getByRole('button', { name: /飞书同步/ }).getAttribute('aria-expanded')).toBe('true')
		expect(screen.queryByRole('dialog') !== null).toBe(!isWide)
	})

	it('keeps the selected task graph while another input fails or keeps downloading', () => {
		mocks.session.composer = { preparing: true, deciding: true, files: [{ name: '待提交.wav', path: '/pending.wav' }], items: [
			{ id: 'failed', label: 'B 站失败输入', kind: 'url', stage: 'error', phase: 'downloading', error: 'HTTP 412' },
			{ id: 'next', label: '后台下载', kind: 'url', stage: 'downloading', progress: 45 },
		] }
		const view = render(<Fixture />)
		expect(screen.getByText('当前任务')).toBeTruthy()
		expect(screen.queryByText('Agent 处理转录请求')).toBeNull()
		mocks.session.composer.deciding = false
		mocks.session.queue!.selectedJob = { id: 'done', name: '已完成的第一项', status: 'done', segments: [{ start: 0, stop: 1, text: '原始转录。' }] }
		view.rerender(<Fixture />)
		expect(screen.getByText('已完成的第一项')).toBeTruthy()
		expect(screen.queryByText('后台下载')).toBeNull()
		expect(screen.queryByText('B 站失败输入')).toBeNull()
		mocks.session.queue!.selectedJob = null
		view.rerender(<Fixture />)
		expect(screen.getByText('后台下载')).toBeTruthy()
		expect(screen.queryByText('已完成的第一项')).toBeNull()
	})

	it.each([
		{},
		{ composer: { text: '待发送内容', files: [{ name: '音频.mp3', path: '/mock/audio.mp3' }] } },
		{ panel: 'record' },
		{ panel: 'record', preference: { realtimeTranscriptionEnabled: true } },
	] satisfies ProcessFlowInput[])('hides the panel and entry before media work starts: %j', (session) => {
		mocks.session = session
		render(<Fixture />)
		expect(screen.queryByRole('complementary')).toBeNull()
		expect(screen.queryByRole('button')).toBeNull()
	})

	it('appears while preparing media and disappears on new, resetting the previous collapse', () => {
		mocks.session = {}
		const view = render(<Fixture />)
		mocks.session = { composer: { preparing: true, items: [{ id: 'link', label: '视频', kind: 'url', stage: 'downloading' }] } }
		view.rerender(<Fixture />)
		expect(screen.getByRole('complementary')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '收起处理流程' }))
		view.rerender(<Fixture />)
		expect(screen.queryByRole('complementary')).toBeNull()
		mocks.session = {}
		view.rerender(<Fixture />)
		expect(screen.queryByRole('button')).toBeNull()
		mocks.session = { recording: { isRecording: true } }
		view.rerender(<Fixture />)
		expect(screen.getByRole('complementary')).toBeTruthy()
	})
})
