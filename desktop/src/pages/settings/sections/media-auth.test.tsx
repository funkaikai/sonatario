// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BilibiliAuthStatus } from '~/lib/media-auth'
import { MediaAuthSection } from './media-auth'

const api = vi.hoisted(() => ({ status: vi.fn(), import: vi.fn(), clear: vi.fn(), start: vi.fn(), poll: vi.fn(), cancel: vi.fn(), notifyFavoritesChanged: vi.fn() }))
vi.mock('~/lib/favorites', () => ({ notifyFavoritesChanged: api.notifyFavoritesChanged }))
vi.mock('~/lib/media-auth', () => ({
	bilibiliAuthStatus: api.status, importBilibiliCookies: api.import, clearBilibiliAuth: api.clear,
	startBilibiliQrLogin: api.start, pollBilibiliQrLogin: api.poll, cancelBilibiliQrLogin: api.cancel,
}))

beforeEach(() => {
	vi.resetAllMocks()
	api.status.mockResolvedValue({ state: 'missing' })
	api.import.mockResolvedValue({ state: 'ready' })
	api.clear.mockResolvedValue({ state: 'missing' })
	api.start.mockImplementation(async (id: string) => ({ sessionId: id, modules: [[true]], expiresAt: Math.floor(Date.now() / 1000) + 180 }))
	api.poll.mockResolvedValue({ state: 'waiting' })
	api.cancel.mockResolvedValue(undefined)
})
afterEach(() => {
	cleanup()
	vi.useRealTimers()
})

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: Error) => void
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
	return { promise, resolve, reject }
}

async function open() {
	const result = render(<MediaAuthSection />)
	await waitFor(() => expect(screen.getByRole('button', { name: '导入登录态' }).hasAttribute('disabled')).toBe(false))
	return result
}

describe('Bilibili session settings', () => {
	it('keeps the native picker as a fallback and makes local persistence visible', async () => {
		await open()
		expect(screen.getByText('未登录')).toBeTruthy()
		expect(api.notifyFavoritesChanged).not.toHaveBeenCalled()
		expect(screen.getByRole('button', { name: '扫码登录' })).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '导入登录态' }))
		expect(await screen.findByText('已导入（尚未验证）')).toBeTruthy()
		expect(api.import).toHaveBeenCalledExactlyOnceWith()
		expect(api.notifyFavoritesChanged).toHaveBeenCalledOnce()
		expect(screen.getByRole('button', { name: '替换登录态' })).toBeTruthy()
		expect(screen.getByText(/重启后可继续使用/)).toBeTruthy()
		expect(screen.getByText(/平台仍可能拒绝访问/)).toBeTruthy()
	})

	it('keeps an existing session when replacement is cancelled', async () => {
		api.status.mockResolvedValue({ state: 'ready' })
		api.import.mockResolvedValue(null)
		render(<MediaAuthSection />)
		fireEvent.click(await screen.findByRole('button', { name: '替换登录态' }))
		await waitFor(() => expect(screen.getByRole('button', { name: '替换登录态' }).hasAttribute('disabled')).toBe(false))
		expect(api.import).toHaveBeenCalledOnce()
		expect(api.notifyFavoritesChanged).not.toHaveBeenCalled()
		expect(screen.getByText('已导入（尚未验证）')).toBeTruthy()
		expect(screen.queryByRole('alert')).toBeNull()
	})

	it('shows the new local expiry after replacing an existing session', async () => {
		const expiresAt = Math.floor(Date.now() / 1000) + 600
		api.status.mockResolvedValue({ state: 'ready' })
		api.import.mockResolvedValue({ state: 'ready', expiresAt })
		render(<MediaAuthSection />)
		fireEvent.click(await screen.findByRole('button', { name: '替换登录态' }))
		expect(await screen.findByText(`本地有效期至 ${new Date(expiresAt * 1000).toLocaleString()}`)).toBeTruthy()
		expect(screen.getByText('已导入（尚未验证）')).toBeTruthy()
	})

	it('replaces an expired session and clears native authorization', async () => {
		api.status.mockResolvedValue({ state: 'expired' })
		await open()
		expect(screen.getByText('登录已过期，请重新登录')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '导入登录态' }))
		await screen.findByText('已导入（尚未验证）')
		fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
		expect(await screen.findByText('未登录')).toBeTruthy()
		expect(api.clear).toHaveBeenCalledExactlyOnceWith()
		expect(api.notifyFavoritesChanged).toHaveBeenCalledTimes(2)
		expect(screen.queryByRole('button', { name: '退出登录' })).toBeNull()
	})

	it.each(['status', 'import', 'clear'] as const)('sanitizes %s errors and allows a fresh attempt', async (operation) => {
		api.status.mockResolvedValue({ state: 'ready' })
		api[operation].mockRejectedValueOnce(new Error('/private/cookies.txt SESSDATA=secret https://example.com/?token=secret'))
		render(<MediaAuthSection />)
		if (operation === 'import') fireEvent.click(await screen.findByRole('button', { name: '替换登录态' }))
		if (operation === 'clear') fireEvent.click(await screen.findByRole('button', { name: '退出登录' }))
		expect(await screen.findByRole('alert')).toBeTruthy()
		expect(screen.getByRole('alert').textContent).not.toMatch(/secret|SESSDATA|private|https:/)
		expect(api.notifyFavoritesChanged).not.toHaveBeenCalled()
		if (operation === 'status') fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
		if (operation === 'import') fireEvent.click(screen.getByRole('button', { name: '替换登录态' }))
		if (operation === 'clear') fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
	})

	it('does not open another picker or clear authorization while import is pending', async () => {
		const pending = deferred<BilibiliAuthStatus | null>()
		api.import.mockReturnValue(pending.promise)
		api.status.mockResolvedValue({ state: 'ready' })
		render(<MediaAuthSection />)
		const replace = await screen.findByRole('button', { name: '替换登录态' })
		fireEvent.click(replace)
		fireEvent.click(replace)
		fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
		fireEvent.click(screen.getByRole('button', { name: '重新登录' }))
		fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
		expect(api.import).toHaveBeenCalledOnce()
		expect(api.clear).not.toHaveBeenCalled()
		expect(api.status).toHaveBeenCalledOnce()
		expect(api.start).not.toHaveBeenCalled()
		await act(async () => pending.resolve({ state: 'ready' }))
	})

	it.each(['resolve', 'reject'] as const)('ignores a late import %s after unmount', async (completion) => {
		const pending = deferred<BilibiliAuthStatus | null>()
		api.import.mockReturnValue(pending.promise)
		const { unmount } = await open()
		fireEvent.click(screen.getByRole('button', { name: '导入登录态' }))
		unmount()
		await act(async () => completion === 'resolve' ? pending.resolve({ state: 'ready' }) : pending.reject(new Error('secret')))
		expect(screen.queryByRole('alert')).toBeNull()
		expect(api.notifyFavoritesChanged).toHaveBeenCalledTimes(completion === 'resolve' ? 1 : 0)
	})

	it('ignores stale status responses during Strict Mode remount', async () => {
		const old = deferred<BilibiliAuthStatus>()
		api.status.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ state: 'ready' })
		render(<StrictMode><MediaAuthSection /></StrictMode>)
		await screen.findByText('已导入（尚未验证）')
		await act(async () => old.resolve({ state: 'missing' }))
		expect(screen.queryByText('未登录')).toBeNull()
	})

	it('refreshes status when the settings window regains focus', async () => {
		await open()
		api.status.mockResolvedValue({ state: 'expired' })
		fireEvent.focus(window)
		expect(await screen.findByText('登录已过期，请重新登录')).toBeTruthy()
	})

	it('marks the displayed session expired at its known local expiry', async () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2026-11-03T00:00:00Z'))
		api.status.mockResolvedValue({ state: 'ready', expiresAt: Math.floor(Date.now() / 1000) + 90 })
		render(<MediaAuthSection />)
		await act(async () => {})
		expect(screen.getByText('已导入（尚未验证）')).toBeTruthy()
		await act(async () => vi.advanceTimersByTimeAsync(90_000))
		expect(screen.getByText('登录已过期，请重新登录')).toBeTruthy()
	})

	it('shows a saved QR account and exposes relogin and logout', async () => {
		api.status.mockResolvedValue({ state: 'ready', accountName: '测试账号' })
		render(<MediaAuthSection />)
		expect(await screen.findByText('已登录：测试账号')).toBeTruthy()
		expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
		expect(await screen.findByText('未登录')).toBeTruthy()
		expect(screen.queryByText('已登录：测试账号')).toBeNull()
	})

	it('blocks import and focus refresh while scanning, then updates the account on success', async () => {
		vi.useFakeTimers()
		api.poll.mockResolvedValueOnce({ state: 'authenticated', auth: { state: 'ready', accountName: '扫码账号' } })
		render(<MediaAuthSection />)
		await act(async () => {})
		fireEvent.click(screen.getByRole('button', { name: '扫码登录' }))
		await act(async () => {})
		fireEvent.click(screen.getByRole('button', { name: '导入登录态', hidden: true }))
		fireEvent.focus(window)
		expect(api.import).not.toHaveBeenCalled()
		expect(api.status).toHaveBeenCalledOnce()
		await act(async () => vi.advanceTimersByTimeAsync(2000))
		expect(screen.getByText('登录成功')).toBeTruthy()
		expect(api.notifyFavoritesChanged).toHaveBeenCalledOnce()
		fireEvent.click(screen.getByRole('button', { name: '完成' }))
		await act(async () => {})
		expect(screen.getByText('已登录：扫码账号')).toBeTruthy()
		expect(screen.getByRole('button', { name: '重新登录' }).hasAttribute('disabled')).toBe(false)
	})
})
