import { invoke } from '@tauri-apps/api/core'
import type { CollectionMembership } from './media-collection'

export type FavoritesPlatform = 'bilibili' | 'youtube' | 'douyin'
export type FavoriteState = 'pending' | 'submitted' | 'done' | 'ignored'
export interface FavoritesAuth { platform: FavoritesPlatform; connected: boolean; accountKey?: string | null }
export interface FavoritesLoginChallenge { connected: boolean; qrImageDataUrl?: string | null }
export interface FavoriteFolder { id: string; title: string; url: string; count?: number | null }
export interface FavoriteItem {
	id: string; title: string; url: string; author?: string | null; duration?: number | null
	available: boolean; isNew: boolean; state: FavoriteState
}
export interface FavoriteSource {
	id: string; platform: FavoritesPlatform; accountKey: string; folder: FavoriteFolder
	enabled: boolean; syncedAt?: string | null; error?: string | null; items: FavoriteItem[]
}
export interface FavoritesCatalog { sources: FavoriteSource[] }
export interface FavoriteSelection { source: FavoriteSource; item: FavoriteItem }
export interface FavoriteReference { sourceId: string; itemId: string }
export const FAVORITES_PLATFORMS: FavoritesPlatform[] = ['bilibili', 'youtube', 'douyin']
export const FAVORITES_LABELS: Record<FavoritesPlatform, string> = { bilibili: 'B 站', youtube: 'YouTube', douyin: '抖音' }
export const FAVORITES_SETTINGS_LABELS: Record<FavoritesPlatform, string> = { bilibili: 'B 站收藏', youtube: 'YouTube 收藏', douyin: '抖音收藏' }
export const FAVORITES_CHANGED = 'sonatario:favorites-changed'
export const FAVORITES_LIMIT = 20
export const favoritesApi = {
	status: () => invoke<FavoritesAuth[]>('favorites_status'),
	startLogin: (platform: FavoritesPlatform) => invoke<FavoritesLoginChallenge | null>('favorites_start_login', { platform }),
	finishLogin: (platform: FavoritesPlatform) => invoke<FavoritesAuth>('favorites_finish_login', { platform }),
	importCookies: (platform: FavoritesPlatform) => invoke<FavoritesAuth | null>('favorites_import_cookies', { platform }),
	disconnect: (platform: FavoritesPlatform) => invoke<void>('favorites_disconnect', { platform }),
	folders: (platform: FavoritesPlatform) => invoke<FavoriteFolder[]>('favorites_folders', { platform }),
	catalog: () => invoke<FavoritesCatalog>('favorites_catalog'),
	selectSources: (platform: FavoritesPlatform, folderIds: string[], expectedAccountKey?: string) =>
		invoke<FavoritesCatalog>('favorites_select_sources', { platform, folderIds, expectedAccountKey }),
	sync: (sourceId?: string) => invoke<FavoritesCatalog>('favorites_sync', { sourceId: sourceId ?? null }),
	setState: (sourceId: string, itemIds: string[], state: FavoriteState) => invoke<FavoritesCatalog>('favorites_set_item_state', { sourceId, itemIds, state }),
}
export function notifyFavoritesChanged() { window.dispatchEvent(new Event(FAVORITES_CHANGED)) }
export function favoritesError(cause: unknown): string {
	if (typeof cause === 'object' && cause && 'message' in cause) return String(cause.message).split('\nLocation:')[0]
	return '收藏操作未完成，请重新连接账号或稍后重试。'
}
export function favoriteMembership(source: FavoriteSource, item: FavoriteItem): CollectionMembership {
	return { platform: source.platform, id: `favorites:${source.accountKey.slice(0, 24)}:${source.folder.id}`,
		title: source.folder.title, url: source.folder.url, index: Math.max(1, source.items.findIndex((entry) => entry.id === item.id) + 1) }
}
/** One video selected in overlapping folders only creates one paid transcription. */
export function uniqueFavorites(entries: FavoriteSelection[]): FavoriteSelection[] {
	const seen = new Set<string>()
	return entries.filter(({ source, item }) => {
		const key = `${source.platform}:${item.id}`
		if (!item.available || item.state === 'done' || seen.has(key)) return false
		seen.add(key)
		return true
	})
}
