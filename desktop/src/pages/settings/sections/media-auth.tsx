import { useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { notifyFavoritesChanged } from '~/lib/favorites'
import { bilibiliAuthStatus, clearBilibiliAuth, importBilibiliCookies, type BilibiliAuthStatus } from '~/lib/media-auth'
import { BilibiliQrDialog } from './bilibili-qr-dialog'
import { SettingsGroup, SettingsNote, SettingsRow } from './shared'

type Operation = 'status' | 'import' | 'clear'

const statusLabels = {
	missing: '未登录',
	ready: '已导入（尚未验证）',
	expired: '登录已过期，请重新登录',
}
const errors: Record<Operation, string> = {
	status: '无法读取登录态，请刷新状态后重试。',
	import: '未能导入登录态，请选择包含有效 B 站登录态的 Netscape Cookie 文件。',
	clear: '未能清除登录态，请重试。',
}

export function MediaAuthSection({ onStatusChange }: {
	onStatusChange?: (status: BilibiliAuthStatus, credentialsChanged: boolean) => void
}) {
	const [status, setStatus] = useState<BilibiliAuthStatus | null>(null)
	const [busy, setBusy] = useState<Operation | null>('status')
	const [error, setError] = useState('')
	const [qrOpen, setQrOpen] = useState(false)
	const active = useRef(false)
	const generation = useRef(0)
	const busyRef = useRef(false)
	const qrOpenRef = useRef(false)

	async function run(operation: Operation) {
		if (!active.current || busyRef.current || qrOpenRef.current) return
		busyRef.current = true
		const request = ++generation.current
		setBusy(operation)
		setError('')
		try {
			const next = await (operation === 'status' ? bilibiliAuthStatus() : operation === 'import' ? importBilibiliCookies() : clearBilibiliAuth())
			if (active.current && generation.current === request && next) {
				setStatus(next)
				onStatusChange?.(next, operation !== 'status')
			}
			if (next && operation !== 'status') notifyFavoritesChanged()
		} catch {
			// A native failure must not render raw file paths, Cookie data or process output.
			if (active.current && generation.current === request) setError(errors[operation])
		} finally {
			if (active.current && generation.current === request) {
				busyRef.current = false
				setBusy(null)
			}
		}
	}

	useEffect(() => {
		active.current = true
		void run('status')
		const refresh = () => void run('status')
		window.addEventListener('focus', refresh)
		return () => {
			active.current = false
			generation.current += 1
			busyRef.current = false
			window.removeEventListener('focus', refresh)
		}
	}, [])

	// Reflect a local expiry while this settings page remains open.
	useEffect(() => {
		if (status?.state !== 'ready' || !status.expiresAt) return
		const current = status
		const expiresAt = status.expiresAt * 1000
		let timer = 0
		function check() {
			const remaining = expiresAt - Date.now()
			if (remaining <= 0) {
				const expired = { ...current, state: 'expired' } as const
				setStatus(expired)
				onStatusChange?.(expired, false)
			} else timer = window.setTimeout(check, Math.min(remaining, 60_000))
		}
		check()
		return () => window.clearTimeout(timer)
	}, [status, onStatusChange])

	function openQr(open: boolean) {
		if (open && busyRef.current) return
		qrOpenRef.current = open
		setQrOpen(open)
		setError('')
	}

	const disabled = busy !== null || qrOpen
	const accountLabel = status?.state === 'ready' && status.accountName ? `已登录：${status.accountName}` : null

	return (
		<SettingsGroup title="B 站账号" description="登录一次即可读取 B 站收藏夹，也可下载账号有权访问的视频。">
			<div aria-busy={busy !== null}>
				<SettingsRow
					label={accountLabel ?? (status ? statusLabels[status.state] : busy === 'status' ? '正在读取登录态…' : '状态暂不可用')}
					description={status?.state === 'ready'
						? status.accountName ? '登录态已保存在本机。' : '已导入不代表已通过 B 站验证，也可以扫码重新登录。'
						: '使用 B 站 App 扫码，在手机上确认即可登录。'}
					clampDescription={false}>
					<Button size="sm" disabled={disabled} onClick={() => openQr(true)}>
						{status?.state === 'ready' ? '重新登录' : '扫码登录'}
					</Button>
					{status && status.state !== 'missing' && (
						<Button variant="ghost" size="sm" disabled={disabled} onClick={() => void run('clear')}>
							{busy === 'clear' ? '正在退出…' : '退出登录'}
						</Button>
					)}
				</SettingsRow>
				<div className="flex items-center justify-between gap-3 px-4 pb-2.5">
					<p className="text-xs text-muted-foreground" role="status">
						{status?.state === 'ready' && status.expiresAt
							? `本地有效期至 ${new Date(status.expiresAt * 1000).toLocaleString()}`
							: '登录后保存在本机，重启后可继续使用。'}
					</p>
					<Button variant="ghost" size="sm" disabled={disabled} onClick={() => void run('status')}>
						刷新状态
					</Button>
				</div>
				{error && (
					<p role="alert" className="px-4 pb-2.5 text-xs text-destructive">
						{error}
					</p>
				)}
			</div>
			<SettingsRow label="Cookie 文件导入" description="备用方式：导入 Netscape 格式的 B 站 Cookie 文件。" clampDescription={false}>
				<Button variant="outline" size="sm" disabled={disabled} onClick={() => void run('import')}>
					{busy === 'import' ? '正在导入…' : status?.state === 'ready' ? '替换登录态' : '导入登录态'}
				</Button>
			</SettingsRow>
			<SettingsNote>仅保留 B 站域名的 Cookie。登录后可返回失败任务重试。平台仍可能拒绝访问。</SettingsNote>
			<SettingsNote>退出登录会清除本地授权，同时影响收藏同步与后续下载。已运行的下载需取消任务才能停止使用其凭据副本。导入的原文件由你自行保管。</SettingsNote>
			<BilibiliQrDialog open={qrOpen} onOpenChange={openQr} onAuthenticated={(auth) => {
				if (active.current) {
					setStatus(auth)
					setError('')
					onStatusChange?.(auth, true)
				}
				notifyFavoritesChanged()
			}} />
		</SettingsGroup>
	)
}
