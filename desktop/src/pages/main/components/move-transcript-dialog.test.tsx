// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptGroup } from '~/lib/transcript-grouping'
import MoveTranscriptDialog from './move-transcript-dialog'

afterEach(cleanup)
const groups: TranscriptGroup[] = [{ id: 'collection:bilibili:season:1:2', title: '公开课' }, { id: 'collection:bilibili:parts:BV1111111111', title: '易经入门' }]
function options() {
	return { open: true, name: '第三课', groups, currentGroupId: null as string | null, onOpenChange: vi.fn(), onMove: vi.fn(async () => true) }
}
function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => { resolve = done })
	return { promise, resolve }
}

describe('移动已保存转录到分组', () => {
	it('requires a new selection, saves once and prevents closing while the move is pending', async () => {
		const state = options()
		const pending = deferred<boolean>()
		state.onMove.mockReturnValue(pending.promise)
		render(<MoveTranscriptDialog {...state} />)
		expect((screen.getByRole('button', { name: '移动' }) as HTMLButtonElement).disabled).toBe(true)
		fireEvent.click(screen.getByRole('radio', { name: '公开课' }))
		const move = screen.getByRole('button', { name: '移动' })
		fireEvent.click(move)
		fireEvent.click(move)
		fireEvent.click(screen.getByRole('button', { name: 'Close' }))
		fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
		expect(state.onMove).toHaveBeenCalledExactlyOnceWith(groups[0])
		expect(state.onOpenChange).not.toHaveBeenCalled()
		expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
		await act(async () => { pending.resolve(true); await pending.promise })
		expect(state.onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
	})

	it('can remove a transcript from its only group', async () => {
		const state = { ...options(), groups: [groups[0]], currentGroupId: groups[0].id }
		render(<MoveTranscriptDialog {...state} />)
		expect(screen.getByText('当前分组')).toBeTruthy()
		expect(screen.getByText('暂无其他分组，可选择“不分组”移出当前分组。')).toBeTruthy()
		fireEvent.click(screen.getByRole('radio', { name: '不分组' }))
		fireEvent.click(screen.getByRole('button', { name: '移出分组' }))
		await waitFor(() => expect(state.onOpenChange).toHaveBeenCalledWith(false))
		expect(state.onMove).toHaveBeenCalledExactlyOnceWith(null)
	})

	it('finishes closing if refreshed grouping arrives before the save resolves', async () => {
		const state = options()
		const pending = deferred<boolean>()
		state.onMove.mockReturnValue(pending.promise)
		const view = render(<MoveTranscriptDialog {...state} />)
		fireEvent.click(screen.getByRole('radio', { name: '公开课' }))
		fireEvent.click(screen.getByRole('button', { name: '移动' }))
		view.rerender(<MoveTranscriptDialog {...state} currentGroupId={groups[0].id} />)
		expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
		await act(async () => { pending.resolve(true); await pending.promise })
		expect(state.onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
	})

	it.each(['false', 'throw'])('retains the selected destination and allows retry after %s', async (failure) => {
		const state = options()
		if (failure === 'throw') state.onMove.mockRejectedValueOnce(new Error('private path'))
		else state.onMove.mockResolvedValueOnce(false)
		render(<MoveTranscriptDialog {...state} />)
		fireEvent.click(screen.getByRole('radio', { name: '易经入门' }))
		fireEvent.click(screen.getByRole('button', { name: '移动' }))
		await screen.findByRole('alert')
		expect((screen.getByRole('radio', { name: '易经入门' }) as HTMLInputElement).checked).toBe(true)
		expect(screen.queryByText('private path')).toBeNull()
		expect(state.onOpenChange).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '移动' }))
		await waitFor(() => expect(state.onOpenChange).toHaveBeenCalledWith(false))
		expect(state.onMove).toHaveBeenCalledTimes(2)
	})

	it('filters group titles while always keeping the ungrouped choice', () => {
		render(<MoveTranscriptDialog {...options()} />)
		const search = screen.getByRole('textbox', { name: '搜索分组' })
		fireEvent.change(search, { target: { value: '易经' } })
		expect(screen.getAllByRole('radio')).toHaveLength(2)
		expect(screen.getByRole('radio', { name: '不分组' })).toBeTruthy()
		expect(screen.getByRole('radio', { name: '易经入门' })).toBeTruthy()
		fireEvent.change(search, { target: { value: '无匹配' } })
		expect(screen.getAllByRole('radio')).toHaveLength(1)
		expect(screen.getByText('没有匹配的分组')).toBeTruthy()
	})

	it('cancels without writing and starts with the current group on reopening', () => {
		const state = options()
		const view = render(<MoveTranscriptDialog {...state} />)
		fireEvent.click(screen.getByRole('radio', { name: '公开课' }))
		fireEvent.change(screen.getByRole('textbox', { name: '搜索分组' }), { target: { value: '课' } })
		fireEvent.click(screen.getByRole('button', { name: '取消' }))
		expect(state.onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
		expect(state.onMove).not.toHaveBeenCalled()
		view.rerender(<MoveTranscriptDialog {...state} open={false} />)
		view.rerender(<MoveTranscriptDialog {...state} currentGroupId={groups[1].id} />)
		expect((screen.getByRole('textbox', { name: '搜索分组' }) as HTMLInputElement).value).toBe('')
		expect((screen.getByRole('radio', { name: '易经入门' }) as HTMLInputElement).checked).toBe(true)
		expect((screen.getByRole('button', { name: '移动' }) as HTMLButtonElement).disabled).toBe(true)
	})

	it('handles no available groups without allowing a redundant move', () => {
		render(<MoveTranscriptDialog {...options()} groups={[]} />)
		expect(screen.getByText('暂无分组，已有合集会自动出现在这里。')).toBeTruthy()
		expect(screen.getByRole('radio', { name: '不分组' })).toBeTruthy()
		expect((screen.getByRole('button', { name: '移动' }) as HTMLButtonElement).disabled).toBe(true)
	})
})
