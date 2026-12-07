// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudNoteStatus } from '~/lib/cloud-notes'
import type { Job } from '../hooks/transcribe-queue-types'
import { CloudNoteActions } from './cloud-note-actions'

const mocks = vi.hoisted(() => ({ status: vi.fn(), sync: vi.fn(), cancel: vi.fn(), open: vi.fn() }))
vi.mock('~/lib/cloud-notes', () => ({
	useCloudNotesSettings: () => ({ enabled: true, paused: false }),
	useCloudNoteStatus: mocks.status,
	requestCloudNoteSync: mocks.sync,
	requestCloudNoteCancel: mocks.cancel,
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.open }))

const job: Job = { id: 'note', path: '/recording.wav', savedPath: '/transcript.vibe.json', name: '会议', status: 'done', progress: 100, segments: [] }
const conflict: CloudNoteStatus = {
	state: 'attention',
	localTitle: '本机标题',
	localBody: '本机正文',
	remoteTitle: '飞书标题',
	remoteBody: '',
	canPush: true,
	canPull: true,
}

beforeEach(() => {
	vi.resetAllMocks()
	mocks.status.mockReturnValue(conflict)
	mocks.sync.mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('cloud note conflict resolution', () => {
	it('shows queued and running requests without accepting duplicate clicks', () => {
		mocks.status.mockReturnValue({ state: 'queued' })
		const view = render(<CloudNoteActions job={job} editing={false} />)
		const queued = screen.getByRole('button', { name: '排队中' }) as HTMLButtonElement
		expect(queued.disabled).toBe(true)
		fireEvent.click(queued)
		expect(mocks.sync).not.toHaveBeenCalled()
		mocks.status.mockReturnValue({ state: 'syncing' })
		view.rerender(<CloudNoteActions job={job} editing={false} />)
		const syncing = screen.getByRole('button', { name: '同步中' }) as HTMLButtonElement
		expect(syncing.disabled).toBe(true)
	})

	it('opens this article’s task details even while the sync button is disabled', () => {
		mocks.status.mockReturnValue({ state: 'syncing', phase: 'images', completedImages: 3, totalImages: 8 })
		const reveal = vi.fn()
		window.addEventListener('sonatario:show-cloud-sync', reveal, { once: true })
		render(<CloudNoteActions job={job} editing={false} />)
		expect(screen.getByRole('status').textContent).toContain('图片已确认 3 / 8')
		fireEvent.click(screen.getByRole('button', { name: '查看进度' }))
		expect(reveal.mock.calls[0][0].detail).toEqual({ jobId: job.id })
		expect(mocks.sync).not.toHaveBeenCalled()
	})

	it('allows stopping an active upload only after confirmation naming the article', async () => {
		mocks.status.mockReturnValue({ state: 'syncing', phase: 'images' })
		render(<CloudNoteActions job={job} editing={false} />)
		fireEvent.click(screen.getByRole('button', { name: '取消同步' }))
		expect(screen.getByRole('dialog').textContent).toContain('《会议》')
		fireEvent.click(screen.getByRole('button', { name: '返回' }))
		expect(mocks.cancel).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '取消同步' }))
		fireEvent.click(screen.getByRole('button', { name: '确认停止并删除' }))
		await waitFor(() => expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith(job))
	})

	it('keeps normal sync unavailable until cloud removal finishes', () => {
		mocks.status.mockReturnValue({ state: 'stopError', message: '等待核对' })
		const view = render(<CloudNoteActions job={job} editing={false} />)
		expect(screen.queryByRole('button', { name: '立即同步' })).toBeNull()
		expect(screen.getByRole('button', { name: '处理云端删除' })).toBeTruthy()
		mocks.status.mockReturnValue({ state: 'stopped' })
		view.rerender(<CloudNoteActions job={job} editing={false} />)
		expect(screen.getByRole('button', { name: '重新同步到飞书' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: '在飞书打开' })).toBeNull()
	})

	it('confirms the displayed versions, including an intentionally empty remote body', async () => {
		render(<CloudNoteActions job={job} editing={false} />)
		fireEvent.click(screen.getByRole('button', { name: '查看差异' }))
		expect(screen.getByText('空白正文')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '采用飞书版本' }))
		await waitFor(() => expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(job, 'pull', {
			localTitle: '本机标题', localBody: '本机正文', remoteTitle: '飞书标题', remoteBody: '',
		}))
	})

	it('refuses to apply a stale conflict or an unsaved draft', () => {
		const view = render(<CloudNoteActions job={job} editing={false} />)
		fireEvent.click(screen.getByRole('button', { name: '查看差异' }))
		view.rerender(<CloudNoteActions job={job} editing />)
		const action = screen.getByRole('button', { name: '用本机版本更新飞书' }) as HTMLButtonElement
		expect(action.disabled).toBe(true)
		mocks.status.mockReturnValue({ ...conflict, remoteBody: '另一次飞书更新' })
		view.rerender(<CloudNoteActions job={job} editing={false} />)
		expect(action.disabled).toBe(true)
		expect(screen.getByRole('alert').textContent).toContain('版本已有变化')
		fireEvent.click(action)
		expect(mocks.sync).not.toHaveBeenCalled()
	})

	it('submits the edited merge with the original comparison pair', async () => {
		render(<CloudNoteActions job={job} editing={false} />)
		fireEvent.click(screen.getByRole('button', { name: '查看差异' }))
		fireEvent.click(screen.getByRole('button', { name: '手动合并' }))
		fireEvent.change(screen.getByLabelText('合并后的正文'), { target: { value: '合并内容' } })
		fireEvent.click(screen.getByRole('button', { name: '保存合并到本机' }))
		await waitFor(() => expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(job, { title: '本机标题', body: '合并内容' }, {
			localTitle: '本机标题', localBody: '本机正文', remoteTitle: '飞书标题', remoteBody: '',
		}))
	})
})
