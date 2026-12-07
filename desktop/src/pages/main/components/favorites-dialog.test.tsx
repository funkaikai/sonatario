// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FavoritesDialog from './favorites-dialog'
import type { FavoriteSource } from '~/lib/favorites'
const mocks = vi.hoisted(() => ({ favorites: vi.fn(), session: vi.fn(), settings: vi.fn() }))
vi.mock('~/providers/favorites', () => ({ useFavorites: mocks.favorites }))
vi.mock('../session', () => ({ useSession: mocks.session }))
vi.mock('~/lib/app', () => ({ openSettingsSection: mocks.settings }))
const source: FavoriteSource = { id: 'source', platform: 'youtube', accountKey: 'abcdef', enabled: true,
	folder: { id: 'WL', title: '稍后观看', url: 'https://www.youtube.com/playlist?list=WL' }, syncedAt: '2026-11-23',
	items: Array.from({ length: 22 }, (_, index) => ({ id: String(index), title: `视频 ${index + 1}`, url: `https://www.youtube.com/watch?v=video${index}`, available: true, isNew: false, state: 'pending' })) }
let favorites: ReturnType<typeof makeFavorites>
function makeFavorites() { return { catalog: { sources: [source] }, open: true, setOpen: vi.fn(), syncing: false, error: '', setError: vi.fn(), sync: vi.fn(), setStates: vi.fn(async () => {}), refresh: vi.fn(async () => {}), isActive: vi.fn(() => false) } }
let session: { inputBusy: boolean; preference: unknown; composer: { submitFavorites: ReturnType<typeof vi.fn> }; resumeInput: ReturnType<typeof vi.fn> }
beforeEach(() => {
	favorites = makeFavorites()
	session = { inputBusy: false, preference: { modelPath: '/models/qwen' }, composer: { submitFavorites: vi.fn(() => true) }, resumeInput: vi.fn() }
	mocks.favorites.mockImplementation(() => favorites)
	mocks.session.mockImplementation(() => session)
	mocks.settings.mockClear()
})
afterEach(cleanup)
describe('favorites inbox', () => {
	const platforms = [
		['bilibili', 'B 站收藏'], ['youtube', 'YouTube 收藏'], ['douyin', '抖音收藏'],
	] as const
	it.each(platforms)('opens %s settings directly from its selected folder', (platform, label) => {
		favorites.catalog.sources = [{ ...source, platform }]
		render(<FavoritesDialog />)
		fireEvent.change(screen.getByRole('combobox', { name: '收藏来源' }), { target: { value: source.id } })
		fireEvent.click(screen.getByRole('button', { name: `${label}设置` }))
		expect(favorites.setOpen).toHaveBeenCalledWith(false)
		expect(mocks.settings).toHaveBeenCalledExactlyOnceWith(`favorites-${platform}`)
	})
	it('offers every platform in all sources, including those without configured folders', async () => {
		render(<FavoritesDialog />)
		fireEvent.keyDown(screen.getByRole('button', { name: '收藏设置' }), { key: 'ArrowDown' })
		for (const [, label] of platforms) expect(await screen.findByRole('menuitem', { name: label })).toBeTruthy()
		expect(mocks.settings).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('menuitem', { name: '抖音收藏' }))
		expect(mocks.settings).toHaveBeenCalledExactlyOnceWith('favorites-douyin')
	})
	it.each(platforms)('can connect %s from an empty inbox', (platform, label) => {
		favorites.catalog.sources = []
		render(<FavoritesDialog />)
		fireEvent.click(screen.getByRole('button', { name: label }))
		expect(mocks.settings).toHaveBeenCalledExactlyOnceWith(`favorites-${platform}`)
	})
	it('never submits during display or sync, caps explicit selection, then enqueues the chosen batch', async () => {
		render(<FavoritesDialog />)
		expect(session.composer.submitFavorites).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '同步收藏' }))
		expect(favorites.sync).toHaveBeenCalledWith(undefined)
		expect(session.composer.submitFavorites).not.toHaveBeenCalled()
		const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
		for (const checkbox of boxes.slice(0, 20)) fireEvent.click(checkbox)
		expect(boxes[20].disabled).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '转录 20 条' }))
		await waitFor(() => expect(session.composer.submitFavorites).toHaveBeenCalledOnce())
		expect(session.composer.submitFavorites.mock.calls[0][0]).toHaveLength(20)
		expect(favorites.setStates).toHaveBeenCalledTimes(20)
	})
	it('rolls submitted state back when composer cannot accept the batch', async () => {
		session.composer.submitFavorites.mockReturnValue(false)
		render(<FavoritesDialog />)
		fireEvent.click(screen.getAllByRole('checkbox')[0])
		fireEvent.click(screen.getByRole('button', { name: '转录 1 条' }))
		await waitFor(() => expect(favorites.setStates).toHaveBeenCalledWith('source', ['0'], 'pending'))
		expect(favorites.setOpen).not.toHaveBeenCalledWith(false)
	})
	it('keeps in-flight and unavailable rows unselectable', () => {
		favorites.isActive.mockReturnValue(true)
		render(<FavoritesDialog />)
		expect(screen.getAllByRole('checkbox').every((box) => (box as HTMLInputElement).disabled)).toBe(true)
	})
	it('keeps Douyin favorites visible and syncable while only submitting supported sources', async () => {
		favorites.catalog.sources = [{ ...source, items: source.items.slice(0, 1) }, { ...source, id: 'douyin', platform: 'douyin',
			items: [{ ...source.items[0], title: '抖音视频', url: 'https://www.douyin.com/video/123' }] }]
		render(<FavoritesDialog />)
		expect(screen.getByText('暂不支持转录')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '同步收藏' }))
		expect(favorites.sync).toHaveBeenCalledWith(undefined)
		const [youtube, douyin] = screen.getAllByRole('checkbox')
		fireEvent.click(douyin)
		expect((screen.getByRole('button', { name: '转录 0 条' }) as HTMLButtonElement).disabled).toBe(true)
		fireEvent.click(youtube)
		fireEvent.click(screen.getByRole('button', { name: '转录 1 条' }))
		await waitFor(() => expect(session.composer.submitFavorites).toHaveBeenCalledOnce())
		expect(favorites.setStates).toHaveBeenCalledExactlyOnceWith('source', ['0'], 'submitted')
	})
})
