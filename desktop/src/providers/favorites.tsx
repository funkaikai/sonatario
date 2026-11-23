import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Bookmark } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { FAVORITES_CHANGED, favoritesApi, favoritesError, type FavoritesCatalog, type FavoriteReference, type FavoriteState } from '~/lib/favorites'
import { useSession } from '~/pages/main/session'

const empty: FavoritesCatalog = { sources: [] }
type CatalogApi = Pick<typeof favoritesApi, 'catalog' | 'sync' | 'setState'>

/** Serialize complete native snapshots so an older response cannot erase newer state. */
export class FavoritesStore {
	private value = { catalog: empty, syncing: false, error: '' }
	private listeners = new Set<() => void>()
	private operations: Promise<unknown> = Promise.resolve()
	private started = false
	private syncCount = 0
	constructor(private api: CatalogApi) {}
	snapshot = () => this.value
	subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
	private publish(change: Partial<typeof this.value>) {
		this.value = { ...this.value, ...change }
		for (const listener of this.listeners) listener()
	}
	setError = (error: string) => this.publish({ error })
	private enqueue<T,>(operation: () => Promise<T>): Promise<T> {
		const pending = this.operations.then(operation, operation)
		this.operations = pending.catch(() => undefined)
		return pending
	}
	refresh = () => this.enqueue(async () => {
		try { const catalog = await this.api.catalog(); this.publish({ catalog, error: '' }); return catalog }
		catch (cause) { this.setError(favoritesError(cause)); throw cause }
	})
	sync = (sourceId?: string) => {
		this.syncCount += 1
		this.publish({ syncing: true, error: '' })
		return this.enqueue(async () => {
			try { const catalog = await this.api.sync(sourceId); this.publish({ catalog, error: '' }); return catalog }
			catch (cause) { this.setError(favoritesError(cause)); throw cause }
			finally { this.syncCount -= 1; this.publish({ syncing: this.syncCount > 0 }) }
		})
	}
	setStates = (sourceId: string, itemIds: string[], state: FavoriteState) => this.enqueue(async () => {
		try { const catalog = await this.api.setState(sourceId, itemIds, state); this.publish({ catalog, error: '' }) }
		catch (cause) { this.setError(favoritesError(cause)); throw cause }
	})
	start = () => {
		if (this.started) return
		this.started = true
		// Publish the local cache first. A failed background check must leave it visible.
		void this.refresh().then((catalog) => catalog.sources.some((source) => source.enabled) && this.syncCount === 0 ? this.sync() : undefined).catch(() => undefined)
	}
}

// Keep startup and writes shared across StrictMode's effect remounts.
const store = new FavoritesStore(favoritesApi)
function useFavoritesState() {
	const { catalog, syncing, error } = useSyncExternalStore(store.subscribe, store.snapshot)
	const [open, setOpen] = useState(false)
	const [retry, setRetry] = useState(0)
	const session = useSession()
	const sessionRef = useRef(session)
	const tracked = useRef(new Map<string, FavoriteReference>())
	const completed = useRef(new Map<string, FavoriteState>())
	const writing = useRef(new Map<string, FavoriteState>())
	const attempts = useRef(new Map<string, number>())
	const retryAfter = useRef(new Map<string, number>())
	const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
	const live = useRef(true)
	sessionRef.current = session
	for (const input of session.composer.items) {
		if (input.favorite) tracked.current.set(input.id, input.favorite)
	}
	function retryFailed() { attempts.current.clear(); retryAfter.current.clear(); setRetry((value) => value + 1) }
	async function refresh() { retryFailed(); await store.refresh() }
	async function sync(sourceId?: string) { retryFailed(); try { await store.sync(sourceId) } catch { /* Error is retained in the store. */ } }
	async function setState(reference: FavoriteReference, state: FavoriteState) { await store.setStates(reference.sourceId, [reference.itemId], state) }
	useEffect(() => {
		live.current = true
		store.start()
		const changed = () => { void refresh().catch(() => undefined) }
		window.addEventListener(FAVORITES_CHANGED, changed)
		return () => {
			live.current = false
			for (const timer of timers.current) clearTimeout(timer)
			timers.current.clear()
			window.removeEventListener(FAVORITES_CHANGED, changed)
		}
	}, [])
	const newCount = catalog.sources.filter((source) => source.enabled).reduce((count, source) => count + source.items.filter((item) => item.isNew && item.state === 'pending').length, 0)
	const reminded = useRef(false)
	useEffect(() => {
		if (!newCount || reminded.current) return
		reminded.current = true
		toast('收藏夹有新增视频', { description: `${newCount} 条待查看，选择后可转录。`, action: { label: '查看收藏', onClick: () => setOpen(true) }, duration: 8000 })
	}, [newCount])
	// Remember accepted input IDs even when a new composer replaces its visible input list.
	useEffect(() => {
		const latest = new Map<string, string>()
		for (const [inputId, reference] of tracked.current) latest.set(`${reference.sourceId}:${reference.itemId}`, inputId)
		for (const [inputId, reference] of tracked.current) {
			if (latest.get(`${reference.sourceId}:${reference.itemId}`) !== inputId) continue
			const input = session.composer.items.find((entry) => entry.id === inputId)
			const job = session.queue.jobs.find((entry) => entry.inputId === inputId)
			const state = job?.status === 'done' && job.segments.length > 0 ? 'done'
				: input?.stage === 'error' || input?.stage === 'cancelled' || job?.status === 'error' || job?.status === 'cancelled' ? 'pending' : undefined
			const key = `${inputId}:${state}`
			if (!state || completed.current.get(inputId) === state || writing.current.has(inputId) || (attempts.current.get(key) ?? 0) >= 3 || Date.now() < (retryAfter.current.get(key) ?? 0)) continue
			writing.current.set(inputId, state)
			void setState(reference, state).then(() => {
				completed.current.set(inputId, state)
				attempts.current.delete(key)
				retryAfter.current.delete(key)
			}).catch(() => {
				const attempt = (attempts.current.get(key) ?? 0) + 1
				attempts.current.set(key, attempt)
				if (live.current && attempt < 3) {
					retryAfter.current.set(key, Date.now() + 1000 * 2 ** (attempt - 1))
					const timer = setTimeout(() => { timers.current.delete(timer); if (live.current) setRetry((value) => value + 1) }, 1000 * 2 ** (attempt - 1))
					timers.current.add(timer)
				}
			}).finally(() => { writing.current.delete(inputId); if (live.current) setRetry((value) => value + 1) })
		}
	}, [session.composer.items, session.queue.jobs, retry])
	function isActive(reference: FavoriteReference) {
		const current = sessionRef.current
		for (const [inputId, favorite] of tracked.current) {
			if (favorite.sourceId !== reference.sourceId || favorite.itemId !== reference.itemId) continue
			const job = current.queue.jobs.find((entry) => entry.inputId === inputId)
			if (job && (job.status === 'queued' || job.status === 'running')) return true
			const input = current.composer.items.find((entry) => entry.id === inputId)
			if (!job && input && !['error', 'cancelled', 'ready'].includes(input.stage)) return true
		}
		return false
	}
	return { catalog, open, setOpen, syncing, error, setError: store.setError, refresh, sync, setState, setStates: store.setStates, isActive, newCount }
}
const FavoritesContext = createContext<ReturnType<typeof useFavoritesState> | null>(null)
export function FavoritesProvider({ children }: { children: ReactNode }) {
	return <FavoritesContext.Provider value={useFavoritesState()}>{children}</FavoritesContext.Provider>
}
export function useFavorites() { return useContext(FavoritesContext) }
export function FavoritesEntry() {
	const state = useFavorites()
	if (!state) return null
	return <Button variant="ghost" className="h-9 w-full justify-start gap-2 rounded-xl px-3 text-[13px]" onClick={() => state.setOpen(true)}>
		<Bookmark className="h-4 w-4 text-muted-foreground" />我的收藏
		{state.newCount > 0 && <span className="ms-auto rounded-full bg-primary/10 px-2 text-xs text-primary">{state.newCount > 99 ? '99+' : state.newCount}</span>}
	</Button>
}
