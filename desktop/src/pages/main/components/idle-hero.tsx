import { listen } from '@tauri-apps/api/event'
import { ArrowUp, Check, FileAudio2, FolderOpen, Globe2, Link2, Mic, RefreshCw, SlidersHorizontal, Square, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { m } from '~/paraglide/messages.js'
import AudioDeviceInput from '~/components/audio-device-input'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { openSettingsSection } from '~/lib/app'
import { hasConfiguredAgent } from '~/lib/ai/config'
import { hasMediaLink } from '~/lib/media-input'
import { canTranscribe, usesCloud } from '~/lib/transcription-source'
import { cn } from '~/lib/style'
import type { MediaInputItem } from '../hooks/use-media-composer'
import { useSession } from '../session'
import RealtimeTranscript from './realtime-transcript'
import { Switch } from '~/components/ui/switch'
import { BrandGlyph } from '~/components/brand-glyph'
import { siBilibili, siSinaweibo, siTiktok, siXiaohongshu, siYoutube } from 'simple-icons'
import MediaModelPicker from './media-model-picker'
import { isMediaCollectionUrl } from '~/lib/media-collection'

function formatElapsed(seconds: number) {
	const minutes = Math.floor(seconds / 60)
	return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

// Live capture meter — five hairline bars driven by the backend's `record_level` event
// (a 0..1 peak, throttled to ~10/s). Center bars react hardest so the shape reads as a voice.
const BAR_WEIGHTS = [0.5, 0.78, 1, 0.78, 0.5]
const BAR_MIN_HEIGHT = 6
const BAR_MAX_HEIGHT = 18
/** Below this the capture counts as silence. */
const SILENCE_LEVEL = 0.03
/** How long silence must hold before the meter drops to dim stubs. */
const SILENCE_HOLD_MS = 1000
const METER_TICK_MS = 60
/** No event for this long means the stream stalled — let the target fall back to zero. */
const LEVEL_STALE_MS = 160

function LevelMeter() {
	const [level, setLevel] = useState(0)
	const [silent, setSilent] = useState(false)
	// Refs keep the audio-rate values out of the render path; only the smoothed level is state.
	const targetRef = useRef(0)
	const lastEventRef = useRef(Date.now())
	const lastSoundRef = useRef(Date.now())

	useEffect(() => {
		const unlisten = listen<number>('record_level', ({ payload }) => {
			const next = typeof payload === 'number' && Number.isFinite(payload) ? Math.min(Math.max(payload, 0), 1) : 0
			targetRef.current = next
			lastEventRef.current = Date.now()
			if (next > SILENCE_LEVEL) lastSoundRef.current = Date.now()
		})

		const timer = window.setInterval(() => {
			const now = Date.now()
			// A dead device emits nothing at all — decay so it can't freeze mid-bar.
			if (now - lastEventRef.current > LEVEL_STALE_MS) targetRef.current *= 0.6
			// Fast attack, slower release: peaks stay legible, the fall stays calm.
			setLevel((prev) => {
				const target = targetRef.current
				const eased = prev + (target - prev) * (target > prev ? 0.7 : 0.3)
				return Math.abs(eased - target) < 0.004 ? target : eased
			})
			setSilent(now - lastSoundRef.current > SILENCE_HOLD_MS)
		}, METER_TICK_MS)

		return () => {
			window.clearInterval(timer)
			unlisten.then((fn) => fn())
		}
	}, [])

	return (
		<span aria-hidden className={cn('flex h-[18px] items-center gap-[3px]', silent && 'opacity-40')}>
			{BAR_WEIGHTS.map((weight, index) => (
				<span
					key={index}
					className="w-[2px] rounded-full bg-foreground transition-[height] duration-75 ease-out"
					style={{ height: silent ? BAR_MIN_HEIGHT : BAR_MIN_HEIGHT + level * weight * (BAR_MAX_HEIGHT - BAR_MIN_HEIGHT) }}
				/>
			))}
		</span>
	)
}

function RecordPanel() {
	const { recording, recordElapsed, preference, realtime, savingRecording, busy } = useSession()

	useEffect(() => {
		// The recording hook loads audio devices for this tab only.
		preference.setHomeTab('record')
	}, [])

	if (recording.isRecording || realtime?.starting || realtime?.finalizing || savingRecording) {
		return (
			<div className="flex flex-col items-center gap-4 py-2.5">
				<div className="flex items-center gap-3">
					<LevelMeter />
					<span className="font-mono text-2xl tracking-tight tabular-nums">{formatElapsed(recordElapsed)}</span>
				</div>
				<Button onClick={() => recording.stopRecord()} disabled={realtime?.starting || realtime?.finalizing || savingRecording} className="h-10 w-full rounded-xl">
					<Square className="h-3.5 w-3.5 fill-current" />
					{realtime?.starting ? '正在连接百炼…' : realtime?.finalizing ? '正在接收最终结果…' : savingRecording ? '正在保存录音与文稿…' : m.stopRecording()}
				</Button>
			</div>
		)
	}

	return (
		// Device labels become eyebrows and the triggers drop to h-10 so the panel stays a compact
		// tool row instead of a form. Restyled from here to keep AudioDeviceInput's API untouched.
		<div
			className={cn(
				'flex w-full flex-col gap-5 py-2.5',
				'[&_label]:text-[11px] [&_label]:font-medium [&_label]:tracking-[0.08em] [&_label]:text-muted-foreground [&_label]:uppercase',
			)}>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 [&>div]:space-y-1.5 [&_button]:h-10 [&_button]:rounded-xl">
				<AudioDeviceInput type="input" devices={recording.devices} device={recording.inputDevice} setDevice={recording.setInputDevice} />
				<AudioDeviceInput type="output" label="系统声音" devices={recording.devices} device={recording.outputDevice} setDevice={recording.setOutputDevice} />
			</div>
			<div className="flex items-start justify-between gap-4 rounded-2xl bg-muted/40 p-3">
				<div className="space-y-1">
					<p className="text-sm font-medium">实时转录 · 阿里云百炼</p>
					<p className="text-xs leading-relaxed text-muted-foreground">边录边显示文字，停止后保存音频和文稿。音频实时发送至百炼，按用量计费。</p>
				</div>
				<Switch aria-label="实时转录 · 阿里云百炼" checked={preference.realtimeTranscriptionEnabled ?? false} onCheckedChange={preference.setRealtimeTranscriptionEnabled} />
			</div>
			{realtime?.error && <p role="alert" className="text-xs text-destructive">{realtime.error}</p>}
			<Button
				onClick={() => recording.startRecord()}
				disabled={busy || (!recording.inputDevice && !recording.outputDevice)}
				className="h-10 w-full rounded-xl disabled:opacity-40">
				<Mic className="h-4 w-4" />
				{preference.realtimeTranscriptionEnabled ? '开始实时转录' : m.startRecord()}
			</Button>
		</div>
	)
}

const stageLabels: Record<MediaInputItem['stage'], string> = {
	queued: '等待处理',
	parsing: '正在解析输入',
	downloading: '正在下载媒体',
	preparing: '正在准备音频',
	subtitles: '正在读取人工字幕',
	ready: '已加入转录任务',
	error: '处理失败',
	cancelled: '已取消',
}

/** Draft preparation and failures belong to the input view, never another task's result. */
export function MediaInputProgress({ compact = false }: { compact?: boolean }) {
	const { composer, preference, busy: sessionBusy, inputBusy, browse } = useSession()
	const busy = inputBusy ?? sessionBusy
	const hasMedia = composer.items.length > 0
	if (!hasMedia && !composer.error && !composer.notice && !composer.preparing && !composer.deciding) return null
	const harnessFailure = Boolean(composer.harnessErrorCode)
	const needsHarnessConfiguration = composer.harnessErrorCode === 'configuration'
	const failed = composer.items.some((item) => item.stage === 'error')
	const failedNetwork = composer.items.some((item) => item.stage === 'error' && /HTTP\s*567\b/.test(item.error ?? ''))
	const failedBilibili = composer.items.some((item) => {
		if (item.stage !== 'error' || item.kind !== 'url') return false
		if (/HTTP\s*567\b/.test(item.error ?? '')) return false
		try {
			const host = new URL(item.input).hostname
			return host === 'bilibili.com' || host.endsWith('.bilibili.com') || host === 'b23.tv'
		} catch {
			return false
		}
	})
	return (
		<section aria-label="输入处理进度" className={cn('w-full space-y-3', compact && 'mx-auto max-w-3xl px-6 py-4')}>
			{(hasMedia || composer.preparing || composer.deciding) && (
				<div className="flex items-center justify-between gap-3">
					<p role={composer.deciding ? 'status' : undefined} className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
						{composer.deciding && <Spinner className="h-3.5 w-3.5" />}
						{composer.deciding ? 'Agent 正在处理转录请求' : composer.preparing ? '正在准备转录内容' : '输入处理记录'}
					</p>
					{(composer.preparing || composer.deciding) && (
						<Button type="button" variant="ghost" size="sm" className="h-7 rounded-full px-2 text-xs" onClick={composer.cancel}>
							{composer.deciding ? '取消判断' : '取消准备'}
						</Button>
					)}
				</div>
			)}
			{composer.notice && <p role="status" className="rounded-xl bg-muted/45 px-3.5 py-3 text-sm leading-relaxed text-muted-foreground">{composer.notice}</p>}
			{composer.error && (
				<p role="alert" className="rounded-xl bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
					{composer.error}
				</p>
			)}
			{composer.items.length > 0 && (
				<ul className="max-h-64 divide-y divide-border/60 overflow-y-auto rounded-2xl border border-border/70 bg-background/70">
					{composer.items.map((item) => {
						const active = ['parsing', 'downloading', 'preparing', 'subtitles'].includes(item.stage)
						const percent = active && item.progress !== null && Number.isFinite(item.progress) ? Math.max(0, Math.min(100, item.progress)) : null
						return (
							<li key={item.id} className="px-3.5 py-3">
								<div className="flex items-center gap-3">
									<span className="shrink-0 text-muted-foreground">
										{active ? (
											<Spinner className="h-4 w-4" />
										) : item.stage === 'ready' ? (
											<Check className="h-4 w-4" />
										) : item.kind === 'file' ? (
											<FileAudio2 className="h-4 w-4" />
										) : (
											<Link2 className="h-4 w-4" />
										)}
									</span>
									<div className="min-w-0 flex-1">
										<p className="truncate text-[13px] font-medium">{item.label}</p>
										<p className={cn('mt-0.5 text-xs', item.stage === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
											{item.error ?? stageLabels[item.stage]}
											{percent !== null ? ` · ${Math.round(percent)}%` : ''}
										</p>
										{item.subtitleReason && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.subtitleReason}</p>}
									</div>
									{['error', 'cancelled'].includes(item.stage) && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={busy}
											aria-label={`重试 ${item.label}`}
											className="h-8 shrink-0 rounded-full px-2 text-xs"
											onClick={() => void composer.retry(item.id)}>
											<RefreshCw className="h-3.5 w-3.5" />
											重试
										</Button>
									)}
								</div>
								{percent !== null && (
									<div
										role="progressbar"
										aria-label={`${item.label}进度`}
										aria-valuemin={0}
										aria-valuemax={100}
										aria-valuenow={Math.round(percent)}
										className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
										<div className="h-full rounded-full bg-foreground/70 transition-[width]" style={{ width: `${percent}%` }} />
									</div>
								)}
							</li>
						)
					})}
				</ul>
			)}
			{(failed || composer.error) && (
				<div className="flex flex-wrap gap-1.5">
					{failedNetwork && (
						<Button type="button" variant="ghost" size="sm" disabled={busy} className="h-8 rounded-full text-xs" onClick={() => openSettingsSection('network-proxy')}>
							网络代理设置
						</Button>
					)}
					{failedBilibili && (
						<Button type="button" variant="ghost" size="sm" disabled={busy} className="h-8 rounded-full text-xs" onClick={() => openSettingsSection('media-auth')}>
							B 站登录态
						</Button>
					)}
					{needsHarnessConfiguration ? <Button type="button" variant="ghost" size="sm" disabled={busy} className="h-8 rounded-full text-xs" onClick={() => openSettingsSection('ai')}>
						配置 CLI Agent
					</Button> : harnessFailure ? <Button type="button" variant="ghost" size="sm" disabled={busy} className="h-8 rounded-full text-xs" onClick={() => void composer.submit()}>
						<RefreshCw className="h-3.5 w-3.5" />重试转录请求
					</Button> : hasConfiguredAgent(preference.ai?.connection) ? <Button type="button" variant="ghost" size="sm" disabled={busy} className="h-8 rounded-full text-xs" onClick={() => openSettingsSection('ai')}>
						配置 CLI Agent
					</Button> : null}
					<Button type="button" variant="ghost" size="sm" disabled={busy} className="h-8 rounded-full text-xs" onClick={() => void browse()}>
						<FolderOpen className="h-3.5 w-3.5" />
						选择本地文件
					</Button>
				</div>
			)}
		</section>
	)
}

export default function IdleHero() {
	const { composer, preference, busy: sessionBusy, inputBusy, browse, dragging, collectingFolder, panel, setPanel, recording, realtime, savingRecording } = useSession()
	const busy = inputBusy ?? sessionBusy
	const [modelChanging, setModelChanging] = useState(false)
	const composing = useRef(false)
	const needsTranscription = composer.files.length > 0 || hasMediaLink(composer.text)
	const hasCollection = (composer.text.match(/https?:\/\/[^\s<>"'`，。！？；：、（）【】《》]+/gi) ?? []).some(isMediaCollectionUrl)
	const sendLabel = hasCollection ? '解析合集' : '开始转录'
	const hasText = Boolean(composer.text.trim())
	const subtitleFirst = composer.files.length === 0 && (preference.subtitlePolicy === undefined || preference.subtitlePolicy === 'manual-first')
	const audioProcessingHint = subtitleFirst
		? `网络视频优先使用合格人工字幕；不可用时${usesCloud(preference) ? '上传音频' : '在本机'}进行语音识别`
		: usesCloud(preference) ? '音频将上传至所选云服务，完成后展示全文' : '音频在本机转录'
	const disabled =
		busy || collectingFolder || composer.preparing || composer.deciding || modelChanging || (!hasText && composer.files.length > 0 && !canTranscribe(preference)) || (!hasText && composer.files.length === 0)

	if (panel === 'record' || recording.isRecording || realtime?.starting || realtime?.finalizing) {
		return (
			<div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-5 overflow-y-auto px-6 py-8">
				<div className="rounded-3xl border border-border bg-muted/20 p-7">
					<RecordPanel />
				</div>
				{realtime?.sessionId && <RealtimeTranscript stage={realtime.stage} segments={realtime.segments} partial={realtime.partial} error={realtime.error} />}
				{!recording.isRecording && !realtime?.starting && !realtime?.finalizing && !savingRecording && (
					<Button type="button" variant="ghost" onClick={() => setPanel('none')}>
						返回转写首页
					</Button>
				)}
			</div>
		)
	}

	return (
		<div className="min-h-0 flex-1 overflow-y-auto">
			<div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center gap-6 px-6 pt-8 pb-[clamp(2rem,12vh,8rem)]">
				<div className="space-y-2.5 text-center">
					<h1 className="text-[28px] font-semibold tracking-tight text-foreground sm:text-[32px]">Speak To Text, Everywhere.</h1>
					<p className="text-sm text-muted-foreground">粘贴视频链接或分享文案，也可以选择本地音视频、直接录音</p>
				</div>
				<div
					className={cn(
						'relative rounded-[26px] border bg-background shadow-[0_4px_24px_rgba(0,0,0,0.045)] transition-colors focus-within:border-foreground/25',
						dragging && !busy ? 'border-primary bg-primary/5 ring-4 ring-primary/10' : 'border-border',
					)}>
					{dragging && !busy && (
						<div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[26px] bg-background/95 text-sm font-medium">
							松开以添加音视频文件
						</div>
					)}
					<textarea
						aria-label="视频链接或分享文案"
						placeholder="粘贴视频、合集链接或完整分享文案，例如「把这个视频转成文字：https://…」"
						value={composer.text}
						disabled={busy}
						rows={3}
						maxLength={16000}
						onChange={(event) => composer.setText(event.target.value)}
						onCompositionStart={() => {
							composing.current = true
						}}
						onCompositionEnd={() => {
							composing.current = false
						}}
						onKeyDown={(event) => {
							if (
								event.key !== 'Enter' ||
								event.shiftKey ||
								composing.current ||
								event.nativeEvent.isComposing ||
								event.nativeEvent.keyCode === 229
							)
								return
							event.preventDefault()
							if (!disabled && !event.repeat) void composer.submit()
						}}
						className="block max-h-72 min-h-[126px] w-full resize-y rounded-t-[26px] bg-transparent px-5 pt-5 pb-3 text-[15px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/65 disabled:opacity-60 sm:px-6"
					/>
					{composer.files.length > 0 && (
						<ul aria-label="待转写文件" className="flex flex-wrap gap-2 px-5 pb-3 sm:px-6">
							{composer.files.map((file) => (
								<li
									key={file.path}
									className="flex max-w-full items-center gap-2 rounded-xl border border-border/70 bg-muted/40 py-2 ps-3 pe-1.5">
									<FileAudio2 className="h-4 w-4 shrink-0 text-muted-foreground" />
									<span className="max-w-52 truncate text-xs">{file.name}</span>
									<Button
										type="button"
										variant="ghost"
										size="iconSm"
										disabled={busy}
										aria-label={`移除 ${file.name}`}
										onClick={() => composer.removeFile(file.path)}
										className="h-6 w-6 rounded-full">
										<X className="h-3 w-3" />
									</Button>
								</li>
							))}
						</ul>
					)}
					<div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3 sm:px-4">
						<div className="flex items-center gap-1">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={busy || collectingFolder}
							onClick={() => void browse()}
							className="h-9 rounded-full px-3 text-[13px] font-medium text-muted-foreground">
							{collectingFolder ? <Spinner className="h-4 w-4" /> : <FolderOpen className="h-4 w-4" />}
							{collectingFolder ? '正在收集文件' : '选择文件'}
						</Button>
							<Button type="button" variant="ghost" size="sm" disabled={sessionBusy || collectingFolder}
								onClick={() => setPanel('record')} className="h-9 rounded-full px-3 text-[13px] text-muted-foreground">
								<Mic className="h-4 w-4" />录音转录
							</Button>
						</div>
						<div className="ms-auto flex min-w-0 items-center gap-1.5">
							<MediaModelPicker onBusyChange={setModelChanging} />
							<Button
								type="button"
								size="icon"
								disabled={disabled}
								aria-label={sendLabel}
								title={`${sendLabel}（Enter 发送，Shift+Enter 换行）`}
								onClick={() => void composer.submit()}
								className="h-9 w-9 shrink-0 rounded-full">
								{composer.preparing || composer.deciding ? <Spinner className="h-4 w-4" /> : <ArrowUp className="h-[18px] w-[18px]" />}
							</Button>
						</div>
					</div>
				</div>
				<div className="-mt-3 flex items-start justify-between gap-4 rounded-2xl bg-muted/35 px-4 py-3">
					<div className="min-w-0 space-y-1">
						<label htmlFor="generate-illustrated-notes" className="cursor-pointer text-sm font-medium">生成图文笔记</label>
						<p id="generate-illustrated-notes-hint" className="text-xs leading-relaxed text-muted-foreground">勾选后下载并保留视频，转录完成后自动生成图文。纯音频没有可提取的画面。</p>
					</div>
					<Switch id="generate-illustrated-notes" aria-label="生成图文笔记" aria-describedby="generate-illustrated-notes-hint"
						checked={composer.generateIllustrations ?? false} onCheckedChange={composer.setGenerateIllustrations}
						disabled={busy || collectingFolder || composer.preparing || composer.deciding} className="mt-0.5" />
				</div>
				<div className="-mt-3 flex flex-wrap items-center justify-between gap-2 px-2 text-xs text-muted-foreground">
					<div className="flex min-w-0 flex-1 items-start gap-1.5 leading-relaxed">
						<Globe2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
						<span className="shrink-0">中文</span>
						<span className="mx-1 shrink-0 text-border">·</span>
						<span className="min-w-0 break-words">{audioProcessingHint}</span>
					</div>
					{needsTranscription && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="h-7 shrink-0 rounded-full px-2 text-xs font-normal"
							disabled={busy}
							onClick={() => openSettingsSection('tuning')}>
							<SlidersHorizontal className="h-3 w-3" />
							更多选项
						</Button>
					)}
				</div>
				<div className="-mt-3 space-y-3 px-2">
					<p className="text-xs leading-relaxed text-muted-foreground">{hasConfiguredAgent(preference.ai?.connection)
						? '提交的文字由所选 CLI Agent 判断是否为转录请求；只选文件或直接录音时直接转录。'
						: '链接、分享文案、本地文件和录音都可直接转录，无需配置 CLI Agent；完成后展示原始转录。'}</p>
					<div aria-label="视频链接来源示例" className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
						{[
							{ name: 'B 站', mark: siBilibili, color: 'text-[#FB7299]' },
							{ name: 'YouTube', mark: siYoutube, color: 'text-[#FF0033]' },
							{ name: '抖音', mark: siTiktok, color: 'text-foreground' },
							{ name: '小红书', mark: siXiaohongshu, color: 'text-[#FF2442]' },
							{ name: '微博', mark: siSinaweibo, color: 'text-[#E6162D]' },
						].map(({ name, mark, color }) => <span key={name} className="inline-flex items-center gap-1.5"><BrandGlyph path={mark.path} title={name} className={color} />{name}</span>)}
					</div>
					<p className="text-xs text-muted-foreground">支持 B 站、YouTube 等平台；能否下载取决于平台限制与登录态。</p>
				</div>
				{needsTranscription && !canTranscribe(preference) && (
					<Button type="button" variant="outline" className="mx-auto rounded-full text-sm" onClick={() => openSettingsSection('models')}>
						先选择或下载语音模型
					</Button>
				)}
				<MediaInputProgress />
			</div>
		</div>
	)
}
