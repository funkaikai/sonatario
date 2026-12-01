// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUNDLED_DSH, DEFAULT_AI, type AgentId } from '~/lib/ai/config'
import type { Job } from '../hooks/transcribe-queue-types'
import type { TranscriptChatRun } from '../hooks/use-transcript-chat'
import TranscriptChat from './transcript-chat'

const mocks = vi.hoisted(() => ({ session: vi.fn(), send: vi.fn(), cancel: vi.fn(), openSettings: vi.fn() }))
vi.mock('../session', () => ({ useSession: mocks.session }))
vi.mock('~/lib/app', () => ({ openSettingsSection: mocks.openSettings }))

const job = (id = 'one'): Job => ({ id, name: `File-文稿${id}`, path: `/${id}.wav`, status: 'done', progress: 100,
	segments: [{ start: 0, stop: 10, text: '本文讲述团队工作与学习。' }] })
const first = job()
const second = job('two')
function pointer(target: Element | Window, type: string, y: number) {
	const event = new Event(type, { bubbles: true, cancelable: true })
	Object.defineProperties(event, { clientY: { value: y }, pointerId: { value: 1 }, button: { value: 0 }, isPrimary: { value: true } })
	fireEvent(target, event)
}
let selected: Job
let runs: Record<string, TranscriptChatRun>
let configured: boolean
let agent: AgentId

beforeEach(() => {
	vi.resetAllMocks()
	window.localStorage.clear()
	selected = first
	runs = {}
	configured = true
	agent = 'dsh'
	mocks.send.mockResolvedValue(true)
	mocks.session.mockImplementation(() => {
		const ai = structuredClone(DEFAULT_AI)
		ai.connection.agent = agent
		ai.connection.agents.codex.executable = '/private/codex'
		ai.connection.agents.dsh.executable = configured ? BUNDLED_DSH : ''
		return { queue: { selectedJob: selected, jobs: [selected, selected.id === first.id ? second : first] },
			chat: { runs, send: mocks.send, cancel: mocks.cancel }, preference: { ai } }
	})
})
afterEach(cleanup)

describe('文稿底部对话', () => {
	it.each(['Home', 'ArrowUp', 'End'])('docks the conversation after adjusting height with %s without losing inputs or replies', (key) => {
		selected = { ...first, thread: [{ question: '已保存的问题', answer: '已保存的回答' }] }
		runs.one = { question: '正在回答的问题', draft: '尚未完成的回答', pending: true }
		const onFocusChange = vi.fn()
		const { container } = render(<TranscriptChat onFocusChange={onFocusChange} />)
		fireEvent.change(screen.getByRole('textbox'), { target: { value: '下一条问题草稿' } })
		fireEvent.click(screen.getByRole('button', { name: '展开文稿对话' }))
		expect(screen.getByRole('button', { name: '收起对话并固定到底部' })).toBeTruthy()
		const handle = screen.getByRole('button', { name: '收起对话并固定到底部' })
		fireEvent.keyDown(handle, { key })
		expect(onFocusChange).toHaveBeenLastCalledWith(key === 'End')
		expect(screen.getByRole('log').className).toContain('flex-1')
		expect(container.querySelector('#transcript-chat-panel')?.getAttribute('style')).toContain('height')
		expect(screen.queryByRole('separator')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '收起对话并固定到底部' }))
		expect(onFocusChange).toHaveBeenLastCalledWith(false)
		expect(screen.queryByRole('log')).toBeNull()
		expect(container.querySelector('#transcript-chat-panel')?.getAttribute('style')).not.toContain('height')
		expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('下一条问题草稿')
		expect(mocks.cancel).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '展开文稿对话' }))
		expect(screen.getByText('已保存的回答')).toBeTruthy()
		expect(screen.getByText('尚未完成的回答')).toBeTruthy()
	})
	it('uses one control for clicking and dragging without collapsing after a drag', () => {
		render(<TranscriptChat />)
		const handle = screen.getByRole('button', { name: '展开文稿对话并调整高度' })
		pointer(handle, 'pointerdown', 600)
		pointer(window, 'pointermove', 598)
		pointer(window, 'pointerup', 598)
		fireEvent.click(handle, { detail: 1 })
		expect(screen.getByRole('log')).toBeTruthy()
		const expanded = screen.getByRole('button', { name: '收起对话并固定到底部' })
		const before = screen.getByRole('region', { name: '文稿对话' }).style.height
		pointer(expanded, 'pointerdown', 600)
		pointer(window, 'pointermove', 550)
		pointer(window, 'pointerup', 550)
		fireEvent.click(expanded, { detail: 1 })
		expect(screen.getByRole('log')).toBeTruthy()
		expect(screen.getByRole('region', { name: '文稿对话' }).style.height).not.toBe(before)
		pointer(expanded, 'pointerdown', 550)
		pointer(window, 'pointerup', 550)
		fireEvent.click(expanded, { detail: 1 })
		expect(screen.queryByRole('log')).toBeNull()
	})
	it('opens history at the top without animated scrolling and does not move the reader as replies change', () => {
		selected = { ...first, thread: [{ question: '旧问题', answer: '旧回答' }] }
		const { rerender } = render(<TranscriptChat />)
		fireEvent.click(screen.getByRole('button', { name: '展开文稿对话并调整高度' }))
		const log = screen.getByRole('log')
		const scrollTo = vi.fn()
		log.scrollTo = scrollTo
		expect(log.scrollTop).toBe(0)
		log.scrollTop = 300
		runs.one = { question: '新问题', draft: '正在生成的回答', pending: true }
		rerender(<TranscriptChat />)
		expect(log.scrollTop).toBe(300)
		expect(scrollTo).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '收起对话并固定到底部' }))
		fireEvent.click(screen.getByRole('button', { name: '展开文稿对话并调整高度' }))
		expect(screen.getByRole('log').scrollTop).toBe(0)
	})
	it('shows a compact input without transport controls and sends a question independently of summary settings', async () => {
		render(<TranscriptChat />)
		expect(screen.queryByRole('log')).toBeNull()
		expect(screen.queryByRole('slider')).toBeNull()
		fireEvent.change(screen.getByRole('textbox', { name: '向当前文稿提问' }), { target: { value: '这篇文章讲什么？' } })
		fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
		await waitFor(() => expect(mocks.send).toHaveBeenCalledExactlyOnceWith(first, '这篇文章讲什么？'))
		expect(screen.getByRole('log')).toBeTruthy()
		expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
	})

	it.each(['总结全文', '提炼要点'])('offers the %s shortcut for this document', async (label) => {
		render(<TranscriptChat />)
		fireEvent.click(screen.getByRole('button', { name: label }))
		await waitFor(() => expect(mocks.send).toHaveBeenCalledOnce())
		expect(mocks.send.mock.calls[0][0]).toBe(first)
		expect(mocks.send.mock.calls[0][1]).toContain(label === '总结全文' ? '覆盖全文' : '核心要点')
	})

	it('ignores IME confirmation, Shift+Enter, held Enter and duplicate submission before rerender', async () => {
		let finish!: (ok: boolean) => void
		mocks.send.mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve }))
		render(<TranscriptChat />)
		const input = screen.getByRole('textbox')
		fireEvent.change(input, { target: { value: '主要结论？' } })
		fireEvent.compositionStart(input)
		fireEvent.keyDown(input, { key: 'Enter' })
		fireEvent.compositionEnd(input)
		fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
		fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
		fireEvent.keyDown(input, { key: 'Enter', repeat: true })
		expect(mocks.send).not.toHaveBeenCalled()
		fireEvent.keyDown(input, { key: 'Enter' })
		fireEvent.change(input, { target: { value: '主要结论？' } })
		fireEvent.keyDown(input, { key: 'Enter' })
		expect(mocks.send).toHaveBeenCalledOnce()
		await act(async () => finish(true))
	})

	it('retains unsent inputs and displays only the selected document history', () => {
		const { rerender } = render(<TranscriptChat />)
		fireEvent.change(screen.getByRole('textbox'), { target: { value: '文稿一的草稿' } })
		selected = { ...second, thread: [{ question: '第二篇的问题', answer: '第二篇的回答' }] }
		rerender(<TranscriptChat />)
		expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
		fireEvent.click(screen.getByRole('button', { name: '展开文稿对话' }))
		expect(screen.getByText('第二篇的回答')).toBeTruthy()
		selected = first
		rerender(<TranscriptChat />)
		expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('文稿一的草稿')
		expect(screen.queryByText('第二篇的回答')).toBeNull()
	})

	it('restores failed input without overwriting a newer draft and offers retry', async () => {
		mocks.send.mockResolvedValue(false)
		const { rerender } = render(<TranscriptChat />)
		fireEvent.change(screen.getByRole('textbox'), { target: { value: '失败的问题' } })
		fireEvent.click(screen.getByRole('button', { name: '发送文稿问题' }))
		await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('失败的问题'))
		runs.one = { question: '失败的问题', draft: '', pending: false, error: '连接失败，请重试。' }
		rerender(<TranscriptChat />)
		expect(screen.getByRole('alert').textContent).toContain('连接失败')
		fireEvent.click(screen.getByRole('button', { name: '重试' }))
		await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2))
	})

	it('shows progress and streaming text, stops the selected request and permits collapsing', () => {
		runs.one = { question: '全文的结论？', draft: '正在回答正文', agent: 'dsh', pending: true, progress: { done: 1, total: 3 } }
		render(<TranscriptChat />)
		fireEvent.click(screen.getByRole('button', { name: '展开文稿对话' }))
		expect(screen.getByText('正在回答正文')).toBeTruthy()
		expect(screen.getByRole('status').textContent).toContain('1 / 3')
		fireEvent.click(screen.getByRole('button', { name: '停止回答' }))
		expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith('one')
		fireEvent.click(screen.getByRole('button', { name: '收起文稿对话' }))
		expect(screen.queryByRole('log')).toBeNull()
	})

	it('names the selected Agent and keeps the running Agent label after changing settings', () => {
		const { rerender } = render(<TranscriptChat />)
		expect(screen.getByText('DeepSeek Harness (DSH)')).toBeTruthy()
		runs.one = { question: '全文的结论？', draft: '', agent: 'dsh', pending: true }
		agent = 'codex'
		rerender(<TranscriptChat />)
		expect(screen.getByRole('status').textContent).toContain('DeepSeek Harness (DSH) 正在回答')
		delete runs.one
		rerender(<TranscriptChat />)
		expect(screen.getByText('Codex')).toBeTruthy()
	})

	it('guides AI Assistant configuration and disables asking before transcription is done', () => {
		configured = false
		const { rerender } = render(<TranscriptChat />)
		expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '配置 AI 助手' }))
		expect(mocks.openSettings).toHaveBeenCalledExactlyOnceWith('ai')
		configured = true
		selected = { ...first, status: 'running' }
		rerender(<TranscriptChat />)
		expect(screen.getByText('等待转录完成后开始对话。')).toBeTruthy()
		expect(screen.queryByRole('button', { name: '总结全文' })).toBeNull()
		expect(mocks.send).not.toHaveBeenCalled()
	})

	it('blocks oversized input and renders model HTML as text', () => {
		selected = { ...first, thread: [{ question: '例子', answer: '<script>alert(1)</script>\n\n正常回答\n\n![自动请求](https://example.com/track?article=private)' }] }
		const { container } = render(<TranscriptChat />)
		fireEvent.change(screen.getByRole('textbox'), { target: { value: '🙂'.repeat(4001) } })
		expect((screen.getByRole('button', { name: '发送文稿问题' }) as HTMLButtonElement).disabled).toBe(true)
		fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
		expect(mocks.send).not.toHaveBeenCalled()
		expect(screen.getByRole('alert').textContent).toContain('4000')
		fireEvent.click(screen.getByRole('button', { name: '展开文稿对话' }))
		expect(container.querySelector('script')).toBeNull()
		expect(container.querySelector('img')).toBeNull()
		expect(screen.getByText('正常回答')).toBeTruthy()
	})
})
