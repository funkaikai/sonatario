// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from './transcribe-queue-types'
import { useTranscriptionCancel } from './use-transcription-cancel'

const cancelJob = vi.fn()
const cancelJobs = vi.fn()
let jobs: Job[]

function job(id: string, changes: Partial<Job> = {}): Job {
	return { id, name: `File-音频 ${id}`, path: `/${id}.wav`, status: 'running', progress: 12, segments: [], ...changes }
}

function Fixture({ selected = 'first' }: { selected?: string }) {
	const cancellation = useTranscriptionCancel({ jobs, cancelJobs })
	return <>
		<button onClick={() => cancellation.requestCancel(selected)}>取消当前</button>
		<button onClick={cancellation.requestCancelAll}>取消全部</button>
		{cancellation.dialog}
	</>
}

beforeEach(() => {
	vi.clearAllMocks()
	cancelJobs.mockImplementation((ids: string[]) => ids.forEach((id) => cancelJob(id)))
	jobs = [job('first'), job('second')]
})
afterEach(cleanup)

describe('transcription cancellation confirmation', () => {
	it.each(['继续转录', 'Close'])('does not stop a task when closing with %s', async (button) => {
		render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '取消当前' }))
		expect(screen.getByRole('dialog', { name: '取消转录？' })).toBeTruthy()
		expect(screen.getByText('确定取消“音频 first”的转录吗？已返回的转录结果会保留。')).toBeTruthy()
		expect(cancelJob).not.toHaveBeenCalled()
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '继续转录' })))
		fireEvent.click(screen.getByRole('button', { name: button }))
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(cancelJob).not.toHaveBeenCalled()
	})

	it('does not stop a task on Escape', () => {
		render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '取消当前' }))
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(cancelJob).not.toHaveBeenCalled()
	})

	it('confirms the original task once even after selection changes', () => {
		const view = render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '取消当前' }))
		view.rerender(<Fixture selected="second" />)
		expect(screen.getByText(/音频 first/)).toBeTruthy()
		const confirm = screen.getByRole('button', { name: '确定取消' })
		act(() => { confirm.click(); confirm.click() })
		expect(cancelJob).toHaveBeenCalledExactlyOnceWith('first')
		expect(cancelJobs).toHaveBeenCalledExactlyOnceWith(['first'])
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it.each(['done', 'error', 'cancelled', 'missing', 'cancelling'] as const)('does not cancel an original target that became %s while awaiting confirmation', (status) => {
		const view = render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '取消当前' }))
		jobs = status === 'missing' ? [job('second')] : [job('first', status === 'cancelling' ? { cancelling: true } : { status }), job('second')]
		view.rerender(<Fixture selected="second" />)
		fireEvent.click(screen.getByRole('button', { name: '确定取消' }))
		expect(cancelJob).not.toHaveBeenCalled()
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('snapshots all original active targets and excludes later arrivals or completed targets', () => {
		jobs = [job('first'), job('second', { status: 'queued' }), job('finished', { status: 'done' }), job('stopping', { cancelling: true })]
		const view = render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '取消全部' }))
		expect(screen.getByRole('dialog', { name: '取消全部转录？' })).toBeTruthy()
		expect(screen.getByRole('list', { name: '待取消任务' }).textContent).toBe('音频 first音频 second')
		expect(cancelJob).not.toHaveBeenCalled()
		jobs = [job('first', { status: 'done' }), job('second', { status: 'queued' }), job('new')]
		view.rerender(<Fixture selected="new" />)
		fireEvent.click(screen.getByRole('button', { name: '确定取消' }))
		expect(cancelJob).toHaveBeenCalledExactlyOnceWith('second')
		expect(cancelJobs).toHaveBeenCalledExactlyOnceWith(['second'])
	})

	it('cancels all original targets in one queue operation so none can start in between', () => {
		jobs = [job('first'), job('second', { status: 'queued' })]
		render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '取消全部' }))
		fireEvent.click(screen.getByRole('button', { name: '确定取消' }))
		expect(cancelJob.mock.calls).toEqual([['first'], ['second']])
		expect(cancelJobs).toHaveBeenCalledExactlyOnceWith(['first', 'second'])
	})

	it.each(['done', 'error', 'cancelled', 'missing', 'cancelling'] as const)('does not open a request for a target already %s', (status) => {
		jobs = status === 'missing' ? [] : [job('first', status === 'cancelling' ? { cancelling: true } : { status })]
		render(<Fixture />)
		fireEvent.click(screen.getByRole('button', { name: '取消当前' }))
		fireEvent.click(screen.getByRole('button', { name: '取消全部' }))
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(cancelJob).not.toHaveBeenCalled()
	})
})
