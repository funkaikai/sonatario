// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BilibiliQrCode, BilibiliQrPoll } from '~/lib/media-auth'
import { BilibiliQrDialog } from './bilibili-qr-dialog'

const api = vi.hoisted(() => ({ start: vi.fn(), poll: vi.fn(), cancel: vi.fn() }))
vi.mock('~/lib/media-auth', () => ({ startBilibiliQrLogin: api.start, pollBilibiliQrLogin: api.poll, cancelBilibiliQrLogin: api.cancel }))

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason: Error) => void
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
	return { promise, resolve, reject }
}

function code(sessionId: string, seconds = 180): BilibiliQrCode {
	return { sessionId, modules: [[true, false], [false, true]], expiresAt: Date.now() / 1000 + seconds }
}

beforeEach(() => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date('2026-11-22T00:00:00Z'))
	vi.resetAllMocks()
	api.start.mockImplementation(async (id: string) => code(id))
	api.poll.mockResolvedValue({ state: 'waiting' })
	api.cancel.mockResolvedValue(undefined)
})
afterEach(() => {
	cleanup()
	vi.useRealTimers()
})

async function open() {
	const authenticated = vi.fn()
	const change = vi.fn()
	const view = render(<BilibiliQrDialog open onOpenChange={change} onAuthenticated={authenticated} />)
	await act(async () => {})
	return { ...view, authenticated, change }
}

describe('Bilibili QR login dialog', () => {
	it('renders a black and white code with a quiet zone, then waits for phone confirmation and saves the returned account', async () => {
		api.poll.mockResolvedValueOnce({ state: 'confirming' }).mockResolvedValueOnce({
			state: 'authenticated', auth: { state: 'ready', accountName: '测试账号' },
		})
		const { authenticated } = await open()
		const image = screen.getByRole('img', { name: 'B 站登录二维码' })
		expect(image.getAttribute('viewBox')).toBe('0 0 10 10')
		expect(image.querySelector('path')?.getAttribute('d')).toBe('M4 4h1v1h-1zM5 5h1v1h-1z')
		expect(screen.getByText('请使用 B 站 App 扫码')).toBeTruthy()
		await act(async () => vi.advanceTimersByTimeAsync(2000))
		expect(screen.getByText('扫码成功，请在手机上确认登录')).toBeTruthy()
		await act(async () => vi.advanceTimersByTimeAsync(2000))
		expect(screen.getByText('登录成功')).toBeTruthy()
		expect(screen.getByText('已登录：测试账号')).toBeTruthy()
		expect(authenticated).toHaveBeenCalledExactlyOnceWith({ state: 'ready', accountName: '测试账号' })
		expect(screen.queryByRole('img')).toBeNull()
		await act(async () => vi.advanceTimersByTimeAsync(10_000))
		expect(api.poll).toHaveBeenCalledTimes(2)
	})

	it('refreshes an expired code with a new request ID', async () => {
		api.poll.mockResolvedValueOnce({ state: 'expired' })
		await open()
		const first = api.start.mock.calls[0][0]
		await act(async () => vi.advanceTimersByTimeAsync(2000))
		expect(screen.getByText('二维码已过期')).toBeTruthy()
		expect(screen.queryByRole('img')).toBeNull()
		expect(api.cancel).toHaveBeenCalledWith(first)
		fireEvent.click(screen.getByRole('button', { name: '重新获取二维码' }))
		await act(async () => {})
		expect(api.start).toHaveBeenCalledTimes(2)
		expect(api.start.mock.calls[1][0]).not.toBe(first)
		expect(screen.getByRole('img')).toBeTruthy()
	})

	it('expires locally and ignores a response that arrives after expiry', async () => {
		api.start.mockImplementation(async (id: string) => code(id, 3))
		const pending = deferred<BilibiliQrPoll>()
		api.poll.mockReturnValueOnce(pending.promise)
		const { authenticated } = await open()
		await act(async () => vi.advanceTimersByTimeAsync(3000))
		expect(screen.getByText('二维码已过期')).toBeTruthy()
		await act(async () => pending.resolve({ state: 'authenticated', auth: { state: 'ready' } }))
		expect(authenticated).not.toHaveBeenCalled()
	})

	it('cancels a generating request on close and ignores its late completion', async () => {
		const pending = deferred<BilibiliQrCode>()
		api.start.mockReturnValueOnce(pending.promise)
		const { authenticated, change, rerender } = await open()
		const id = api.start.mock.calls[0][0]
		fireEvent.click(screen.getByRole('button', { name: '取消' }))
		expect(api.cancel).toHaveBeenCalledExactlyOnceWith(id)
		expect(change).toHaveBeenCalledWith(false)
		rerender(<BilibiliQrDialog open={false} onOpenChange={change} onAuthenticated={authenticated} />)
		await act(async () => pending.resolve(code(id)))
		await act(async () => vi.advanceTimersByTimeAsync(10_000))
		expect(api.poll).not.toHaveBeenCalled()
		expect(authenticated).not.toHaveBeenCalled()
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('ignores a late authenticated poll after unmount', async () => {
		const pending = deferred<BilibiliQrPoll>()
		api.poll.mockReturnValueOnce(pending.promise)
		const { authenticated, unmount } = await open()
		await act(async () => vi.advanceTimersByTimeAsync(2000))
		unmount()
		await act(async () => pending.resolve({ state: 'authenticated', auth: { state: 'ready' } }))
		expect(authenticated).not.toHaveBeenCalled()
		expect(api.cancel).toHaveBeenCalledOnce()
	})

	it('does not overlap polls while the network is slow', async () => {
		const pending = deferred<BilibiliQrPoll>()
		api.poll.mockReturnValueOnce(pending.promise)
		await open()
		await act(async () => vi.advanceTimersByTimeAsync(20_000))
		expect(api.poll).toHaveBeenCalledOnce()
		await act(async () => pending.resolve({ state: 'waiting' }))
		await act(async () => vi.advanceTimersByTimeAsync(2000))
		expect(api.poll).toHaveBeenCalledTimes(2)
	})

	it.each(['start', 'poll'] as const)('hides raw %s errors and allows a new attempt', async (operation) => {
		api[operation].mockRejectedValueOnce(new Error('SESSDATA=secret https://example.com/?ticket=secret'))
		await open()
		if (operation === 'poll') await act(async () => vi.advanceTimersByTimeAsync(2000))
		expect(screen.getByRole('alert').textContent).not.toMatch(/secret|SESSDATA|ticket|https:/)
		fireEvent.click(screen.getByRole('button', { name: '重新获取二维码' }))
		await act(async () => {})
		expect(screen.getByRole('img')).toBeTruthy()
	})

	it('rejects an unexpected session response without starting polls', async () => {
		api.start.mockResolvedValueOnce(code('unrelated-session'))
		await open()
		expect(screen.getByRole('alert')).toBeTruthy()
		expect(screen.queryByRole('img')).toBeNull()
		await act(async () => vi.advanceTimersByTimeAsync(4000))
		expect(api.poll).not.toHaveBeenCalled()
	})

	it.each([
		['qr_protocol', 'B 站登录响应格式异常'],
		['qr_network', '无法连接 B 站登录服务'],
		['auth_storage', '无法保存本机登录态'],
	])('explains native %s failures without rendering their raw messages', async (code, message) => {
		api.start.mockRejectedValueOnce({ code, message: 'SESSDATA=secret https://example.com/?ticket=secret' })
		await open()
		expect(screen.getByRole('alert').textContent).toContain(message)
		expect(screen.getByRole('alert').textContent).not.toMatch(/secret|SESSDATA|ticket|https:/)
	})

	it('cancels Strict Mode generation and ignores its late response', async () => {
		const old = deferred<BilibiliQrCode>()
		api.start.mockReturnValueOnce(old.promise)
		const authenticated = vi.fn()
		render(<StrictMode><BilibiliQrDialog open onOpenChange={vi.fn()} onAuthenticated={authenticated} /></StrictMode>)
		await act(async () => {})
		const first = api.start.mock.calls[0][0]
		const second = api.start.mock.calls[1][0]
		expect(api.cancel).toHaveBeenCalledWith(first)
		expect(second).not.toBe(first)
		await act(async () => old.resolve(code(first)))
		await act(async () => vi.advanceTimersByTimeAsync(2000))
		expect(api.poll).toHaveBeenCalledExactlyOnceWith(second)
	})
})
