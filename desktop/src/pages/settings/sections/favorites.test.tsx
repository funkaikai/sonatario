// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FavoriteFolder, FavoritesAuth, FavoritesLoginChallenge } from '~/lib/favorites'
import type { BilibiliAuthStatus } from '~/lib/media-auth'
import { FavoritesSection } from './favorites'

const invoke = vi.hoisted(() => vi.fn())
const openUrl = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }))
vi.mock('~/lib/media-download', () => ({ ensureMediaDownloader: vi.fn() }))

const bilibiliFolder: FavoriteFolder = {
	id: 'my-folder',
	title: '稍后转录',
	url: 'https://space.bilibili.com/1/favlist?fid=1',
}
const youtubeAuth: FavoritesAuth = { platform: 'youtube', connected: true }

let auth: FavoritesAuth[]
let bilibiliAuth: BilibiliAuthStatus
let folderResult: FavoriteFolder[] | Promise<FavoriteFolder[]>
let douyinAuthorized: boolean
let douyinChallenge: FavoritesLoginChallenge | null

beforeEach(() => {
	auth = [{ platform: 'bilibili', connected: true, accountKey: 'account-a' }, youtubeAuth]
	bilibiliAuth = { state: 'ready', accountName: '账号 A' }
	folderResult = [bilibiliFolder]
	douyinAuthorized = false
	douyinChallenge = { connected: false, qrImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
	invoke.mockReset()
	invoke.mockImplementation(async (command: string, args?: { platform?: string }) => {
		switch (command) {
			case 'favorites_status': return auth
			case 'bilibili_auth_status': return bilibiliAuth
			case 'import_bilibili_cookies':
				auth = [{ platform: 'bilibili', connected: true, accountKey: 'account-b' }, youtubeAuth]
				bilibiliAuth = { state: 'ready', accountName: '账号 B' }
				return bilibiliAuth
			case 'clear_bilibili_auth':
				auth = [{ platform: 'bilibili', connected: false }, youtubeAuth]
				bilibiliAuth = { state: 'missing' }
				return bilibiliAuth
			case 'favorites_folders': return folderResult
			case 'favorites_catalog':
			case 'favorites_select_sources': return { sources: [] }
			case 'favorites_start_login':
				if (args?.platform !== 'douyin') return null
				if (douyinChallenge?.connected) auth = [...auth, { platform: 'douyin', connected: true }]
				return douyinChallenge
			case 'favorites_finish_login':
				if (args?.platform !== 'douyin') return youtubeAuth
				if (!douyinAuthorized) return { platform: 'douyin', connected: false }
				auth = [...auth, { platform: 'douyin', connected: true }]
				return auth[auth.length - 1]
			default: throw new Error(`Unexpected command: ${command}`)
		}
	})
})

afterEach(cleanup)

describe('favorite source settings', () => {
	it('shares the signed-in account with downloads and saves only its folder selection', async () => {
		render(<FavoritesSection platform="bilibili" />)
		await screen.findByText('已登录：账号 A')
		expect(screen.getByRole('button', { name: '重新登录' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: '管理登录' })).toBeNull()
		const load = screen.getByRole('button', { name: '读取收藏夹' })
		await waitFor(() => expect(load.hasAttribute('disabled')).toBe(false))
		fireEvent.click(load)
		fireEvent.click(await screen.findByRole('checkbox', { name: '稍后转录' }))
		fireEvent.click(screen.getByRole('button', { name: '保存检查范围' }))
		await screen.findByText(/检查范围已保存/)
		expect(invoke).toHaveBeenCalledWith('favorites_select_sources', { platform: 'bilibili', folderIds: ['my-folder'], expectedAccountKey: 'account-a' })
	})

	it('enables folder loading on login and clears the folders on logout without leaving the page', async () => {
		bilibiliAuth = { state: 'missing' }
		auth = [youtubeAuth]
		render(<FavoritesSection platform="bilibili" />)
		await screen.findByText('未登录')
		expect(screen.getByRole('button', { name: '扫码登录' })).toBeTruthy()
		const load = () => screen.getByRole('button', { name: '读取收藏夹' })
		expect(load().hasAttribute('disabled')).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '导入登录态' }))
		await screen.findByText('已登录：账号 B')
		await waitFor(() => expect(load().hasAttribute('disabled')).toBe(false))
		fireEvent.click(load())
		await screen.findByRole('checkbox')
		fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
		await screen.findByText('未登录')
		expect(load().hasAttribute('disabled')).toBe(true)
		expect(screen.queryByRole('checkbox')).toBeNull()
		expect(screen.queryByRole('button', { name: '保存检查范围' })).toBeNull()
	})

	it('discards an in-flight folder response from the previous Bilibili account', async () => {
		let resolve!: (folders: FavoriteFolder[]) => void
		folderResult = new Promise((done) => { resolve = done })
		render(<FavoritesSection platform="bilibili" />)
		await waitFor(() => expect(screen.getByRole('button', { name: '读取收藏夹' }).hasAttribute('disabled')).toBe(false))
		fireEvent.click(screen.getByRole('button', { name: '读取收藏夹' }))
		fireEvent.click(screen.getByRole('button', { name: '替换登录态' }))
		await screen.findByText('已登录：账号 B')
		await waitFor(() => expect(screen.getByRole('button', { name: '读取收藏夹' }).hasAttribute('disabled')).toBe(false))
		await act(async () => resolve([bilibiliFolder]))
		expect(screen.queryByRole('checkbox')).toBeNull()
		expect(screen.queryByRole('button', { name: '保存检查范围' })).toBeNull()
		folderResult = [{ ...bilibiliFolder, title: '新账号收藏夹' }]
		fireEvent.click(screen.getByRole('button', { name: '读取收藏夹' }))
		await screen.findByRole('checkbox', { name: '新账号收藏夹' })
	})

	it('opens directly on YouTube account management', async () => {
		render(<FavoritesSection platform="youtube" />)
		await screen.findByText('登录态已保存 · 同步时验证')
		expect(screen.getByRole('heading', { name: 'YouTube 账号' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: '管理登录' })).toBeNull()
		expect(screen.getByRole('button', { name: '导入 Cookie 文件' })).toBeTruthy()
		expect(screen.getByRole('button', { name: '断开连接' })).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '重新连接' }))
		fireEvent.click(await screen.findByRole('button', { name: '我已登录，保存连接' }))
		await screen.findByText('登录态已保存，请读取收藏夹验证。')
		expect(invoke).toHaveBeenCalledWith('favorites_start_login', { platform: 'youtube' })
		expect(invoke).toHaveBeenCalledWith('favorites_finish_login', { platform: 'youtube' })
	})

	it('uses the official CLI QR challenge for Douyin and enables folders after authorization', async () => {
		render(<FavoritesSection platform="douyin" />)
		await waitFor(() => expect(screen.getByRole('button', { name: '扫码授权抖音' }).hasAttribute('disabled')).toBe(false))
		expect(screen.queryByRole('button', { name: /导入 Cookie 文件|打开登录窗口|安装指南/ })).toBeNull()
		expect(screen.getByRole('button', { name: '读取收藏夹' }).hasAttribute('disabled')).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '扫码授权抖音' }))
		await screen.findByRole('img', { name: '抖音授权二维码' })
		fireEvent.click(screen.getByRole('button', { name: '抖音 CLI 使用说明' }))
		expect(openUrl).toHaveBeenLastCalledWith('https://lf3-cdn-tos.draftstatic.com/obj/ies-hotsoon-draft/microapp/86028a46-aa98-44d8-96eb-7b6add11cbe9.html')
		await waitFor(() => expect(screen.getByRole('button', { name: '检查授权' }).hasAttribute('disabled')).toBe(false))
		expect(invoke).toHaveBeenCalledWith('favorites_start_login', { platform: 'douyin' })
		fireEvent.click(screen.getByRole('button', { name: '检查授权' }))
		await screen.findByText(/尚未确认抖音授权/)
		expect(screen.getByRole('img', { name: '抖音授权二维码' })).toBeTruthy()
		douyinAuthorized = true
		fireEvent.click(screen.getByRole('button', { name: '检查授权' }))
		await screen.findByText('已连接 · 同步时验证')
		expect(screen.queryByRole('img', { name: '抖音授权二维码' })).toBeNull()
		expect(screen.getByRole('button', { name: '读取收藏夹' }).hasAttribute('disabled')).toBe(false)
		expect(invoke).toHaveBeenCalledWith('favorites_finish_login', { platform: 'douyin' })
	})

	it('uses a confirmed CLI session immediately when no QR is needed', async () => {
		douyinChallenge = { connected: true }
		render(<FavoritesSection platform="douyin" />)
		await waitFor(() => expect(screen.getByRole('button', { name: '扫码授权抖音' }).hasAttribute('disabled')).toBe(false))
		fireEvent.click(screen.getByRole('button', { name: '扫码授权抖音' }))
		await screen.findByText('已连接 · 同步时验证')
		expect(screen.queryByRole('img', { name: '抖音授权二维码' })).toBeNull()
		expect(screen.getByRole('button', { name: '读取收藏夹' }).hasAttribute('disabled')).toBe(false)
		expect(invoke).not.toHaveBeenCalledWith('favorites_finish_login', { platform: 'douyin' })
	})

	it('requires either confirmed authorization or the CLI-generated PNG', async () => {
		douyinChallenge = null
		render(<FavoritesSection platform="douyin" />)
		await waitFor(() => expect(screen.getByRole('button', { name: '扫码授权抖音' }).hasAttribute('disabled')).toBe(false))
		fireEvent.click(screen.getByRole('button', { name: '扫码授权抖音' }))
		await screen.findByText(/未收到抖音授权二维码/)
		expect(screen.getByRole('button', { name: '读取收藏夹' }).hasAttribute('disabled')).toBe(true)
		expect(screen.getByText(/抖音收藏目前仅同步清单/)).toBeTruthy()
	})
})
