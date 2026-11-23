import { invoke } from '@tauri-apps/api/core'

export interface CollectionMembership {
	platform: 'bilibili' | 'youtube' | 'douyin'
	id: string
	title: string
	url: string
	/** One-based position in the original collection. */
	index: number
}

export interface MediaCollectionEntry {
	url: string
	title: string
	index: number
	duration?: number
}

export interface MediaCollectionPage extends Omit<CollectionMembership, 'index'> {
	entries: MediaCollectionEntry[]
	hasMore: boolean
}

export const COLLECTION_SELECTION_LIMIT = 20
export const COLLECTION_PREVIEW_LIMIT = 200

/** Bare videos do not implicitly expand; only explicit list URLs open the existing picker. */
export function isMediaCollectionUrl(value: string): boolean {
	const identity = collectionIdentity(value)
	return identity !== undefined && !identity.id.startsWith('parts:')
}

/** A semantic task can explicitly request all parts of a video, as well as an UP list. */
export function isExpandableMediaUrl(value: string): boolean {
	return collectionIdentity(value) !== undefined
}

function collectionIdentity(value: string): { id: string; url: string } | undefined {
	try {
		const url = new URL(value)
		if (url.protocol !== 'https:' || url.username || url.password || url.port || value.length > 4096
			|| url.hash || [...url.searchParams.keys()].some((key) => /token|sign|auth|secret|cookie|credential/i.test(key))) return undefined
		if (['www.bilibili.com', 'bilibili.com'].includes(url.hostname)) {
			const video = url.pathname.match(/^\/video\/(BV[A-Za-z0-9]{10})\/?$/)
			const pages = url.searchParams.getAll('p')
			if (!video || pages.length > 1 || pages.length === 1 && (!/^\d{1,10}$/.test(pages[0]) || Number(pages[0]) < 1 || Number(pages[0]) > 0xffffffff)) return undefined
			return { id: `parts:${video[1]}`, url: `https://www.bilibili.com/video/${video[1]}/` }
		}
		if (url.hostname !== 'space.bilibili.com') return undefined
		const match = url.pathname.match(/^\/(\d{1,20})\/(?:lists\/(\d{1,20})|channel\/(collectiondetail|seriesdetail))\/?$/)
		if (!match) return undefined
		let type = match[3] === 'seriesdetail' ? 'series' : 'season'
		let sid = match[2]
		if (sid) {
			const types = url.searchParams.getAll('type')
			if (types.length > 1 || types.length === 1 && !['season', 'series'].includes(types[0])) return undefined
			type = types[0] ?? type
		} else {
			const ids = url.searchParams.getAll('sid')
			if (ids.length !== 1 || !/^\d{1,20}$/.test(ids[0])) return undefined
			sid = ids[0]
		}
		return { id: `${type}:${match[1]}:${sid}`, url: `https://space.bilibili.com/${match[1]}/lists/${sid}?type=${type}` }
	} catch { return undefined }
}

export function parseCollectionMembership(value: unknown): CollectionMembership | undefined {
	if (!value || typeof value !== 'object') return undefined
	const item = value as Partial<CollectionMembership>
	if (!['bilibili', 'youtube', 'douyin'].includes(item.platform ?? '') || typeof item.id !== 'string'
		|| typeof item.title !== 'string' || !item.title.trim() || item.title.length > 500
		|| typeof item.url !== 'string' || item.url.length > 4096
		|| !Number.isSafeInteger(item.index) || item.index! < 1) return undefined
	if (item.id.startsWith('favorites:')) {
		if (!/^favorites:[a-f0-9]{24}:[A-Za-z0-9_-]{1,100}$/.test(item.id)) return undefined
		const folderId = item.id.split(':')[2]
		try {
			const url = new URL(item.url)
			if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return undefined
			const valid = item.platform === 'bilibili' ? url.hostname === 'space.bilibili.com' && /^\/\d{1,20}\/favlist$/.test(url.pathname) && url.search === `?fid=${folderId}` && /^\d{1,20}$/.test(folderId)
				: item.platform === 'youtube' ? url.hostname === 'www.youtube.com' && url.pathname === '/playlist' && url.search === `?list=${folderId}`
					: item.platform === 'douyin' && folderId === 'collection' && item.url === 'https://www.douyin.com/user/self?showTab=collection'
			if (!valid) return undefined
			const title = [...item.title].filter((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127).join('').trim()
			return title ? { platform: item.platform!, id: item.id, title, url: url.href, index: item.index! } : undefined
		} catch { return undefined }
	}
	if (item.platform !== 'bilibili') return undefined
	const identity = collectionIdentity(item.url)
	if (!identity || identity.id !== item.id) return undefined
	const title = [...item.title].filter((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127).join('').trim()
	if (!title) return undefined
	return { platform: item.platform, id: item.id, title, url: identity.url, index: item.index! }
}

export function collectionKey(collection: Pick<CollectionMembership, 'platform' | 'id'>): string {
	return `${collection.platform}:${collection.id}`
}

export function resolveMediaCollection(url: string, requestId: string, offset = 0): Promise<MediaCollectionPage> {
	return invoke('resolve_media_collection', { url, requestId, offset })
}
