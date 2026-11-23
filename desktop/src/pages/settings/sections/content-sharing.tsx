import { useEffect, useId, useRef, useState } from 'react'
import { Check, Clipboard, ExternalLink, RefreshCw } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { SharePlatformIcon } from '~/components/share-platform-icon'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Spinner } from '~/components/ui/spinner'
import {
	checkPlatformAccount, saveShareConnection, shareConnectionStatus, platformShareError, WECHATSYNC_INSTALL_URL,
	type ShareAccount, type ShareConnection,
} from '~/lib/content-share'
import { SHARE_PLATFORMS, type SharePlatform } from '~/lib/share-platforms'
import { SettingsGroup, SettingsNote } from './shared'

interface AccountState { account?: ShareAccount; error?: string }

export function ContentSharingSection() {
	const [connection, setConnection] = useState<ShareConnection>()
	const [accounts, setAccounts] = useState<Partial<Record<SharePlatform, AccountState>>>({})
	const [token, setToken] = useState('')
	const [busy, setBusy] = useState<'read' | 'save' | null>('read')
	const [error, setError] = useState('')
	const [message, setMessage] = useState('')
	const [copied, setCopied] = useState(false)
	const active = useRef(false)
	const pending = useRef(false)
	const generation = useRef(0)
	const id = useId()

	async function check(operation: 'read' | 'save') {
		if (!active.current || pending.current) return
		pending.current = true
		const request = ++generation.current
		const current = () => active.current && generation.current === request
		setBusy(operation); setError(''); setMessage('')
		try {
			const next = await (operation === 'save' ? saveShareConnection(token) : shareConnectionStatus())
			if (!current()) return
			setConnection(next)
			if (operation === 'save') { setToken(''); setMessage('连接配置已保存，下次自动复用。') }
			if (!next.hasToken || !next.connected) { setAccounts({}); return }
			// The bridge handles requests in order; one account failure must not hide the others.
			for (const platform of SHARE_PLATFORMS) {
				try {
					const account = await checkPlatformAccount(platform.id)
					if (!current()) return
					setAccounts((value) => ({ ...value, [platform.id]: { account } }))
				} catch (reason) {
					if (!current()) return
					setAccounts((value) => ({ ...value, [platform.id]: { error: platformShareError(reason).message } }))
				}
			}
		} catch (reason) {
			if (current()) setError(platformShareError(reason).message)
		} finally {
			if (current()) { pending.current = false; setBusy(null) }
		}
	}

	useEffect(() => {
		active.current = true
		void check('read')
		return () => { active.current = false; pending.current = false; generation.current += 1 }
	}, [])

	async function external(url: string) {
		try { await openUrl(url) } catch { if (active.current) setError('无法打开浏览器，请手动打开平台页面。') }
	}
	async function copyAddress() {
		if (!connection) return
		try { await writeText(connection.serverUrl); if (active.current) setCopied(true) }
		catch { if (active.current) setError('复制连接地址失败，请重试。') }
	}

	const connected = connection?.hasToken && connection.connected
	return <div className="space-y-5">
		<p className="px-1 text-xs leading-relaxed text-muted-foreground">连接 Chrome / Edge 中的 Wechatsync 同步助手，将阅读稿一次保存到 CSDN、知乎、掘金草稿，再到各平台手动发布。</p>
		<SettingsGroup title="浏览器扩展连接" description="只需配置一次，后续转发自动复用。">
			<div aria-busy={busy !== null} className="space-y-4 px-4 py-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
						{busy ? <><Spinner className="h-3.5 w-3.5" />{busy === 'save' ? '正在保存并检查连接…' : '正在检查连接…'}</>
							: connected ? <><Check className="h-3.5 w-3.5 text-emerald-600" />浏览器扩展已连接</>
								: connection?.hasToken ? 'Token 已保存 · 等待浏览器连接' : '尚未配置连接'}
					</p>
					<Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy !== null} onClick={() => void check('read')}><RefreshCw className="h-3 w-3" />检查连接</Button>
				</div>
				<ol className="list-decimal space-y-2 pl-4 text-xs leading-relaxed text-muted-foreground">
					<li>在 Chrome / Edge 安装 <button type="button" className="text-foreground underline underline-offset-2" onClick={() => void external(WECHATSYNC_INSTALL_URL)}>Wechatsync 同步助手<ExternalLink className="ml-1 inline h-3 w-3" /></button>。</li>
					<li>打开扩展设置中的“同步桥接 / CLI / MCP 连接”，启用连接，并将服务器地址设为下方地址。</li>
					<li>将扩展生成的 Token 粘贴到这里保存，保持浏览器开启，并登录需要转发的平台。</li>
				</ol>
				<div className="space-y-1.5">
					<label htmlFor={`${id}-address`} className="text-xs">扩展服务器地址</label>
					<div className="flex items-center gap-2">
						<Input id={`${id}-address`} readOnly value={connection?.serverUrl ?? ''} placeholder="读取连接地址后显示" className="h-9 min-w-0 font-mono text-xs" />
						<Button type="button" size="icon" variant="outline" className="h-9 w-9 shrink-0" disabled={!connection} aria-label="复制扩展服务器地址" onClick={() => void copyAddress()}>{copied ? <Check className="h-3.5 w-3.5" /> : <Clipboard className="h-3.5 w-3.5" />}</Button>
					</div>
				</div>
				<form onSubmit={(event) => { event.preventDefault(); void check('save') }} className="space-y-2">
					<label htmlFor={`${id}-token`} className="text-xs">扩展 Token</label>
					<Input id={`${id}-token`} type="password" autoComplete="off" spellCheck={false} disabled={busy !== null} value={token}
						placeholder={connection?.hasToken ? 'Token 已保存，留空保留' : '粘贴扩展生成的 Token'} onChange={(event) => setToken(event.target.value)} />
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p className="text-xs text-muted-foreground">{connection?.hasToken ? '已保存 Token；填写新值并保存可替换。' : 'Token 由扩展生成，无需填写平台密码或 Cookie。'}</p>
						<Button type="submit" variant="outline" size="sm" disabled={busy !== null || (!token.trim() && !connection?.hasToken)}>保存连接</Button>
					</div>
				</form>
				{message && <p className="text-xs text-emerald-700 dark:text-emerald-400">{message}</p>}
				{error && <p role="alert" className="text-xs leading-relaxed text-destructive">{error}</p>}
			</div>
			<SettingsNote>连接地址和 Token 只保存在本机，重新打开页面或重启 Sonatario 后会继续使用。账号登录态由浏览器管理，不会写入文稿或软件安装包。</SettingsNote>
		</SettingsGroup>
		<SettingsGroup title="平台账号" description="使用同一个浏览器中的登录状态。">
			{SHARE_PLATFORMS.map((platform) => {
				const state = accounts[platform.id]
				return <section key={platform.id} aria-label={`${platform.name}账号`} className="flex items-center justify-between gap-3 px-4 py-3">
					<div className="flex min-w-0 items-center gap-3">
						<SharePlatformIcon platform={platform.id} className="h-5 w-5" />
						<div className="min-w-0"><p className="text-sm font-medium">{platform.name}</p>
							<p className={`mt-0.5 break-words text-xs ${state?.error ? 'text-destructive' : 'text-muted-foreground'}`}>
								{state?.error ?? (state?.account ? state.account.authenticated ? `已登录${state.account.username ? ` · ${state.account.username}` : ''}` : '未登录，请在浏览器登录'
									: connected ? '尚未检查' : '请先连接浏览器扩展')}
							</p>
						</div>
					</div>
					<Button type="button" variant="ghost" size="sm" className="shrink-0 text-xs" onClick={() => void external(platform.homepage)} aria-label={`打开${platform.name}`}>打开平台<ExternalLink className="h-3 w-3" /></Button>
				</section>
			})}
			<SettingsNote>转发前可选择一个或多个平台。Sonatario 仅发送所选阅读稿的标题和正文到这些平台，不发送音视频文件、云端识别密钥或存储凭据。</SettingsNote>
		</SettingsGroup>
	</div>
}
