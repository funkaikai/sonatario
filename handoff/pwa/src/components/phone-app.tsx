import { useState, type ReactNode } from 'react'
import { Check, Copy, Link2Off, Mic, QrCode, RefreshCw, Settings, Square, X } from 'lucide-react'
import { Button } from './ui/button'
import { Card, CardContent } from './ui/card'
import { Spinner } from './ui/spinner'
import { VibeMark } from './vibe-mark'
import { basename, truncateId } from '~/lib/handoff'
import { formatDuration } from '~/lib/recorder'
import { languageLabel } from '~/lib/languages'
import { canCapturePcm } from '~/lib/pcm-capture'
import { usePhoneConnection } from '~/lib/use-phone-connection'
import { usePhoneRealtime } from '~/lib/use-phone-realtime'

export function PhoneApp({ legacy }: { legacy: ReactNode }) {
	const connection = usePhoneConnection()
	const session = usePhoneRealtime(connection.peer, connection.lang)
	const [settings, setSettings] = useState(false)
	const [copied, setCopied] = useState(false)
	const [copyError, setCopyError] = useState('')
	const { peer, capabilities, error, loading } = connection
	const recording = session.phase === 'recording'
	const ready = !!peer && capabilities?.realtime === true && canCapturePcm() && !loading
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(session.text)
			setCopied(true)
			setCopyError('')
		} catch {
			setCopyError('复制失败，可长按下方文字选择并复制')
		}
	}

	// Old desktops keep their existing file-recording flow. A new desktop that
	// reports realtime:false shows setup instructions; it never changes APIs.
	if (capabilities && capabilities.realtime === undefined) return legacy

	return (
		<div className="safe-bottom mx-auto flex min-h-dvh w-full max-w-md flex-col px-4">
			<header className="safe-top flex items-center justify-between pb-4">
				<div className="flex items-center gap-2">
					<VibeMark className="size-6" />
					<h1 className="text-base font-semibold">Sonatario <span className="font-normal text-muted-foreground">手机</span></h1>
				</div>
				{peer && (
					<Button variant="ghost" size="icon" disabled={session.busy} onClick={() => setSettings(true)} aria-label="连接设置">
						<Settings />
					</Button>
				)}
			</header>
			<main className="flex-1 space-y-4 pb-8">
				{!window.isSecureContext ? (
					<Notice title="需要安全连接">
						手机麦克风需要 HTTPS 网页。请部署手机网页后，使用电脑设置中生成的二维码打开。本机开发可使用 http://localhost:8088。
					</Notice>
				) : !peer ? (
					<Card className="mt-8">
						<CardContent className="space-y-4 py-10 text-center">
							<QrCode className="mx-auto size-12 text-primary" />
							<h2 className="text-lg font-semibold">连接你的电脑</h2>
							<p className="text-sm text-muted-foreground">打开电脑 Sonatario 的「设置 → 手机」，扫描二维码完成配对。</p>
							<p className="text-xs text-muted-foreground">手机无需安装应用；配对后可在此直接录音。</p>
						</CardContent>
					</Card>
				) : (
					<>
						<div className="flex items-center justify-between text-xs text-muted-foreground">
							<span>已配对电脑 · {truncateId(peer.endpointId)}</span>
							{loading && <Spinner className="size-4" />}
						</div>
						{error && (
							<Notice title={error.code === 'unauthorized' ? '连接已失效' : '暂时无法连接电脑'}>
								<p>{error.message}</p>
								<p className="mt-2">确认电脑 Sonatario 已打开，并已开启手机接力。</p>
								<Button variant="outline" className="mt-3 w-full" onClick={() => void connection.refresh(peer)}>
									<RefreshCw />重新检查
								</Button>
								{error.code === 'unauthorized' && (
									<Button variant="ghost" className="mt-2 w-full" onClick={connection.unpair}>取消配对并重新扫码</Button>
								)}
							</Notice>
						)}
						{!loading && capabilities && !capabilities.realtime && (
							<Notice title="先配置百炼实时转录">
								请在电脑 Sonatario 的「设置 → 转录 → 阿里云百炼」保存可用的 API Key，然后开启手机接力。手机实时转录不需要 OSS。
								<Button variant="outline" className="mt-3 w-full" onClick={() => void connection.refresh(peer)}>
									<RefreshCw />重新检查
								</Button>
							</Notice>
						)}
						{!canCapturePcm() && (
							<Notice title="浏览器暂不支持录音">请使用新版 Safari 或 Chrome，并允许网页使用麦克风。</Notice>
						)}
						<div className="flex flex-col items-center py-7">
							<button
								type="button"
								disabled={session.busy ? !recording : !ready}
								onClick={recording ? () => void session.stop() : () => { setCopied(false); void session.start() }}
								aria-label={recording ? '停止实时录音' : '开始实时录音'}
								className={`flex size-40 flex-col items-center justify-center gap-3 rounded-full text-base font-semibold shadow-lg transition-transform active:scale-95 disabled:opacity-50 ${recording ? 'record-pulse bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground'}`}>
								{session.phase === 'connecting' || session.phase === 'finalizing' ? (
									<Spinner className="size-9" />
								) : recording ? <Square className="size-9 fill-current" /> : <Mic className="size-10" />}
								<span>{recording ? '停止录音' : session.phase === 'connecting' ? '正在连接' : session.phase === 'finalizing' ? '正在完成' : '开始实时录音'}</span>
							</button>
							<p className="mt-4 text-3xl font-semibold tabular-nums">{formatDuration(session.elapsed)}</p>
							<p className="mt-2 text-center text-xs leading-5 text-muted-foreground">
								{recording ? '正在实时转录，请保持此页面在前台' : session.phase === 'finalizing' ? '录音已停止，正在接收最后的文字' : '通过电脑调用百炼，边说边显示文字'}
							</p>
							{capabilities?.modelName && <p className="mt-2 break-all text-center text-[11px] text-muted-foreground">{capabilities.modelName}</p>}
							{session.busy && <Button variant="ghost" size="sm" className="mt-2" onClick={session.cancel}>取消</Button>}
						</div>
						{session.error && (
							<Notice title="录音已结束">
								<p>{session.error}</p>
								<p className="mt-2">已收到的定稿保留在下方。再次录音会开始新的转录。</p>
							</Notice>
						)}
						{(session.text || session.partial || session.busy || session.phase === 'done') && (
							<Card>
								<CardContent className="space-y-4 pt-5">
									<div className="flex items-center justify-between">
										<h2 className="text-sm font-semibold">{session.phase === 'done' ? '转录完成' : '实时文字'}</h2>
										<Button variant="ghost" size="sm" disabled={!session.text} onClick={() => void copy()}>
											{copied ? <Check /> : <Copy />}{copied ? '已复制' : '复制定稿'}
										</Button>
									</div>
									{copyError && <p role="status" className="text-xs text-muted-foreground">{copyError}</p>}
									<div aria-live="polite" aria-atomic="false" className="select-text whitespace-pre-wrap break-words text-[15px] leading-7">
										{session.text}
										{session.partial && <span className="text-muted-foreground">{session.text ? '\n' : ''}{session.partial}</span>}
										{!session.text && !session.partial && (
											<span className="text-sm text-muted-foreground">{session.phase === 'done' ? '本次录音没有识别到文字' : '等待声音…'}</span>
										)}
									</div>
									{session.savedPath && <p className="break-all text-xs text-muted-foreground">录音已保存在电脑：{basename(session.savedPath)}</p>}
								</CardContent>
							</Card>
						)}
						<p className="text-center text-[11px] leading-5 text-muted-foreground">
							音频经加密连接传到电脑，再发送至阿里云百炼识别。<br />每次最长 60 分钟；切到后台会停止录音。
						</p>
					</>
				)}
			</main>
			{settings && peer && (
				<div className="fixed inset-0 z-50 flex items-end bg-black/40" onClick={() => setSettings(false)}>
					<section
						role="dialog" aria-modal="true" aria-labelledby="phone-settings-title"
						className="safe-bottom w-full rounded-t-3xl bg-card px-5 pt-5" onClick={(event) => event.stopPropagation()}>
						<div className="mb-5 flex items-center justify-between">
							<h2 id="phone-settings-title" className="font-semibold">连接设置</h2>
							<Button variant="ghost" size="icon" onClick={() => setSettings(false)} aria-label="关闭设置"><X /></Button>
						</div>
						<p className="mb-5 text-sm text-muted-foreground">电脑 · {truncateId(peer.endpointId)}</p>
						<label className="mb-6 block text-sm">
							识别语言
							<select value={connection.lang} onChange={(event) => connection.onLangChange(event.target.value)} className="mt-2 h-12 w-full rounded-xl border border-input bg-card px-3">
								{capabilities?.languageDetection && <option value="">自动识别</option>}
								{capabilities?.languages.map((language) => <option key={language} value={language}>{languageLabel(language)}</option>)}
							</select>
						</label>
						<Button variant="destructive" className="mb-6 w-full" onClick={() => { setSettings(false); connection.unpair() }}>
							<Link2Off />取消手机配对
						</Button>
					</section>
				</div>
			)}
		</div>
	)
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
	return (
		<Card>
			<CardContent className="space-y-2 pt-5">
				<h2 className="text-sm font-semibold">{title}</h2>
				<div className="text-sm leading-6 text-muted-foreground">{children}</div>
			</CardContent>
		</Card>
	)
}
