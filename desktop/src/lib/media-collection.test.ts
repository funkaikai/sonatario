import { describe, expect, it } from 'vitest'
import { isExpandableMediaUrl, isMediaCollectionUrl, parseCollectionMembership } from './media-collection'

const membership = { platform: 'bilibili', id: 'season:123:456', title: '课程合集', url: 'https://space.bilibili.com/123/lists/456?type=season', index: 1 }
describe('collection identity validation', () => {
	it('normalizes legacy collection links and drops tracking parameters', () => {
		expect(parseCollectionMembership({ ...membership, url: 'https://space.bilibili.com/123/channel/collectiondetail?sid=456&spm_id_from=abc' }))
			.toEqual(membership)
	})
	it.each([
		'https://www.bilibili.com/video/BV1bRnb6DEfQ/',
		'https://space.bilibili.com/123/lists/456?type=series&type=season',
		'https://user:password@space.bilibili.com/123/lists/456',
		'https://space.bilibili.com:1234/123/lists/456',
		'https://space.bilibili.com/123/lists/456?token=secret',
		'https://space.bilibili.com/123/lists/456?type=unknown',
	])('rejects non-collection or credential-bearing URL %s', (url) => { expect(isMediaCollectionUrl(url)).toBe(false) })
	it('rejects an identity that differs from the source URL', () => {
		expect(parseCollectionMembership({ ...membership, id: 'season:123:999' })).toBeUndefined()
	})
	it('rejects titles that contain only control characters', () => {
		expect(parseCollectionMembership({ ...membership, title: '\u0000' })).toBeUndefined()
	})
	it('allows explicit multipart expansion without changing the behavior of a pasted video', () => {
		const video = 'https://bilibili.com/video/BV1Apsg6vEhi/?p=2&spm_id_from=share'
		expect(isMediaCollectionUrl(video)).toBe(false)
		expect(isExpandableMediaUrl(video)).toBe(true)
		expect(parseCollectionMembership({ ...membership, id: 'parts:BV1Apsg6vEhi', url: video, index: 8 }))
			.toEqual({ ...membership, id: 'parts:BV1Apsg6vEhi', url: 'https://www.bilibili.com/video/BV1Apsg6vEhi/', index: 8 })
	})
	it.each([
		'https://www.bilibili.com/video/BV1Apsg6vEhi/?p=0',
		'https://www.bilibili.com/video/BV1Apsg6vEhi/?p=2&p=3',
		'https://www.bilibili.com/video/BV1Apsg6vEhi/?p=4294967296',
		'https://www.bilibili.com/video/BV1Apsg6vEhi/?p=2e1',
		'https://www.bilibili.com/video/BV1Apsg6vEhi/?token=secret',
		'https://www.bilibili.com.evil.test/video/BV1Apsg6vEhi/',
		'https://secret@www.bilibili.com/video/BV1Apsg6vEhi/',
		'http://www.bilibili.com/video/BV1Apsg6vEhi/',
		'https://www.bilibili.com/video/not-a-bvid/',
	])('does not offer unsafe or malformed multipart expansion: %s', (url) => {
		expect(isExpandableMediaUrl(url)).toBe(false)
	})
	it('keeps different videos and collections in different persisted groups', () => {
		expect(parseCollectionMembership({ ...membership, id: 'parts:BV1Apsg6vEhi' })).toBeUndefined()
		expect(parseCollectionMembership({ ...membership, id: 'parts:BV1Apsg6vEhi', url: 'https://www.bilibili.com/video/BV16Mtt6UE1K/' })).toBeUndefined()
	})
})
