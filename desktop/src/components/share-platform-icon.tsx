import { siCsdn, siJuejin, siZhihu } from 'simple-icons'
import type { SharePlatform } from '~/lib/share-platforms'

const icons = { csdn: siCsdn, zhihu: siZhihu, juejin: siJuejin }
export function SharePlatformIcon({ platform, className = 'h-4 w-4' }: { platform: SharePlatform; className?: string }) {
	const icon = icons[platform]
	return <svg viewBox="0 0 24 24" role="img" aria-label={icon.title} className={`shrink-0 ${className}`} style={{ color: `#${icon.hex}` }}><path d={icon.path} fill="currentColor" /></svg>
}
