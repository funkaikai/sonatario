import { File, FileAudio, FileVideo, Link2, Mic } from 'lucide-react'
import { useEffect, useState } from 'react'
import { siBilibili, siSinaweibo, siTiktok, siXiaohongshu, siYoutube } from 'simple-icons'
import { BrandGlyph } from '~/components/brand-glyph'
import { mediaOrigin, type MediaOriginInput } from '~/lib/media-origin'
import { readTranscript } from '~/lib/transcripts-store'

const websites = {
	bilibili: { path: siBilibili.path, label: 'B 站', color: 'text-[#FB7299]' },
	youtube: { path: siYoutube.path, label: 'YouTube', color: 'text-[#FF0033]' },
	douyin: { path: siTiktok.path, label: '抖音', color: 'text-foreground' },
	xiaohongshu: { path: siXiaohongshu.path, label: '小红书', color: 'text-[#FF2442]' },
	weibo: { path: siSinaweibo.path, label: '微博', color: 'text-[#E6162D]' },
}
const local = {
	link: { icon: Link2, label: '网络链接' },
	record: { icon: Mic, label: '本机录音' },
	audio: { icon: FileAudio, label: '本地音频' },
	video: { icon: FileVideo, label: '本地视频' },
	file: { icon: File, label: '本地文件' },
}

/** Only mounted (visible or overscanned) recent rows load their saved origin; no remote favicons. */
export default function MediaSourceMark({ savedPath, ...input }: MediaOriginInput & { savedPath?: string }) {
	const [saved, setSaved] = useState<{ path: string; sourceUrl?: string; sourcePath?: string }>()
	useEffect(() => {
		if (!savedPath) return
		let cancelled = false
		void readTranscript(savedPath).then((record) => {
			if (!cancelled && record) setSaved({ path: savedPath, sourceUrl: record.sourceUrl, sourcePath: record.sourcePath || record.audioFile })
		})
		return () => {
			cancelled = true
		}
	}, [savedPath])
	const metadata = saved?.path === savedPath ? saved : undefined
	const origin = mediaOrigin({ ...input, sourceUrl: input.sourceUrl || metadata?.sourceUrl, sourcePath: input.sourcePath || metadata?.sourcePath })
	if (origin in websites) {
		const website = websites[origin as keyof typeof websites]
		return (
			<span title={website.label} className="mt-0.5 shrink-0">
				<BrandGlyph path={website.path} title={website.label} className={`h-4 w-4 ${website.color}`} />
			</span>
		)
	}
	const { icon: Icon, label } = local[origin as keyof typeof local]
	return (
		<span title={label} className="mt-0.5 shrink-0">
			<Icon role="img" aria-label={label} className="h-4 w-4 text-muted-foreground" strokeWidth={1.6} />
		</span>
	)
}
