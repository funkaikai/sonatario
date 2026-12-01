import { describe, expect, it } from 'vitest'
import { favoriteMembership, uniqueFavorites, type FavoriteSelection } from './favorites'
import { parseCollectionMembership } from './media-collection'

const account = 'abc123def456abc123def456abc123deff'
const entry: FavoriteSelection = {
	source: { id: 'source', platform: 'bilibili', accountKey: account, enabled: true, folder: { id: '456', title: '稍后转文字', url: 'https://space.bilibili.com/123/favlist?fid=456' }, items: [] },
	item: { id: 'BV1bRnb6DEfQ', title: '视频', url: 'https://www.bilibili.com/video/BV1bRnb6DEfQ/', available: true, state: 'pending', isNew: true },
}
describe('favorites batch provenance', () => {
	it('deduplicates overlapping source videos and excludes completed/unavailable rows', () => {
		expect(uniqueFavorites([entry, { ...entry, source: { ...entry.source, id: 'another' } },
			{ ...entry, item: { ...entry.item, id: 'completed', state: 'done' } },
			{ ...entry, item: { ...entry.item, id: 'unavailable', available: false } }])).toEqual([entry])
	})
	it.each([
		['bilibili', '456', 'https://space.bilibili.com/123/favlist?fid=456'],
		['youtube', 'WL', 'https://www.youtube.com/playlist?list=WL'],
		['youtube', 'PL1234567890abcdef', 'https://www.youtube.com/playlist?list=PL1234567890abcdef'],
		['douyin', 'collection', 'https://www.douyin.com/user/self?showTab=collection'],
	] as const)('persists a valid %s favorites group through the existing metadata validator', (platform, id, url) => {
		const source = { ...entry.source, platform, folder: { ...entry.source.folder, id, url }, items: [entry.item] }
		const membership = favoriteMembership(source, entry.item)
		expect(parseCollectionMembership(membership)).toEqual(membership)
		expect(membership.id.length + `collection:${platform}:`.length).toBeLessThanOrEqual(160)
	})
	it('rejects altered folder identities and credential-bearing or foreign URLs', () => {
		const membership = favoriteMembership(entry.source, entry.item)
		for (const url of ['https://space.bilibili.com/123/favlist?fid=999', 'https://space.bilibili.com/123/favlist?fid=456&token=secret', 'https://evil.test/123/favlist?fid=456', 'http://space.bilibili.com/123/favlist?fid=456']) {
			expect(parseCollectionMembership({ ...membership, url })).toBeUndefined()
		}
		expect(parseCollectionMembership({ ...membership, platform: 'youtube' })).toBeUndefined()
	})
})
