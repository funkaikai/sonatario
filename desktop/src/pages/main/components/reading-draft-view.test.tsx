// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import type { Job } from '../hooks/use-transcribe-queue'
import type { TranscriptViewOptions } from '../hooks/use-transcript-view'
import ReadingDraftView, { ReadingDraftActions } from './reading-draft-view'

const mocks = vi.hoisted(() => ({
	generate: vi.fn().mockResolvedValue(true), cancel: vi.fn(), openSettings: vi.fn(), copy: vi.fn().mockResolvedValue(undefined),
	setJobReadingSpeakerAttribution: vi.fn().mockReturnValue(true),
	pending: {} as Record<string, boolean>, drafts: {} as Record<string, string>,
	progress: {} as Record<string, { done: number; total: number }>, errors: {} as Record<string, string>,
	agent: 'codex' as string | null,
	executable: '/mock/codex',
}))
vi.mock('../session', () => ({ useSession: () => ({ proofreading: mocks, queue: { setJobReadingSpeakerAttribution: mocks.setJobReadingSpeakerAttribution } }) }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => ({ textAreaDirection: 'ltr', ai: { connection: { agent: mocks.agent, agents: { codex: { executable: mocks.executable } } } } }) }))
vi.mock('~/lib/app', () => ({ openSettingsSection: mocks.openSettings }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: mocks.copy }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const options: TranscriptViewOptions = {
	textSize: 'lg', showTimestamps: true, showSpeakers: true,
	setTextSize: vi.fn(), setShowTimestamps: vi.fn(), setShowSpeakers: vi.fn(),
}
function job(): Job {
	const segments = [{ start: 125, stop: 350, text: '第一段。第二段。' }]
	return {
		id: 'job-1', name: '采访', path: '/interview.wav', status: 'done', progress: 100, segments,
		readingDraft: { text: '第一段 <script>。\n\n第二段。', source: readingSource(segments), agent: 'codex', skillVersion: READING_SKILL_VERSION },
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.pending = {}; mocks.drafts = {}; mocks.progress = {}; mocks.errors = {}; mocks.agent = 'codex'; mocks.executable = '/mock/codex'
})
afterEach(cleanup)

describe('阅读稿', () => {
	it('lets a legacy draft preview and apply evidence without regenerating the draft', async () => {
		const segments = [{ start: 0, stop: 350, speaker: 0, text: '大家好，我叫张三。' }]
		const readingDraft = { ...job().readingDraft!, text: '[发言人 1] 大家好，我叫张三。', source: readingSource(segments) }
		const value = { ...job(), sourceUrl: 'https://www.youtube.com/watch?v=abcDEfGhijk', segments, readingDraft }
		render(<ReadingDraftView job={value} query="" options={options} />)
		fireEvent.click(screen.getByRole('button', { name: '识别发言人' }))
		const apply = await screen.findByRole('button', { name: '应用署名结果' })
		expect(screen.getByText(/发言人 1 → 张三/)).toBeTruthy()
		expect(mocks.setJobReadingSpeakerAttribution).not.toHaveBeenCalled()
		fireEvent.click(apply)
		expect(mocks.setJobReadingSpeakerAttribution).toHaveBeenCalledExactlyOnceWith(value.id, readingDraft, expect.objectContaining({
			candidates: [expect.objectContaining({ speaker: 0, name: '张三', confidence: 'high' })],
		}))
		expect(mocks.generate).not.toHaveBeenCalled()
	})

	it.each([null, 'codex'] as const)('hides reading and proofreading controls without configured %s or an existing draft', (agent) => {
		mocks.agent = agent
		mocks.executable = ''
		const value = { ...job(), readingDraft: undefined }
		const { container } = render(<ReadingDraftActions job={value} tab="transcript" setTab={vi.fn()} />)
		expect(container.childElementCount).toBe(0)
		expect(mocks.generate).not.toHaveBeenCalled()
		expect(mocks.openSettings).not.toHaveBeenCalled()
	})

	it('keeps an existing draft readable without CLI configuration but hides regeneration', () => {
		mocks.agent = null
		const setTab = vi.fn()
		render(<><ReadingDraftActions job={job()} tab="transcript" setTab={setTab} /><ReadingDraftView job={job()} query="" options={options} /></>)
		fireEvent.click(screen.getByRole('button', { name: '阅读稿' }))
		expect(setTab).toHaveBeenCalledExactlyOnceWith('reading')
		expect(screen.getByText('第一段 <script>。')).toBeTruthy()
		expect(screen.queryByRole('button', { name: /重新整理|校对整理|配置 AI/ })).toBeNull()
	})

	it('confirms manual proofreading after an explicit CLI configuration', () => {
		const value = { ...job(), readingDraft: undefined }
		render(<ReadingDraftActions job={value} tab="transcript" setTab={vi.fn()} />)
		fireEvent.click(screen.getByRole('button', { name: '校对整理' }))
		expect(screen.getByRole('dialog', { name: '开始整理阅读稿？' })).toBeTruthy()
		expect(mocks.generate).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '确定整理' }))
		expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(value)
	})

	it.each(['暂不整理', 'Close', 'Escape'])('keeps the existing draft and its marks when regeneration is dismissed with %s', async (dismiss) => {
		render(<ReadingDraftActions job={job()} tab="reading" setTab={vi.fn()} />)
		fireEvent.click(screen.getByRole('button', { name: '重新整理' }))
		const dialog = screen.getByRole('dialog', { name: '重新整理阅读稿？' })
		expect(dialog.textContent).toContain('新阅读稿生成成功后，将替换已有阅读稿及其文字标记')
		expect(mocks.generate).not.toHaveBeenCalled()
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '暂不整理' })))
		if (dismiss === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' })
		else fireEvent.click(screen.getByRole('button', { name: dismiss }))
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(mocks.generate).not.toHaveBeenCalled()
	})

	it('regenerates only once after confirmation', () => {
		const value = job()
		render(<ReadingDraftActions job={value} tab="reading" setTab={vi.fn()} />)
		fireEvent.click(screen.getByRole('button', { name: '重新整理' }))
		const confirm = screen.getByRole('button', { name: '确定整理' })
		act(() => { confirm.click(); confirm.click() })
		expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(value)
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('renders semantic paragraphs as literal text without timestamps and highlights a search', () => {
		const { container } = render(<ReadingDraftView job={job()} query="第二" options={options} />)
		expect(screen.getByText('第一段 <script>。')).toBeTruthy()
		expect(container.querySelector('script')).toBeNull()
		expect(container.querySelector('mark')?.textContent).toBe('第二')
		expect(container.querySelector('.text-\\[17px\\]')).toBeTruthy()
		expect(container.textContent).not.toContain('00:01')
	})

	it('copies the full finalized draft with paragraph breaks', async () => {
		const value = job()
		render(<ReadingDraftView job={value} query="" options={options} />)
		expect(screen.queryByRole('button', { name: /转发/ })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '复制阅读稿' }))
		await waitFor(() => expect(mocks.copy).toHaveBeenCalledExactlyOnceWith(value.readingDraft!.text))
	})

	it('displays and copies known speaker names while preserving literal prose', async () => {
		const value = job()
		value.segments = [0, 1, 2, 3, 4].map((speaker) => ({ start: speaker, stop: speaker + 1, text: '发言正文。', speaker }))
		value.speakerNames = { 0: '手动姓名' }
		const source = readingSource(value.segments, value.speakerNames)
		const text = '[手动姓名] 内容。\n\n[发言人 2] 内容。\n\n[发言人 3] 内容。\n\n[发言人 4] 内容。\n\n[发言人 5] 内容。\n\n[附录] 原样保留。'
		value.readingDraft = { ...value.readingDraft!, text, source, speakerAttribution: {
			candidates: [
				{ speaker: 0, name: '推测覆盖手动', confidence: 'high', evidence: [] },
				{ speaker: 1, name: '推测覆盖确认', confidence: 'high', evidence: [] },
				{ speaker: 2, name: '可信姓名', confidence: 'high', evidence: [] },
				{ speaker: 3, name: '待确认姓名', confidence: 'ambiguous', evidence: [] },
			],
			roles: [{ speaker: 4, role: '主持人', confidence: 'high', evidence: [] }],
			unassignedCandidates: [], unresolvedSpeakers: [3, 4], unattributedSegmentCount: 0, confirmedNames: { 0: '确认覆盖手动', 1: '确认姓名' },
		} }
		render(<ReadingDraftView job={value} query="" options={options} />)
		const root = screen.getByLabelText('阅读稿正文')
		expect([...root.querySelectorAll('[data-reading-speaker]')].map((node) => node.getAttribute('data-reading-speaker')))
			.toEqual(['手动姓名：', '确认姓名：', '可信姓名：', '发言人 4：', '主持人：'])
		expect(screen.getByText('[附录] 原样保留。')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '复制阅读稿' }))
		await waitFor(() => expect(mocks.copy).toHaveBeenCalledExactlyOnceWith('手动姓名：内容。\n\n确认姓名：内容。\n\n可信姓名：内容。\n\n发言人 4：内容。\n\n主持人：内容。\n\n[附录] 原样保留。'))
	})

	it('omits a single anonymous speaker prefix from presentation and copy while retaining the text anchor', async () => {
		const value = job()
		value.segments = value.segments.map((segment) => ({ ...segment, speaker: 0 }))
		value.readingDraft = { ...value.readingDraft!, text: '[发言人 1] 原始正文。', source: readingSource(value.segments) }
		render(<ReadingDraftView job={value} query="" options={options} />)
		const root = screen.getByLabelText('阅读稿正文')
		expect(root.querySelector('[data-reading-speaker=""]')).toBeTruthy()
		expect(root.textContent).toBe('[发言人 1] 原始正文。')
		fireEvent.click(screen.getByRole('button', { name: '复制阅读稿' }))
		await waitFor(() => expect(mocks.copy).toHaveBeenCalledExactlyOnceWith('原始正文。'))
	})

	it('rejects a stale draft after raw transcript edits and allows regeneration', () => {
		const value = job()
		value.segments = [{ ...value.segments[0], text: '原文改过了' }]
		render(<ReadingDraftView job={value} query="" options={options} />)
		expect(screen.queryByText('第一段 <script>。')).toBeNull()
		expect(screen.queryByRole('button', { name: /转发/ })).toBeNull()
		expect(screen.getByText('原始转录已修改，请重新整理阅读稿。')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '生成阅读稿' }))
		expect(screen.getByRole('dialog', { name: '重新整理阅读稿？' })).toBeTruthy()
		expect(mocks.generate).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '确定整理' }))
		expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(value)
	})

	it('shows provisional progress, permits cancellation, and keeps the original view accessible', () => {
		mocks.pending['job-1'] = true
		mocks.drafts['job-1'] = '正在整理的第一段'
		mocks.progress['job-1'] = { done: 1, total: 3 }
		const setTab = vi.fn()
		render(<><ReadingDraftActions job={job()} tab="reading" setTab={setTab} /><ReadingDraftView job={job()} query="" options={options} /></>)
		expect(screen.getByRole('status').textContent).toContain('2 / 3')
		expect(screen.getByText('正在整理的第一段')).toBeTruthy()
		expect(screen.queryByRole('button', { name: '复制阅读稿' })).toBeNull()
		expect(screen.queryByRole('button', { name: /转发/ })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: /取消整理/ }))
		expect(screen.getByRole('dialog', { name: '取消整理？' })).toBeTruthy()
		expect(mocks.cancel).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '确定取消' }))
		expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith('job-1')
		fireEvent.click(screen.getByRole('button', { name: '原始转录' }))
		expect(setTab).toHaveBeenCalledExactlyOnceWith('transcript')
	})

	it.each(['继续整理', 'Close', 'Escape'])('keeps proofreading running when cancellation is dismissed with %s', (dismiss) => {
		mocks.pending['job-1'] = true
		render(<ReadingDraftActions job={job()} tab="reading" setTab={vi.fn()} />)
		fireEvent.click(screen.getByRole('button', { name: /取消整理/ }))
		const dialog = screen.getByRole('dialog', { name: '取消整理？' })
		expect(dialog.textContent).toContain('采访')
		expect(mocks.cancel).not.toHaveBeenCalled()
		if (dismiss === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' })
		else fireEvent.click(screen.getByRole('button', { name: dismiss }))
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(mocks.cancel).not.toHaveBeenCalled()
	})

	it('cancels only once after confirmation', () => {
		mocks.pending['job-1'] = true
		render(<ReadingDraftActions job={job()} tab="reading" setTab={vi.fn()} />)
		fireEvent.click(screen.getByRole('button', { name: /取消整理/ }))
		const confirm = screen.getByRole('button', { name: '确定取消' })
		act(() => { confirm.click(); confirm.click() })
		expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith('job-1')
	})

	it.each(['cancel', 'generate'] as const)('closes the %s dialog when switching transcripts without acting on either task', (action) => {
		mocks.pending['job-1'] = action === 'cancel'
		const props = { tab: 'reading' as const, setTab: vi.fn() }
		const view = render(<ReadingDraftActions job={job()} {...props} />)
		fireEvent.click(screen.getByRole('button', { name: action === 'cancel' ? /取消整理/ : '重新整理' }))
		view.rerender(<ReadingDraftActions job={{ ...job(), id: 'job-2', name: '第二篇' }} {...props} />)
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(mocks.cancel).not.toHaveBeenCalled()
		expect(mocks.generate).not.toHaveBeenCalled()
	})

	it.each(['finished', 'started', 'edited', 'unconfigured'] as const)('rechecks the target before confirming if it became %s', (change) => {
		const cancelling = change === 'finished'
		mocks.pending['job-1'] = cancelling
		const props = { tab: 'reading' as const, setTab: vi.fn() }
		let value = job()
		const view = render(<ReadingDraftActions job={value} {...props} />)
		fireEvent.click(screen.getByRole('button', { name: cancelling ? /取消整理/ : '重新整理' }))
		if (change === 'finished') mocks.pending['job-1'] = false
		if (change === 'started') mocks.pending['job-1'] = true
		if (change === 'edited') value = { ...value, segments: [{ ...value.segments[0], text: '修改后的原文' }] }
		if (change === 'unconfigured') mocks.agent = null
		view.rerender(<ReadingDraftActions job={value} {...props} />)
		const dialog = screen.getByRole('dialog')
		fireEvent.click(within(dialog).getByRole('button', { name: cancelling ? '确定取消' : '确定整理' }))
		expect(mocks.cancel).not.toHaveBeenCalled()
		expect(mocks.generate).not.toHaveBeenCalled()
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('also confirms retrying from the empty reading view', () => {
		const value = { ...job(), readingDraft: undefined }
		mocks.errors['job-1'] = '整理失败'
		render(<ReadingDraftView job={value} query="" options={options} />)
		fireEvent.click(screen.getByRole('button', { name: '重试整理' }))
		expect(mocks.generate).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '确定整理' }))
		expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(value)
	})

	it('offers CLI setup and shows an error without presenting unfinished text as a final draft', () => {
		mocks.agent = null
		mocks.errors['job-1'] = 'CLI 需要登录'
		mocks.drafts['job-1'] = '未完成的内容'
		const value = { ...job(), readingDraft: undefined }
		render(<ReadingDraftView job={value} query="" options={options} />)
		expect(screen.getByRole('alert').textContent).toBe('CLI 需要登录')
		expect(screen.queryByText('未完成的内容')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '配置 CLI Agent' }))
		expect(mocks.openSettings).toHaveBeenCalledExactlyOnceWith('ai')
	})
})
