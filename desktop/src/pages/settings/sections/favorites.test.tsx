// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FavoriteFolder, FavoritesAuth } from '~/lib/favorites'
import { FavoritesSection } from './favorites'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('~/lib/media-download', () => ({ ensureMediaDownloader: vi.fn() }))

const bilibiliFolder: FavoriteFolder = {
	id: 'my-folder',
	title: '稍后转录',
	url: 'https://space.bilibili.com/1/favlist?fid=1',
}
const youtubeAuth: FavoritesAuth = { platform: 'youtube', connected: true }

let auth: FavoritesAuth[]

beforeEach(() => {
	auth = [{ platform: 'bilibili', connected: true }, youtubeAuth]
	invoke.mockReset()
	invoke.mockImplementation(async (command: string) => {
		switch (command) {
			case 'favorites_status': return auth
			case 'favorites_folders': return [bilibiliFolder]
			case 'favorites_catalog':
			case 'favorites_select_sources': return { sources: [] }
			case 'favorites_start_login': return undefined
			case 'favorites_finish_login': return youtubeAuth
			default: throw new Error(`Unexpected command: ${command}`)
		}
	})
})

afterEach(cleanup)

describe('favorite source settings', () => {
	it('routes Bilibili login management to its settings and keeps folder selection available', async () => {
		const onManageBilibiliLogin = vi.fn()
		render(<FavoritesSection onManageBilibiliLogin={onManageBilibiliLogin} />)
		await screen.findByText('登录态已保存 · 同步时验证')
		expect(screen.queryByRole('button', { name: /扫码连接|重新连接|导入 Cookie 文件|断开连接/ })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '管理登录' }))
		expect(onManageBilibiliLogin).toHaveBeenCalledOnce()

		fireEvent.click(screen.getByRole('button', { name: '读取收藏夹' }))
		fireEvent.click(await screen.findByRole('checkbox', { name: '稍后转录' }))
		fireEvent.click(screen.getByRole('button', { name: '保存检查范围' }))
		await screen.findByText(/检查范围已保存/)
		expect(invoke).toHaveBeenCalledWith('favorites_select_sources', { platform: 'bilibili', folderIds: ['my-folder'] })
	})

	it('offers the same Bilibili management link while signed out', async () => {
		auth = [{ platform: 'bilibili', connected: false }, youtubeAuth]
		const onManageBilibiliLogin = vi.fn()
		render(<FavoritesSection onManageBilibiliLogin={onManageBilibiliLogin} />)
		await waitFor(() => expect(screen.getByRole('button', { name: 'B 站' }).hasAttribute('disabled')).toBe(false))
		expect(screen.getByText('未连接')).toBeTruthy()
		expect(screen.getByRole('button', { name: '读取收藏夹' }).hasAttribute('disabled')).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '管理登录' }))
		expect(onManageBilibiliLogin).toHaveBeenCalledOnce()
	})

	it('keeps YouTube account management in favorite sources', async () => {
		const onManageBilibiliLogin = vi.fn()
		render(<FavoritesSection onManageBilibiliLogin={onManageBilibiliLogin} />)
		await screen.findByText('登录态已保存 · 同步时验证')
		fireEvent.click(screen.getByRole('button', { name: 'YouTube' }))
		expect(screen.queryByRole('button', { name: '管理登录' })).toBeNull()
		expect(screen.getByRole('button', { name: '导入 Cookie 文件' })).toBeTruthy()
		expect(screen.getByRole('button', { name: '断开连接' })).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '重新连接' }))
		fireEvent.click(await screen.findByRole('button', { name: '我已登录，保存连接' }))
		await screen.findByText('登录态已保存，请读取收藏夹验证。')
		expect(invoke).toHaveBeenCalledWith('favorites_start_login', { platform: 'youtube' })
		expect(invoke).toHaveBeenCalledWith('favorites_finish_login', { platform: 'youtube' })
		expect(onManageBilibiliLogin).not.toHaveBeenCalled()
	})
})
