// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CollectionPreview } from '../hooks/use-collection-preview'
import { MediaCollectionPicker } from './media-collection-dialog'

vi.mock('../session', () => ({ useSession: vi.fn() }))
vi.mock('~/lib/app', () => ({ openSettingsSection: vi.fn() }))
afterEach(cleanup)
function preview(count = 2): CollectionPreview {
	return {
		page: { platform: 'bilibili', id: 'season:100:200', title: '人工智能公开课', url: 'https://space.bilibili.com/100/lists/200',
			entries: Array.from({ length: count }, (_, index) => ({ title: `第 ${index + 1} 课`, index: index + 1, url: `https://www.bilibili.com/video/BV${index}/`, duration: 60 })), hasMore: true },
		loading: false, error: null, canStart: true, loadMore: vi.fn(async () => {}), confirm: vi.fn(), cancel: vi.fn(),
	}
}

describe('合集清单选择', () => {
	it('requires explicit selection and retains selected entries when another page arrives', () => {
		const state = preview()
		const view = render(<MediaCollectionPicker preview={state} />)
		expect((screen.getByRole('button', { name: '开始转录 0 条' }) as HTMLButtonElement).disabled).toBe(true)
		fireEvent.click(screen.getByRole('checkbox', { name: '选择 第 1 课' }))
		view.rerender(<MediaCollectionPicker preview={{ ...state, page: preview(3).page }} />)
		expect((screen.getByRole('checkbox', { name: '选择 第 1 课' }) as HTMLInputElement).checked).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '开始转录 1 条' }))
		expect(state.confirm).toHaveBeenCalledExactlyOnceWith([state.page.entries[0].url])
	})

	it('caps bulk selection at twenty entries and only filters the visible list', () => {
		const state = preview(30)
		render(<MediaCollectionPicker preview={state} />)
		fireEvent.click(screen.getByRole('button', { name: '选择前 20 条' }))
		expect(screen.getByText(/已选择 20 条/)).toBeTruthy()
		expect((screen.getByRole('checkbox', { name: '选择 第 21 课' }) as HTMLInputElement).disabled).toBe(true)
		fireEvent.change(screen.getByRole('textbox', { name: '搜索合集视频' }), { target: { value: '第 1 课' } })
		expect(screen.getAllByRole('checkbox')).toHaveLength(1)
		fireEvent.click(screen.getByRole('button', { name: '开始转录 20 条' }))
		expect(state.confirm).toHaveBeenCalledWith(state.page.entries.slice(0, 20).map((entry) => entry.url))
	})

	it('cancels without confirming selected videos', () => {
		const state = preview()
		render(<MediaCollectionPicker preview={state} />)
		fireEvent.click(screen.getByRole('checkbox', { name: '选择 第 1 课' }))
		fireEvent.click(screen.getByRole('button', { name: /^取消$/ }))
		expect(state.cancel).toHaveBeenCalledOnce()
		expect(state.confirm).not.toHaveBeenCalled()
	})
})
