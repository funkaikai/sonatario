import { audioExtensions, videoExtensions } from './config'
import type { ProjectSource } from './types'

export interface MediaOriginInput {
	name: string
	source?: ProjectSource
	sourceUrl?: string
	sourcePath?: string
}

const websites = {
	bilibili: ['bilibili.com', 'b23.tv'],
	youtube: ['youtube.com', 'youtu.be'],
	douyin: ['douyin.com', 'iesdouyin.com'],
	xiaohongshu: ['xiaohongshu.com', 'xhslink.com'],
	weibo: ['weibo.com', 'weibo.cn'],
} as const

export type MediaOrigin = keyof typeof websites | 'link' | 'record' | 'audio' | 'video' | 'file'

/** Prefer the saved share URL; downloaded media paths cannot identify the original website. */
export function mediaOrigin({ name, source, sourceUrl, sourcePath }: MediaOriginInput): MediaOrigin {
	if (sourceUrl) {
		try {
			const url = new URL(sourceUrl)
			if (url.protocol === 'https:' || url.protocol === 'http:') {
				for (const [site, domains] of Object.entries(websites)) {
					if (domains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) return site as MediaOrigin
				}
				return 'link'
			}
		} catch {
			// Older records can lack a usable URL; their automatic prefix still identifies a link.
		}
	}
	if (source === 'url' || name.startsWith('Url-')) return 'link'
	if (source === 'record' || name.startsWith('Record-')) return 'record'
	const extension = (sourcePath || name).split(/[\\/]/).pop()?.split('.').pop()?.toLowerCase() ?? ''
	if (videoExtensions.includes(extension)) return 'video'
	if (audioExtensions.includes(extension)) return 'audio'
	return 'file'
}
