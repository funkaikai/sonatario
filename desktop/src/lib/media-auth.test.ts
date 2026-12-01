import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bilibiliAuthStatus, cancelBilibiliQrLogin, clearBilibiliAuth, importBilibiliCookies, pollBilibiliQrLogin, startBilibiliQrLogin } from './media-auth'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

beforeEach(() => vi.resetAllMocks())

describe('Bilibili auth command boundary', () => {
	it('invokes native status and clear without Cookie data or paths', async () => {
		invoke.mockResolvedValue({ state: 'missing' })
		await expect(bilibiliAuthStatus()).resolves.toEqual({ state: 'missing' })
		await expect(clearBilibiliAuth()).resolves.toEqual({ state: 'missing' })
		expect(invoke.mock.calls).toEqual([['bilibili_auth_status'], ['clear_bilibili_auth']])
	})

	it('lets native selection return status or cancellation without passing file arguments', async () => {
		invoke.mockResolvedValueOnce({ state: 'ready', expiresAt: 1_900_000_000 }).mockResolvedValueOnce(null)
		await expect(importBilibiliCookies()).resolves.toEqual({ state: 'ready', expiresAt: 1_900_000_000 })
		await expect(importBilibiliCookies()).resolves.toBeNull()
		expect(invoke.mock.calls).toEqual([['import_bilibili_cookies'], ['import_bilibili_cookies']])
	})

	it('uses only a local request ID for QR generation, polling and cancellation', async () => {
		const requestId = 'cf589281-fdfb-444a-8ca3-2fb1b2508895'
		const code = { sessionId: requestId, modules: [[true, false], [false, true]], expiresAt: 1_900_000_000 }
		const result = { state: 'authenticated', auth: { state: 'ready', accountName: '测试账号' } }
		invoke.mockResolvedValueOnce(code).mockResolvedValueOnce(result).mockResolvedValueOnce(undefined)
		await expect(startBilibiliQrLogin(requestId)).resolves.toEqual(code)
		await expect(pollBilibiliQrLogin(requestId)).resolves.toEqual(result)
		await expect(cancelBilibiliQrLogin(requestId)).resolves.toBeUndefined()
		expect(invoke.mock.calls).toEqual([
			['start_bilibili_qr_login', { requestId }],
			['poll_bilibili_qr_login', { sessionId: requestId }],
			['cancel_bilibili_qr_login', { sessionId: requestId }],
		])
	})
})
