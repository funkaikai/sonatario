// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FavoritesCatalog } from '~/lib/favorites'

const mocks = vi.hoisted(() => ({ catalog: vi.fn(), sync: vi.fn(), setState: vi.fn(), toast: vi.fn(), session: { composer: { items: [] as unknown[] }, queue: { jobs: [] as unknown[] } } }))
vi.mock('~/lib/favorites', () => ({
	FAVORITES_CHANGED: 'favorites-changed', favoritesApi: { catalog: mocks.catalog, sync: mocks.sync, setState: mocks.setState },
	favoritesError: (error: unknown) => error instanceof Error ? error.message : 'failed',
}))
vi.mock('~/pages/main/session', () => ({ useSession: () => mocks.session }))
vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('~/components/ui/button', () => ({ Button: () => null }))
import { FavoritesProvider, FavoritesStore, useFavorites } from './favorites'

function catalog(state: 'pending' | 'submitted' | 'done' = 'pending'): FavoritesCatalog {
	return { sources: [{ id: 'source', platform: 'bilibili', accountKey: 'account', enabled: true,
		folder: { id: 'folder', title: '收藏', url: 'https://www.bilibili.com/' },
		items: [{ id: 'video', title: '视频', url: 'https://www.bilibili.com/video/BVtest', available: true, isNew: true, state }],
	}] }
}
function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (cause: Error) => void
	const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
	return { promise, resolve, reject }
}
function Fixture() {
	const favorites = useFavorites()!
	return <><output>{favorites.catalog.sources[0]?.items[0]?.state ?? 'empty'}</output><span>{String(favorites.isActive({ sourceId: 'source', itemId: 'video' }))}</span></>
}

beforeEach(() => { vi.clearAllMocks(); mocks.session = { composer: { items: [] }, queue: { jobs: [] } } })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('favorites snapshot state', () => {
	it('publishes local cache immediately, and a failed background sync retains it', async () => {
		const pending = deferred<FavoritesCatalog>()
		const api = { catalog: vi.fn().mockResolvedValue(catalog()), sync: vi.fn().mockReturnValue(pending.promise), setState: vi.fn() }
		const store = new FavoritesStore(api)
		store.start(); store.start()
		await waitFor(() => expect(api.sync).toHaveBeenCalledTimes(1))
		expect(store.snapshot().catalog.sources[0].items[0].state).toBe('pending')
		expect(store.snapshot().syncing).toBe(true)
		pending.reject(new Error('network unavailable'))
		await waitFor(() => expect(store.snapshot().error).toBe('network unavailable'))
		expect(store.snapshot().catalog.sources[0].items).toHaveLength(1)
		expect(store.snapshot().syncing).toBe(false)
		expect(api.catalog).toHaveBeenCalledTimes(1)
	})
	it('serializes sync, item writes and refresh instead of applying stale snapshots out of order', async () => {
		const pending = deferred<FavoritesCatalog>()
		const api = { catalog: vi.fn().mockResolvedValue(catalog('done')), sync: vi.fn().mockReturnValue(pending.promise), setState: vi.fn().mockResolvedValue(catalog('done')) }
		const store = new FavoritesStore(api)
		const syncing = store.sync()
		const state = store.setStates('source', ['video'], 'done')
		const refresh = store.refresh()
		await Promise.resolve()
		expect(api.setState).not.toHaveBeenCalled()
		expect(api.catalog).not.toHaveBeenCalled()
		pending.resolve(catalog())
		await Promise.all([syncing, state, refresh])
		expect(api.setState).toHaveBeenCalledExactlyOnceWith('source', ['video'], 'done')
		expect(store.snapshot().catalog.sources[0].items[0].state).toBe('done')
	})
	it('a rejected state write leaves the queue usable for manual retry', async () => {
		const api = { catalog: vi.fn().mockResolvedValue(catalog()), sync: vi.fn(), setState: vi.fn().mockRejectedValueOnce(new Error('disk unavailable')).mockResolvedValue(catalog('submitted')) }
		const store = new FavoritesStore(api)
		await store.refresh()
		await expect(store.setStates('source', ['video'], 'submitted')).rejects.toThrow('disk unavailable')
		expect(store.snapshot().catalog.sources[0].items[0].state).toBe('pending')
		await store.setStates('source', ['video'], 'submitted')
		expect(store.snapshot().error).toBe('')
		expect(store.snapshot().catalog.sources[0].items[0].state).toBe('submitted')
	})
	it('tracks cleared composer inputs until their queue job finishes and retries a failed completion write', async () => {
		mocks.catalog.mockResolvedValue(catalog('submitted'))
		mocks.sync.mockResolvedValue(catalog('submitted'))
		mocks.setState.mockRejectedValueOnce(new Error('temporary disk error')).mockResolvedValue(catalog('done'))
		mocks.session = { composer: { items: [{ id: 'input', favorite: { sourceId: 'source', itemId: 'video' }, stage: 'ready' }] }, queue: { jobs: [{ inputId: 'input', status: 'running', segments: [] }] } }
		const view = render(<FavoritesProvider><Fixture /></FavoritesProvider>)
		await waitFor(() => expect(screen.getByText('submitted')).toBeTruthy())
		expect(screen.getByText('true')).toBeTruthy()
		mocks.session = { composer: { items: [] }, queue: { jobs: [{ inputId: 'input', status: 'running', segments: [] }] } }
		view.rerender(<FavoritesProvider><Fixture /></FavoritesProvider>)
		expect(screen.getByText('true')).toBeTruthy()
		vi.useFakeTimers()
		mocks.session = { composer: { items: [] }, queue: { jobs: [{ inputId: 'input', status: 'done', segments: [{ text: 'recognized' }] }] } }
		await act(async () => { view.rerender(<FavoritesProvider><Fixture /></FavoritesProvider>); await Promise.resolve() })
		expect(mocks.setState).toHaveBeenCalledTimes(1)
		await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
		expect(mocks.setState).toHaveBeenCalledTimes(2)
		expect(mocks.setState).toHaveBeenLastCalledWith('source', ['video'], 'done')
		expect(screen.getByText('done')).toBeTruthy()
		expect(screen.getByText('false')).toBeTruthy()
		// A newer retry supersedes its older failed input; an old pending write cannot undo done.
		mocks.session = { composer: { items: [{ id: 'retry', favorite: { sourceId: 'source', itemId: 'video' }, stage: 'ready' }] }, queue: { jobs: [{ inputId: 'input', status: 'error', segments: [] }, { inputId: 'retry', status: 'done', segments: [{ text: 'retry result' }] }] } }
		await act(async () => { view.rerender(<FavoritesProvider><Fixture /></FavoritesProvider>); await Promise.resolve() })
		expect(mocks.setState).toHaveBeenCalledTimes(3)
		expect(mocks.setState.mock.calls.every((call) => call[2] === 'done')).toBe(true)
	})
})
