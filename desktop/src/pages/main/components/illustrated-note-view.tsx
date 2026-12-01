import { Download, Images, Minus, Plus, RefreshCw, X, ZoomIn } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Spinner } from '~/components/ui/spinner'
import { videoExtensions } from '~/lib/config'
import { exportIllustratedNote } from '~/lib/illustrated-export'
import { buildIllustratedSections, readIllustratedImage } from '~/lib/illustrated-notes'
import { cn } from '~/lib/style'
import { formatTimestamp, speakerName } from '~/lib/transcript'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job } from '../hooks/transcribe-queue-types'
import { textSizeClass, type TranscriptViewOptions } from '../hooks/use-transcript-view'
import { useSession } from '../session'

const stages = { downloading: '正在读取视频', scanning: '正在分析画面', extracting: '正在提取截图', saving: '正在保存图文笔记' }
const time = (value: number) => formatTimestamp(value, false, '.', false)

function Highlight({ text, query }: { text: string; query: string }) {
	const needle = query.trim()
	if (!needle) return <>{text}</>
	const expression = new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig')
	return <>{text.split(expression).map((part, index) => part.toLowerCase() === needle.toLowerCase()
		? <mark key={index} className="rounded bg-primary/20 text-foreground">{part}</mark> : part)}</>
}

/** Read only frames near the viewport; do not eagerly retain the entire video as data URLs. */
function Screenshot({ directory, image, label, onOpen }: { directory: string; image: string; label: string; onOpen: (src: string, label: string) => void }) {
	const root = useRef<HTMLDivElement>(null)
	const [visible, setVisible] = useState(false)
	const [src, setSrc] = useState<string | null>(null)
	const [error, setError] = useState(false)
	const [attempt, setAttempt] = useState(0)
	useEffect(() => {
		if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
		const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '600px' })
		observer.observe(root.current!)
		return () => observer.disconnect()
	}, [])
	useEffect(() => {
		let current = true
		setSrc(null)
		setError(false)
		if (visible) void readIllustratedImage(directory, image).then((value) => { if (current) setSrc(value) })
			.catch(() => { if (current) setError(true) })
		return () => { current = false }
	}, [directory, image, visible, attempt])
	return <div ref={root} className="flex aspect-video min-h-40 items-center justify-center rounded-xl border border-border/60 bg-muted/25">
		{error ? <div className="space-y-2 p-6 text-center text-xs text-muted-foreground">
			<p role="status">截图暂时无法读取，讲解文字仍可阅读。</p>
			<Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>重新读取截图</Button>
		</div> : src ? <button type="button" aria-label={`放大截图 ${label}`} onClick={() => onOpen(src, label)} className="group relative block h-full w-full cursor-zoom-in overflow-hidden rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
			<img src={src} alt={`视频截图 ${label}`} loading="lazy" onError={() => setError(true)} className="mx-auto h-full w-full object-contain" />
			<span aria-hidden className="absolute bottom-3 end-3 rounded-full bg-background/90 p-2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"><ZoomIn className="h-4 w-4" /></span>
		</button> : <span className="flex items-center gap-2 p-8 text-xs text-muted-foreground"><Images className="h-4 w-4" />{visible ? '正在读取截图…' : label}</span>}
	</div>
}

export default function IllustratedNoteView({ job, query, options }: { job: Job; query: string; options: TranscriptViewOptions }) {
	const { illustrations } = useSession()
	const preference = usePreferenceProvider()
	const note = illustrations.notes[job.id]
	const pending = Boolean(illustrations.pending[job.id])
	const progress = illustrations.progress[job.id]
	const error = illustrations.errors[job.id]
	const [expanded, setExpanded] = useState<{ src: string; label: string } | null>(null)
	const [zoom, setZoom] = useState(1)
	const [exporting, setExporting] = useState(false)
	const [exportError, setExportError] = useState<string | null>(null)
	const sections = useMemo(() => note ? buildIllustratedSections(note, job.segments) : [], [note, job.segments])
	const needle = query.trim().toLowerCase()
	const visible = needle ? sections.filter((section) => section.segments.some((segment) => segment.text.toLowerCase().includes(needle))) : sections
	const extension = job.path.split('.').pop()?.toLowerCase()
	const hasVideo = Boolean(note || job.sourceUrl || videoExtensions.includes(extension ?? ''))
	const canGenerate = job.status === 'done' && !job.savingMedia && job.segments.length > 0 && hasVideo
	const percent = progress?.progress != null && Number.isFinite(progress.progress) ? Math.max(0, Math.min(100, progress.progress)) : null

	async function save(format: 'html' | 'md') {
		if (!note || exporting) return
		setExporting(true)
		setExportError(null)
		try { await exportIllustratedNote(note, job.segments, job.name, format) }
		catch { setExportError('图文导出失败，请检查截图是否可读及保存目录后重试。') }
		finally { setExporting(false) }
	}

	return <div className="h-full overflow-y-auto" dir={preference.textAreaDirection}>
		<article aria-label="图文笔记" aria-busy={pending} className="mx-auto w-full max-w-[90ch] px-6 py-8 xl:px-8">
			<header className="mb-6 space-y-4">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div><h2 className="text-base font-semibold">图文笔记</h2><p className="mt-1 text-xs leading-relaxed text-muted-foreground">视频画面与原始讲解按时间对应，图片保存在本机。</p></div>
					<div className="flex flex-wrap items-center gap-1.5">
						{pending ? <Button variant="outline" size="sm" onClick={() => illustrations.cancel(job.id)}><X className="h-3.5 w-3.5" />取消生成</Button>
							: <Button variant={note ? 'ghost' : 'default'} size="sm" disabled={!canGenerate} onClick={() => void illustrations.generate(job)}>
								{note ? <RefreshCw className="h-3.5 w-3.5" /> : <Images className="h-3.5 w-3.5" />}{note ? '重新生成截图' : error ? '重试生成图文笔记' : '生成图文笔记'}
							</Button>}
						{note && <>
							<Button variant="outline" size="sm" disabled={exporting || pending} onClick={() => void save('html')}><Download className="h-3.5 w-3.5" />{exporting ? '正在导出…' : '导出图文 HTML'}</Button>
							<Button variant="ghost" size="sm" disabled={exporting || pending} onClick={() => void save('md')}>Markdown + 图片</Button>
						</>}
					</div>
				</div>
				{pending && <div className="space-y-2" role="status">
					<p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner className="h-3.5 w-3.5" />{progress ? stages[progress.stage] : '正在准备图文笔记'}{percent !== null ? ` · ${Math.round(percent)}%` : '…'}{progress && progress.frames > 0 ? ` · ${progress.frames} 张截图` : ''}</p>
					{percent !== null && <progress aria-label="图文笔记生成进度" value={percent} max={100} className="h-1 w-full accent-primary" />}
					{note && <p className="text-xs text-muted-foreground">正在重新生成，下方仍可阅读已保存的图文笔记。</p>}
				</div>}
				{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
				{exportError && <p role="alert" className="text-sm text-destructive">{exportError}</p>}
				{note && <p className="text-xs leading-relaxed text-muted-foreground">{note.frames.length} 张截图 · {time(note.duration)}{note.limited ? ' · 已达到截图数量上限，部分画面未收录' : ''}。图文对应基于时间范围，尚未核对画面与讲解内容。</p>}
			</header>
			{note ? <div className="space-y-10">
				{needle && <p role="status" className="text-xs text-muted-foreground">{visible.length ? `找到 ${visible.length} 个包含匹配讲解的画面` : '没有找到匹配的讲解文字。'}</p>}
				{visible.map((section) => <section key={`${note.directory}:${section.frame.image}`} aria-label={`画面 ${time(section.frame.time)}`} className="space-y-4">
					<Screenshot directory={note.directory} image={section.frame.image} label={time(section.frame.time)} onOpen={(src, label) => { setZoom(1); setExpanded({ src, label }) }} />
					<p className="font-mono text-xs text-muted-foreground" dir="ltr">{time(section.frame.time)} – {time(section.end)}</p>
					<div className={cn('select-text space-y-3 break-words', textSizeClass[options.textSize])}>
						{section.segments.length ? section.segments.map((segment, index) => <p key={index} className="whitespace-pre-wrap">
							{options.showSpeakers && segment.speaker != null && <span className="me-2 text-xs text-muted-foreground">{speakerName(segment.speaker, '发言人', job.speakerNames)}</span>}
							<Highlight text={segment.text} query={query} />
						</p>) : <p className="text-sm text-muted-foreground">这张截图没有对应的讲解文字。</p>}
					</div>
				</section>)}
			</div> : !pending && <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm leading-relaxed text-muted-foreground">
				<Images className="mx-auto mb-4 h-7 w-7" />
				<p>{hasVideo ? '从视频中提取稳定画面，将每段讲解放在对应截图下方。' : '当前记录只有音频，无法提取视频截图。请导入原视频或使用视频链接。'}</p>
				{hasVideo && <p className="mt-2 text-xs">仅提取画面，不会再次进行语音识别。网络来源会补取视频，请保留可用的登录态及网络连接。</p>}
			</div>}
		</article>
		<Dialog open={expanded !== null} onOpenChange={(open) => { if (!open) setExpanded(null) }}>
			<DialogContent className="max-w-[95vw] overflow-hidden p-5 sm:max-w-[95vw]">
				<DialogHeader><DialogTitle>视频截图 {expanded?.label}</DialogTitle><DialogDescription>可放大查看画面，使用滚动查看放大后的内容。</DialogDescription></DialogHeader>
				<div className="flex items-center gap-2"><Button variant="outline" size="iconSm" aria-label="缩小截图" disabled={zoom <= 1} onClick={() => setZoom((value) => Math.max(1, value - 0.5))}><Minus /></Button><span className="text-xs">{Math.round(zoom * 100)}%</span><Button variant="outline" size="iconSm" aria-label="放大截图细节" disabled={zoom >= 3} onClick={() => setZoom((value) => Math.min(3, value + 0.5))}><Plus /></Button></div>
				<div className="max-h-[60vh] overflow-auto rounded-lg bg-muted/30">{expanded && <img src={expanded.src} alt={`放大视频截图 ${expanded.label}`} style={{ width: `${zoom * 100}%`, maxWidth: 'none' }} />}</div>
			</DialogContent>
		</Dialog>
	</div>
}
