// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import type { Job } from '../hooks/use-transcribe-queue'
import type { TranscriptTab } from '../hooks/use-transcript-view'
import SessionView from './session-view'

const mocks = vi.hoisted(() => ({ useSession: vi.fn(), clearReading: vi.fn(), clearSummary: vi.fn() }))
vi.mock('../session', () => ({ useSession: mocks.useSession }))
vi.mock('../hooks/use-transcript-view', () => ({ useTranscriptViewOptions: () => ({ textSize: 'md' }) }))
vi.mock('./batch-banner', () => ({ default: () => null }))
vi.mock('./transcript-toolbar', () => ({ default: ({ setTab }: { setTab: (tab: TranscriptTab) => void }) => <>
	<button onClick={() => setTab('transcript')}>显示原文</button>
	<button onClick={() => setTab('illustrated')}>显示图文</button>
</> }))
vi.mock('./transcript-view', () => ({ default: ({ tab }: { tab: string }) => <div>{tab === 'summary' ? '摘要内容' : '原始转录内容'}</div> }))
vi.mock('./reading-draft-view', () => ({ default: () => <div>阅读稿内容</div> }))
vi.mock('./note-view', () => ({ default: () => <div>个人笔记内容</div> }))
vi.mock('./illustrated-note-view', () => ({ default: () => <div>图文笔记内容</div> }))

function job(withDraft = true): Job {
	const segments = [{ start: 0, stop: 100, text: '原始转录内容' }]
	return { id: 'job-1', name: '文稿', path: '/media.wav', status: 'done', progress: 100, segments,
		...(withDraft ? { readingDraft: { text: '阅读稿内容', source: readingSource(segments), agent: 'codex' as const, skillVersion: READING_SKILL_VERSION } } : {}),
	}
}
function state(selected: Job, showReading: string | null = null, showSummary: string | null = null) {
	return {
		queue: { jobs: [selected], selectedId: selected.id, selectedJob: selected },
		summaries: { showSummary, clearShowSummary: mocks.clearSummary },
		proofreading: { showReading, clearShowReading: mocks.clearReading },
	}
}
beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe('reading draft selection', () => {
	it.each(['running', 'done'] as const)('keeps one content column when several %s and historical jobs are open', (status) => {
		const selected = job()
		const session = state(selected)
		session.queue.jobs = [selected, { ...job(false), id: 'job-2', status }, { ...job(), id: 'history', hydrated: true }]
		mocks.useSession.mockReturnValue(session)
		render(<SessionView />)
		expect(screen.getByText('个人笔记内容')).toBeTruthy()
		expect(screen.queryByRole('complementary')).toBeNull()
	})

	it('opens a historical note and preserves a manual return to the original', () => {
		const selected = job()
		mocks.useSession.mockReturnValue(state(selected))
		const { rerender } = render(<SessionView />)
		expect(screen.getByText('个人笔记内容')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '显示原文' }))
		mocks.useSession.mockReturnValue(state({ ...selected, name: '更改标题' }))
		rerender(<SessionView />)
		expect(screen.getByText('原始转录内容')).toBeTruthy()
	})
	it('opens the requested illustrated result once after transcription, preserving a later manual choice', () => {
		const selected = { ...job(false), generateIllustrations: true, status: 'running' as const }
		mocks.useSession.mockReturnValue(state(selected))
		const { rerender } = render(<SessionView />)
		expect(screen.getByText('原始转录内容')).toBeTruthy()
		mocks.useSession.mockReturnValue(state({ ...selected, status: 'done' }))
		rerender(<SessionView />)
		expect(screen.getByText('图文笔记内容')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '显示原文' }))
		mocks.useSession.mockReturnValue(state({ ...selected, status: 'done', name: '已保存' }))
		rerender(<SessionView />)
		expect(screen.getByText('原始转录内容')).toBeTruthy()
	})

	it('keeps personal notes open when proofreading finishes', () => {
		const selected = job(false)
		mocks.useSession.mockReturnValue(state(selected))
		const { rerender } = render(<SessionView />)
		expect(screen.getByText('个人笔记内容')).toBeTruthy()
		mocks.useSession.mockReturnValue(state(job(), selected.id))
		rerender(<SessionView />)
		expect(screen.getByText('个人笔记内容')).toBeTruthy()
		expect(mocks.clearReading).toHaveBeenCalledOnce()
	})

	it('keeps the illustrated view selected when a reading draft or summary finishes, and resets for another project', () => {
		const selected = job(false)
		mocks.useSession.mockReturnValue(state(selected))
		const { rerender } = render(<SessionView />)
		fireEvent.click(screen.getByRole('button', { name: '显示图文' }))
		expect(screen.getByText('图文笔记内容')).toBeTruthy()
		mocks.useSession.mockReturnValue(state(selected, null, selected.id))
		rerender(<SessionView />)
		expect(screen.getByText('图文笔记内容')).toBeTruthy()
		expect(mocks.clearSummary).toHaveBeenCalledOnce()
		mocks.useSession.mockReturnValue(state(job(), selected.id))
		rerender(<SessionView />)
		expect(screen.getByText('图文笔记内容')).toBeTruthy()
		expect(mocks.clearReading).toHaveBeenCalledOnce()
		mocks.useSession.mockReturnValue(state({ ...selected, id: 'job-2' }))
		rerender(<SessionView />)
		expect(screen.getByText('个人笔记内容')).toBeTruthy()
		expect(screen.queryByText('图文笔记内容')).toBeNull()
	})

	it('keeps the note view when source drafts are stale or a summary finishes', () => {
		const stale = job()
		stale.segments = [{ start: 0, stop: 100, text: '原文已更改' }]
		mocks.useSession.mockReturnValue(state(stale))
		const { rerender } = render(<SessionView />)
		expect(screen.getByText('个人笔记内容')).toBeTruthy()
		mocks.useSession.mockReturnValue(state({ ...job(), id: 'job-2' }, null, 'job-2'))
		rerender(<SessionView />)
		expect(screen.getByText('个人笔记内容')).toBeTruthy()
		expect(mocks.clearSummary).toHaveBeenCalledOnce()
	})

	it('keeps metadata visible across text views and resets details when switching projects', () => {
		const selected = { ...job(), modelPath: '/models/Qwen3-ASR-1.7B' }
		mocks.useSession.mockReturnValue(state(selected))
		const { rerender } = render(<SessionView />)
		expect(screen.getByText('Qwen3-ASR-1.7B')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '显示原文' }))
		expect(screen.getByText('Qwen3-ASR-1.7B')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '基本信息' }))
		expect(screen.getByRole('dialog', { name: '转录基本信息' })).toBeTruthy()
		mocks.useSession.mockReturnValue(state({ ...job(), id: 'job-2', transcriptionSource: { provider: 'aliyun', model: 'paraformer-v2' } }))
		rerender(<SessionView />)
		expect(screen.queryByRole('dialog', { name: '转录基本信息' })).toBeNull()
		expect(screen.queryByText('Qwen3-ASR-1.7B')).toBeNull()
		expect(screen.getByText('阿里云百炼 · paraformer-v2')).toBeTruthy()
	})
})
