// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShareAccount, ShareConnection } from '~/lib/content-share'
import { ContentSharingSection } from './content-sharing'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), openUrl: vi.fn(), writeText: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.openUrl }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: mocks.writeText }))

const connected: ShareConnection = { serverUrl: 'ws://127.0.0.1:19527', hasToken: true, connected: true }
function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
	return { promise, resolve, reject }
}
function token() { return screen.getByLabelText('扩展 Token') as HTMLInputElement }
function save() { fireEvent.click(screen.getByRole('button', { name: '保存连接' })) }
function account(platform: string) { return within(screen.getByRole('region', { name: `${platform}账号` })) }
async function ready() {
	const view = render(<ContentSharingSection />)
	await screen.findByText('浏览器扩展已连接')
	return view
}
function defaultInvocation(command: string, args?: { platform?: string }) {
	if (command === 'share_connection_status' || command === 'share_connection_save') return Promise.resolve({ ...connected })
	if (command === 'share_platform_auth') return Promise.resolve({ authenticated: true, username: `${args?.platform}-user` })
	throw new Error(`Unexpected command: ${command}`)
}

beforeEach(() => {
	vi.resetAllMocks()
	mocks.invoke.mockImplementation(defaultInvocation)
	mocks.openUrl.mockResolvedValue(undefined)
	mocks.writeText.mockResolvedValue(undefined)
})
afterEach(cleanup)

describe('content sharing settings', () => {
	it('restores saved connection without exposing a token or automatically saving and does not poll', async () => {
		await ready()
		expect(token().value).toBe('')
		expect(token().type).toBe('password')
		expect(token().placeholder).toBe('Token 已保存，留空保留')
		const address = screen.getByLabelText('扩展服务器地址') as HTMLInputElement
		expect(address.value).toBe(connected.serverUrl)
		expect(address.readOnly).toBe(true)
		expect(account('CSDN').getByText('已登录 · csdn-user')).toBeTruthy()
		expect(account('知乎').getByText('已登录 · zhihu-user')).toBeTruthy()
		expect(account('掘金').getByText('已登录 · juejin-user')).toBeTruthy()
		fireEvent.focus(window)
		expect(mocks.invoke.mock.calls).toEqual([
			['share_connection_status'], ['share_platform_auth', { platform: 'csdn' }],
			['share_platform_auth', { platform: 'zhihu' }], ['share_platform_auth', { platform: 'juejin' }],
		])
		fireEvent.click(screen.getByRole('button', { name: '复制扩展服务器地址' }))
		await waitFor(() => expect(mocks.writeText).toHaveBeenCalledExactlyOnceWith(connected.serverUrl))
	})

	it('reuses saved configuration after reopening and sends an empty token to preserve it', async () => {
		const view = await ready()
		view.unmount()
		await ready()
		expect(token().value).toBe('')
		save()
		await screen.findByText('连接配置已保存，下次自动复用。')
		await screen.findByText('浏览器扩展已连接')
		expect(mocks.invoke).toHaveBeenCalledWith('share_connection_save', { token: '' })
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'share_connection_status')).toHaveLength(2)
		expect(token().placeholder).toBe('Token 已保存，留空保留')
	})

	it('requires a token for the first save, clears the token after saving, and checks no accounts while disconnected', async () => {
		mocks.invoke.mockImplementation((command) => {
			if (command === 'share_connection_status') return Promise.resolve({ ...connected, hasToken: false, connected: false })
			if (command === 'share_connection_save') return Promise.resolve({ ...connected, connected: false })
			throw new Error('Account checks must wait for the browser')
		})
		render(<ContentSharingSection />)
		await screen.findByText('尚未配置连接')
		expect(screen.getByRole('button', { name: '保存连接' }).hasAttribute('disabled')).toBe(true)
		fireEvent.change(token(), { target: { value: ' local-extension-token ' } })
		save()
		await screen.findByText('Token 已保存 · 等待浏览器连接')
		expect(mocks.invoke).toHaveBeenCalledWith('share_connection_save', { token: 'local-extension-token' })
		expect(token().value).toBe('')
		expect(screen.queryByDisplayValue(' local-extension-token ')).toBeNull()
		expect(mocks.invoke.mock.calls.some(([command]) => command === 'share_platform_auth')).toBe(false)
	})

	it('checks accounts sequentially and keeps checking the remaining platforms after one fails', async () => {
		const first = deferred<ShareAccount>()
		mocks.invoke.mockImplementation((command, args) => {
			if (command === 'share_platform_auth' && args.platform === 'csdn') return first.promise
			if (command === 'share_platform_auth' && args.platform === 'zhihu') return Promise.reject({ code: 'share_auth_failed', message: 'secret-token' })
			return defaultInvocation(command, args)
		})
		render(<ContentSharingSection />)
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('share_platform_auth', { platform: 'csdn' }))
		expect(mocks.invoke).not.toHaveBeenCalledWith('share_platform_auth', { platform: 'zhihu' })
		await act(async () => first.resolve({ authenticated: true, username: 'csdn-account' }))
		await screen.findByText('浏览器扩展已连接')
		expect(account('CSDN').getByText('已登录 · csdn-account')).toBeTruthy()
		expect(account('知乎').getByText(/无法检查\s*所选平台\s*账号/)).toBeTruthy()
		expect(account('掘金').getByText('已登录 · juejin-user')).toBeTruthy()
		expect(screen.queryByText(/secret-token/)).toBeNull()
	})

	it('keeps existing account states visible during an explicit refresh and prevents duplicate requests', async () => {
		await ready()
		const next = deferred<ShareConnection>()
		mocks.invoke.mockImplementation((command, args) => command === 'share_connection_status' ? next.promise : defaultInvocation(command, args))
		const check = screen.getByRole('button', { name: '检查连接' })
		fireEvent.click(check); fireEvent.click(check)
		expect(check.hasAttribute('disabled')).toBe(true)
		expect(account('CSDN').getByText('已登录 · csdn-user')).toBeTruthy()
		expect(account('知乎').getByText('已登录 · zhihu-user')).toBeTruthy()
		expect(account('掘金').getByText('已登录 · juejin-user')).toBeTruthy()
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'share_connection_status')).toHaveLength(2)
		await act(async () => next.resolve({ ...connected }))
		await screen.findByText('浏览器扩展已连接')
	})

	it('keeps a failed token draft available for retry and hides native error details', async () => {
		await ready()
		mocks.invoke.mockImplementation((command, args) => command === 'share_connection_save'
			? Promise.reject({ code: 'share_config', message: 'secret-token /private/config' }) : defaultInvocation(command, args))
		fireEvent.change(token(), { target: { value: 'replacement-token' } })
		save()
		expect((await screen.findByRole('alert')).textContent).toBe('无法保存本机连接配置，请检查 Token 和应用目录权限。')
		expect(token().value).toBe('replacement-token')
		expect(screen.queryByText(/secret-token|private\/config/)).toBeNull()
	})

	it('ignores account results from a page that has already closed', async () => {
		const pending = deferred<ShareAccount>()
		mocks.invoke.mockImplementation((command, args) => command === 'share_platform_auth' && args.platform === 'csdn'
			? pending.promise : defaultInvocation(command, args))
		const view = render(<ContentSharingSection />)
		await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('share_platform_auth', { platform: 'csdn' }))
		view.unmount()
		await act(async () => pending.resolve({ authenticated: true, username: 'closed-page-account' }))
		expect(mocks.invoke).not.toHaveBeenCalledWith('share_platform_auth', { platform: 'zhihu' })
		mocks.invoke.mockImplementation(defaultInvocation)
		await ready()
		expect(screen.queryByText(/closed-page-account/)).toBeNull()
	})

	it('opens each known platform homepage without reading credentials or sending articles', async () => {
		await ready()
		fireEvent.click(screen.getByRole('button', { name: '打开CSDN' }))
		fireEvent.click(screen.getByRole('button', { name: '打开知乎' }))
		fireEvent.click(screen.getByRole('button', { name: '打开掘金' }))
		await waitFor(() => expect(mocks.openUrl.mock.calls).toEqual([
			['https://www.csdn.net/'], ['https://www.zhihu.com/'], ['https://juejin.cn/'],
		]))
		expect(mocks.invoke.mock.calls.some(([command]) => command === 'share_save_drafts')).toBe(false)
	})
})
