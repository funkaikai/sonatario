import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, LoaderCircle, QrCode, RefreshCw, Smartphone } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import {
	cancelBilibiliQrLogin, pollBilibiliQrLogin, startBilibiliQrLogin,
	type BilibiliAuthStatus, type BilibiliQrCode,
} from '~/lib/media-auth'

type Stage = 'generating' | 'waiting' | 'confirming' | 'expired' | 'success' | 'error'
type Attempt = { id: string; stopped: boolean; pollTimer?: number; clockTimer?: number }

interface Props {
	open: boolean
	onOpenChange: (open: boolean) => void
	onAuthenticated: (auth: BilibiliAuthStatus) => void
}

const messages: Record<Stage, string> = {
	generating: '正在获取二维码…',
	waiting: '请使用 B 站 App 扫码',
	confirming: '扫码成功，请在手机上确认登录',
	expired: '二维码已过期',
	success: '登录成功',
	error: '登录未完成',
}

function errorMessage(error: unknown, phase: 'generate' | 'poll') {
	const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
	// Native error codes select fixed copy; raw messages can contain credentials.
	if (code === 'qr_protocol') return 'B 站登录响应格式异常，请重新获取二维码；若仍失败，请检查应用版本。'
	if (code === 'qr_network') return '无法连接 B 站登录服务，请检查网络或设置中的网络代理后重试。'
	if (code === 'auth_storage') return '无法保存本机登录态，请检查应用配置目录权限后重试。'
	if (code === 'qr_unverified') return 'B 站尚未确认登录，请重新扫码并在手机上确认。'
	if (code === 'auth_changed' || code === 'qr_cancelled') return '本次登录已取消或登录态已变化，请重新获取二维码。'
	return phase === 'generate' ? '无法获取二维码，请检查网络后重试。' : '无法检查扫码状态，请检查网络后重新获取二维码。'
}

function validCode(code: BilibiliQrCode, id: string) {
	const size = code.modules?.length
	return code.sessionId === id && Number.isFinite(code.expiresAt) && size > 0 && size <= 177
		&& code.modules.every((row) => row.length === size && row.every((cell) => typeof cell === 'boolean'))
}

function QrImage({ modules }: { modules: boolean[][] }) {
	// Four white modules around the code are required for camera recognition.
	const path = modules.flatMap((row, y) => row.flatMap((dark, x) => dark ? [`M${x + 4} ${y + 4}h1v1h-1z`] : [])).join('')
	return <svg role="img" aria-label="B 站登录二维码" viewBox={`0 0 ${modules.length + 8} ${modules.length + 8}`}
		className="h-56 w-56" shapeRendering="crispEdges">
		<rect width="100%" height="100%" fill="white" />
		<path d={path} fill="black" />
	</svg>
}

export function BilibiliQrDialog({ open, onOpenChange, onAuthenticated }: Props) {
	const [restart, setRestart] = useState(0)
	const [stage, setStage] = useState<Stage>('generating')
	const [code, setCode] = useState<BilibiliQrCode | null>(null)
	const [seconds, setSeconds] = useState(0)
	const [error, setError] = useState('')
	const [accountName, setAccountName] = useState('')
	const attempt = useRef<Attempt | null>(null)
	const onAuthenticatedRef = useRef(onAuthenticated)
	onAuthenticatedRef.current = onAuthenticated

	function stop(current: Attempt | null = attempt.current) {
		if (!current || current.stopped) return
		current.stopped = true
		window.clearTimeout(current.pollTimer)
		window.clearTimeout(current.clockTimer)
		if (attempt.current === current) attempt.current = null
		// The ID exists before generation starts, so closing also cancels a pending start.
		void cancelBilibiliQrLogin(current.id).catch(() => {})
	}

	function close(next: boolean) {
		if (!next) stop()
		onOpenChange(next)
	}

	useEffect(() => {
		if (!open) return
		setStage('generating')
		setCode(null)
		setError('')
		setAccountName('')
		let current: Attempt
		try {
			current = { id: crypto.randomUUID(), stopped: false }
		} catch {
			setStage('error')
			setError('无法创建登录请求，请重新打开应用后重试。')
			return
		}
		attempt.current = current
		const isCurrent = () => !current.stopped && attempt.current === current
		const fail = (message: string) => {
			if (!isCurrent()) return
			setError(message)
			setStage('error')
			stop(current)
		}
		const expire = () => {
			if (!isCurrent()) return
			setStage('expired')
			setSeconds(0)
			stop(current)
		}

		async function begin() {
			try {
				const next = await startBilibiliQrLogin(current.id)
				if (!isCurrent()) return
				if (!validCode(next, current.id)) throw new Error('Invalid QR response')
				setCode(next)
				setStage('waiting')
				const tick = () => {
					if (!isCurrent()) return
					const remaining = Math.max(0, Math.ceil(next.expiresAt - Date.now() / 1000))
					setSeconds(remaining)
					if (!remaining) expire()
					else current.clockTimer = window.setTimeout(tick, 1000)
				}
				tick()

				async function poll() {
					if (!isCurrent()) return
					try {
						const result = await pollBilibiliQrLogin(current.id)
						if (!isCurrent()) return
						if (result.state === 'expired') return expire()
						if (result.state === 'authenticated') {
							if (result.auth?.state !== 'ready') throw new Error('Missing auth status')
							setAccountName(result.auth.accountName ?? '')
							setStage('success')
							stop(current)
							onAuthenticatedRef.current(result.auth)
							return
						}
						if (result.state !== 'waiting' && result.state !== 'confirming') throw new Error('Invalid poll state')
						setStage(result.state)
						// Schedule after completion: no overlapping requests on slow networks.
						current.pollTimer = window.setTimeout(() => void poll(), 2000)
					} catch (error) {
						fail(errorMessage(error, 'poll'))
					}
				}
				if (isCurrent()) current.pollTimer = window.setTimeout(() => void poll(), 2000)
			} catch (error) {
				fail(errorMessage(error, 'generate'))
			}
		}
		void begin()
		return () => stop(current)
	}, [open, restart])

	const showCode = code && (stage === 'waiting' || stage === 'confirming')
	return <Dialog open={open} onOpenChange={close}>
		<DialogContent className="max-w-sm">
			<DialogHeader>
				<DialogTitle>B 站扫码登录</DialogTitle>
				<DialogDescription>打开 B 站 App 扫描二维码，并在手机上确认登录。</DialogDescription>
			</DialogHeader>
			<div className="flex flex-col items-center gap-4 py-2">
				<div className="flex h-56 w-56 items-center justify-center overflow-hidden rounded-xl border border-border bg-white">
					{showCode ? <QrImage modules={code.modules} /> : stage === 'generating'
						? <LoaderCircle aria-hidden className="h-7 w-7 animate-spin text-neutral-500" />
						: stage === 'success' ? <CheckCircle2 aria-hidden className="h-12 w-12 text-green-600" />
							: <QrCode aria-hidden className="h-12 w-12 text-neutral-400" />}
				</div>
				<div className="space-y-1 text-center" role="status" aria-live="polite">
					<p className="flex items-center justify-center gap-2 text-sm font-medium">
						{stage === 'confirming' && <Smartphone aria-hidden className="h-4 w-4" />}{messages[stage]}
					</p>
					{showCode && <p className="text-xs text-muted-foreground">{seconds} 秒后过期</p>}
					{stage === 'success' && <p className="text-xs text-muted-foreground">{accountName ? `已登录：${accountName}` : '登录态已保存在本机'}</p>}
				</div>
				{error && <p role="alert" className="text-center text-xs text-destructive">{error}</p>}
			</div>
			<p className="text-xs leading-relaxed text-muted-foreground">登录态仅供本机下载器使用，重启后可继续使用；可随时在这里退出登录。</p>
			<DialogFooter className="gap-2">
				<Button variant="outline" size="sm" onClick={() => close(false)}>{stage === 'success' ? '完成' : '取消'}</Button>
				{(stage === 'expired' || stage === 'error') && <Button size="sm" onClick={() => { stop(); setRestart((value) => value + 1) }}>
					<RefreshCw aria-hidden className="h-3.5 w-3.5" />重新获取二维码
				</Button>}
			</DialogFooter>
		</DialogContent>
	</Dialog>
}
