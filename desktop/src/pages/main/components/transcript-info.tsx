import { AudioLines, Captions, Check, Copy, Cpu, ExternalLink, FileAudio, FileText, Link2, Mic } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { CloudProviderMark } from '~/components/cloud-provider-marks'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { AGENTS } from '~/lib/ai/config'
import { validReadingDraft } from '~/lib/ai/reading-draft'
import { CLOUD_PROVIDER_LABELS, isCloudProvider } from '~/lib/cloud-asr'
import { getFriendlyModelName } from '~/lib/model'
import { parseTranscriptionSource } from '~/lib/transcription-source'
import { publicSourceUrl } from '~/lib/transcripts-store'
import type { Job } from '../hooks/transcribe-queue-types'
import ArticleAgentUsage from './article-agent-usage'

function filename(path: string) {
	return path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || ''
}

function sourceLabel(url: string) {
	const host = new URL(url).hostname
	const platforms = [
		['bilibili.com', 'B 站'], ['b23.tv', 'B 站'], ['youtube.com', 'YouTube'], ['youtu.be', 'YouTube'],
		['douyin.com', '抖音'], ['iesdouyin.com', '抖音'], ['xiaohongshu.com', '小红书'], ['xhslink.com', '小红书'],
		['weibo.com', '微博'], ['weibo.cn', '微博'],
	]
	return platforms.find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1] || host
}

/** Job snapshots are the only authority; changing settings must never relabel past results. */
function modelInfo(job: Job) {
	if (job.status === 'queued' && !job.segments.length) return { label: '等待转录', detail: '任务尚未开始' }
	const source = parseTranscriptionSource(job.transcriptionSource)
	if (source?.provider === 'subtitle') return {
		label: `${source.platform === 'bilibili' ? 'B 站' : 'YouTube'} · 人工字幕`,
		detail: '平台原语言字幕 · 未调用语音识别',
	}
	if (source && isCloudProvider(source.provider)) return {
		label: `${CLOUD_PROVIDER_LABELS[source.provider]} · ${source.model}`,
		detail: '云端转录', provider: source.provider, region: source.region,
	}
	const model = source?.provider === 'local' ? source.model : job.modelPath ? filename(job.modelPath) : ''
	return model
		? { label: getFriendlyModelName(model), detail: '本地转录' }
		: { label: '模型未记录', detail: '此记录没有保存转录模型信息' }
}

function languageLabel(job: Job) {
	const source = parseTranscriptionSource(job.transcriptionSource)
	if (source?.provider === 'subtitle') {
		try {
			return `${new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(source.language) || source.language}（原语言字幕）`
		} catch { return `${source.language}（原语言字幕）` }
	}
	if (source && source.provider !== 'local') return '自动识别（云端）'
	if (!job.language) return '未记录'
	if (job.language === 'auto') return '自动识别'
	try {
		return new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(job.language) || job.language
	} catch { return job.language }
}

function createdLabel(value: string | undefined) {
	const date = value ? new Date(value) : null
	return date && Number.isFinite(date.getTime()) && date.getTime() > 0
		? new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date)
		: '未记录'
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
	return <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3 py-2 text-xs">
		<dt className="text-muted-foreground">{label}</dt>
		<dd className="min-w-0 break-words text-foreground">{children}</dd>
	</div>
}

export default function TranscriptInfo({ job }: { job: Job }) {
	const [open, setOpen] = useState(false)
	const [copiedUrl, setCopiedUrl] = useState<string | null>(null)
	const model = modelInfo(job)
	const subtitle = parseTranscriptionSource(job.transcriptionSource)?.provider === 'subtitle'
	const url = publicSourceUrl(job.sourceUrl)
	const source = url ? sourceLabel(url) : job.source === 'record' ? '本机录音' : job.source === 'url' ? '原文链接未记录' : '本地媒体'
	const characters = job.segments.reduce((count, segment) => count + [...segment.text.replace(/\s/gu, '')].length, 0)
	const speakers = new Set(job.segments.flatMap((segment) => Number.isInteger(segment.speaker) && segment.speaker! >= 0 ? [segment.speaker] : []))
	const draft = validReadingDraft(job.readingDraft, job.segments, job.speakerNames) ? job.readingDraft : undefined
	const agent = draft ? AGENTS.find((entry) => entry.id === draft.agent)?.name : undefined
	const SourceIcon = url ? Link2 : job.source === 'record' ? Mic : FileAudio

	async function openSource() {
		if (!url) return
		try { await openUrl(url) } catch { toast.error('无法打开原文链接，请复制后在浏览器打开。') }
	}
	async function copySource() {
		if (!url) return
		try { await writeText(url); setCopiedUrl(url) } catch { toast.error('复制原文链接失败，请重试。') }
	}

	return <section aria-label="转录基础信息" className="shrink-0 border-b border-border/60 bg-muted/15 px-4 py-2">
		<div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
			<div className="flex min-w-0 max-w-full items-center gap-2 sm:max-w-[55%]" title={`${model.detail} · ${model.label}`}>
				{subtitle ? <Captions aria-hidden className="h-4 w-4 shrink-0" /> : model.provider ? <CloudProviderMark provider={model.provider} className="h-4 w-4 shrink-0" /> : job.modelPath || job.transcriptionSource ? <Cpu aria-hidden className="h-3.5 w-3.5 shrink-0" /> : <AudioLines aria-hidden className="h-3.5 w-3.5 shrink-0" />}
				<span className="truncate">{model.label}</span>
			</div>
			{url ? <button type="button" onClick={() => void openSource()} aria-label={`打开原文链接（${source}）`}
				className="inline-flex shrink-0 items-center gap-1.5 rounded-md py-1 text-foreground/75 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
				<Link2 aria-hidden className="h-3.5 w-3.5" />原文 · {source}<ExternalLink aria-hidden className="h-3 w-3" />
			</button> : <span className="inline-flex items-center gap-1.5"><SourceIcon aria-hidden className="h-3.5 w-3.5" />{source}</span>}
			{job.status === 'done' && <ArticleAgentUsage articleId={job.articleId} />}
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<Button type="button" variant="ghost" size="sm" className={`${job.status === 'done' ? '' : 'ms-auto'} h-7 shrink-0 gap-1.5 rounded-full border border-border/50 bg-muted/40 px-2.5 text-xs font-normal text-foreground/75 hover:bg-muted data-[state=open]:bg-muted`}>
						<FileText aria-hidden className="h-3.5 w-3.5" />基本信息
					</Button>
				</PopoverTrigger>
				<PopoverContent align="end" aria-label="转录基本信息" className="max-h-[70dvh] w-[390px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl p-5">
					<h3 className="text-sm font-semibold">基本信息</h3>
					<p className="mt-1.5 break-words text-sm leading-relaxed">{job.name}</p>
					<dl className="mt-3 divide-y divide-border/50">
						<Detail label="创建时间">{createdLabel(job.createdAt)}</Detail>
						<Detail label={subtitle ? '文字来源' : '转录模型'}><span className="block">{model.label}</span><span className="mt-1 block text-muted-foreground">{model.detail}{model.region ? ` · ${model.region}` : ''}</span></Detail>
						<Detail label="语言设置">{languageLabel(job)}</Detail>
						<Detail label="原始转录">{characters.toLocaleString('zh-CN')} 字符<span className="text-muted-foreground">（不含空白）</span></Detail>
						<Detail label="发言人标注">{speakers.size ? `${speakers.size} 位已标注` : '未区分'}</Detail>
						{job.planningSkill && <Detail label="任务规划规则">{job.planningSkill.source === 'custom' ? '本地自定义' : 'Sonatario 默认'} · {job.planningSkill.version}<span className="mt-1 block font-mono text-muted-foreground" title={job.planningSkill.sha256}>{job.planningSkill.sha256.slice(0, 12)}</span></Detail>}
						<Detail label="校对整理">{agent ? <>{agent} · 轻度整理<span className="mt-1 block text-muted-foreground">具体模型未记录</span></> : job.readingDraft ? '原文已修改，需重新整理' : '尚未生成阅读稿'}</Detail>
					</dl>
					<div className="mt-3 space-y-3 border-t border-border/60 pt-4">
						<div>
							<p className="text-xs text-muted-foreground">原文链接</p>
							{url ? <>
								<p className="mt-1.5 break-all text-xs leading-relaxed" dir="ltr">{url}</p>
								<div className="mt-2 flex gap-1">
									<Button type="button" size="sm" variant="outline" className="h-7 rounded-full text-xs" onClick={() => void openSource()}><ExternalLink className="h-3 w-3" />打开原文</Button>
									<Button type="button" size="sm" variant="ghost" className="h-7 rounded-full text-xs" onClick={() => void copySource()}>{copiedUrl === url ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}{copiedUrl === url ? '已复制' : '复制链接'}</Button>
								</div>
							</> : <p className="mt-1.5 text-xs">{job.source === 'record' ? '本机录音，无原文链接' : job.source === 'file' ? '本地文件，无原文链接' : '此记录未保存原文链接'}</p>}
						</div>
						{job.path && <div>
							<p className="text-xs text-muted-foreground">本地媒体位置</p>
							<p className="mt-1.5 break-all text-xs leading-relaxed" dir="ltr">{job.path}</p>
						</div>}
					</div>
				</PopoverContent>
			</Popover>
		</div>
		{subtitle && <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">平台人工字幕仅通过完整性检查，尚未核对音频。可播放核对，或使用最近记录中的“重新转录”生成语音识别文稿。</p>}
	</section>
}
