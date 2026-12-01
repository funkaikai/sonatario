export const SHARE_PLATFORMS = [
	{ id: 'csdn', name: 'CSDN', homepage: 'https://www.csdn.net/', draftsUrl: 'https://mp.csdn.net/mp_blog/manage/article?status=draft' },
	{ id: 'zhihu', name: '知乎', homepage: 'https://www.zhihu.com/', draftsUrl: 'https://zhuanlan.zhihu.com/drafts' },
	{ id: 'juejin', name: '掘金', homepage: 'https://juejin.cn/', draftsUrl: 'https://juejin.cn/creator/drafts' },
] as const

export type SharePlatform = typeof SHARE_PLATFORMS[number]['id']
export function isSharePlatform(value: unknown): value is SharePlatform { return SHARE_PLATFORMS.some((platform) => platform.id === value) }
export function sharePlatform(platform: SharePlatform) { return SHARE_PLATFORMS.find((item) => item.id === platform)! }

/** Open only the selected platform's confirmed draft editor, never arbitrary extension URLs. */
export function safeDraftUrl(platform: SharePlatform, value: string): boolean {
	const patterns: Record<SharePlatform, RegExp> = {
		csdn: /^https:\/\/editor\.csdn\.net\/md\?articleId=\d{1,30}$/,
		zhihu: /^https:\/\/zhuanlan\.zhihu\.com\/p\/\d{1,30}\/edit$/,
		juejin: /^https:\/\/juejin\.cn\/editor\/drafts\/\d{1,30}$/,
	}
	return patterns[platform].test(value)
}
