import { useCallback, useEffect, useRef, useState } from 'react'
import { Bookmark, Check, ExternalLink, RefreshCw, ScanLine } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { ensureMediaDownloader } from '~/lib/media-download'
import { Button } from '~/components/ui/button'
import { FAVORITES_LABELS, favoritesApi, favoritesError, notifyFavoritesChanged, type FavoriteFolder, type FavoritesAuth, type FavoritesPlatform } from '~/lib/favorites'
import type { BilibiliAuthStatus } from '~/lib/media-auth'
import { MediaAuthSection } from './media-auth'

const DOUYIN_CLI_TERMS = 'https://lf3-cdn-tos.draftstatic.com/obj/ies-hotsoon-draft/microapp/86028a46-aa98-44d8-96eb-7b6add11cbe9.html'

export function FavoritesSection({ platform }: { platform: FavoritesPlatform }) {
	return platform === 'bilibili' ? <BilibiliFavorites /> : <FavoritesControls platform={platform} />
}

function BilibiliFavorites() {
	const [accountKey, setAccountKey] = useState<string | null>(null)
	const [error, setError] = useState('')
	const revision = useRef(0)
	const refreshAccount = useCallback(async (status: BilibiliAuthStatus, credentialsChanged: boolean) => {
		const request = ++revision.current
		setError('')
		if (credentialsChanged || status.state !== 'ready') setAccountKey(null)
		if (status.state !== 'ready') return
		try {
			const accounts = await favoritesApi.status()
			const account = accounts.find((entry) => entry.platform === 'bilibili')
			if (request === revision.current) {
				setAccountKey(account?.connected ? account.accountKey ?? null : null)
				if (!account?.accountKey) setError('当前登录态无法读取 B 站收藏夹，请重新扫码登录。')
			}
		} catch (cause) {
			if (request === revision.current) { setAccountKey(null); setError(favoritesError(cause)) }
		}
	}, [])
	return <div className="space-y-5">
		<MediaAuthSection onStatusChange={refreshAccount} />
		{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		<FavoritesControls key={accountKey} platform="bilibili" bilibiliAccountKey={accountKey} />
	</div>
}

function FavoritesControls({ platform, bilibiliAccountKey }: { platform: FavoritesPlatform; bilibiliAccountKey?: string | null }) {
	const [auth, setAuth] = useState<FavoritesAuth[]>([])
	const [folders, setFolders] = useState<FavoriteFolder[]>([])
	const [selected, setSelected] = useState<string[]>([])
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState('')
	const [notice, setNotice] = useState('')
	const [loginOpen, setLoginOpen] = useState(false)
	const [qrImageDataUrl, setQrImageDataUrl] = useState('')
	const lock = useRef(false)
	const isBilibili = platform === 'bilibili'
	const isDouyin = platform === 'douyin'
	const connected = isBilibili ? Boolean(bilibiliAccountKey) : auth.find((entry) => entry.platform === platform)?.connected
	async function run(work: () => Promise<void>) {
		if (lock.current) return
		lock.current = true; setBusy(true); setError(''); setNotice('')
		try { await work() } catch (cause) { setError(favoritesError(cause)) }
		finally { lock.current = false; setBusy(false) }
	}
	async function reload() { setAuth(await favoritesApi.status()); notifyFavoritesChanged() }
	useEffect(() => { if (!isBilibili) void run(async () => setAuth(await favoritesApi.status())) }, [isBilibili])
	async function loadFolders() {
		if (platform === 'youtube') await ensureMediaDownloader(new AbortController().signal)
		const [next, catalog] = await Promise.all([favoritesApi.folders(platform), favoritesApi.catalog()])
		setFolders(next)
		setSelected(catalog.sources.filter((source) => source.platform === platform && source.enabled && (!isBilibili || source.accountKey === bilibiliAccountKey)).map((source) => source.folder.id))
		if (!next.length) setNotice('没有找到收藏夹或播放列表。可先在平台创建，再刷新。')
	}
	async function login() {
		await run(async () => {
			setLoginOpen(false)
			setQrImageDataUrl('')
			const challenge = await favoritesApi.startLogin(platform)
			if (isDouyin) {
				if (challenge?.connected === true) {
					await didConnect()
					return
				}
				if (challenge?.connected !== false || !challenge.qrImageDataUrl?.startsWith('data:image/png;base64,')) throw new Error('未收到抖音授权二维码，请重新获取。')
				setQrImageDataUrl(challenge.qrImageDataUrl)
			}
			setLoginOpen(true)
		})
	}
	async function didConnect() {
		setLoginOpen(false); setQrImageDataUrl(''); setFolders([]); setSelected([])
		await reload()
		setNotice(isDouyin ? '抖音已授权。读取收藏夹并保存检查范围后，即可同步收藏。' : '登录态已保存，请读取收藏夹验证。')
	}
	async function finishLogin() {
		await run(async () => {
			const status = await favoritesApi.finishLogin(platform)
			if (isDouyin && !status.connected) throw new Error('尚未确认抖音授权，请在手机上确认后重试。')
			await didConnect()
		})
	}
	async function disconnect() {
		await run(async () => {
			await favoritesApi.disconnect(platform)
			setLoginOpen(false); setQrImageDataUrl(''); setFolders([]); setSelected([])
			await reload()
		})
	}
	return <div className="space-y-5">
		{!isBilibili && <p className="text-xs leading-relaxed text-muted-foreground">连接自己的账号，选择收藏夹。启动时检查新增内容，可在“我的收藏”中查看。</p>}
		{!isBilibili && <section className="space-y-4 rounded-2xl border p-4" aria-busy={busy}>
			<div className="flex items-center justify-between gap-3"><h3 className="text-sm font-medium">{FAVORITES_LABELS[platform]} 账号</h3><span className="text-xs text-muted-foreground">{connected ? (isDouyin ? '已连接 · 同步时验证' : '登录态已保存 · 同步时验证') : '未连接'}</span></div>
			{isDouyin && <p className="text-xs leading-relaxed text-muted-foreground">用抖音 App 扫码授权，即可读取本账号的收藏清单。之前使用 Cookie 连接的账号需要重新扫码。</p>}
			{platform === 'youtube' && <p className="text-xs leading-relaxed text-muted-foreground">读取自建播放列表和“稍后观看”。登录在独立窗口完成，使用软件内置的 yt-dlp 读取清单。</p>}
			{isDouyin ? (
				<>
					{qrImageDataUrl && <div className="space-y-2" role="group" aria-label="抖音扫码授权">
						<img src={qrImageDataUrl} width={200} height={200} className="rounded-lg bg-white p-2" alt="抖音授权二维码" />
						<p className="text-xs text-muted-foreground">使用前请阅读<button type="button" className="mx-1 text-primary underline underline-offset-4" onClick={() => void run(() => openUrl(DOUYIN_CLI_TERMS))}>抖音 CLI 使用说明</button>并了解相关风险。</p>
						<p className="text-xs text-muted-foreground">请用抖音 App 扫码并在手机上确认，然后点击“检查授权”。</p>
					</div>}
					<div className="flex flex-wrap gap-2">
						{qrImageDataUrl && <Button size="sm" disabled={busy} onClick={() => void finishLogin()}><Check />检查授权</Button>}
						<Button size="sm" variant={qrImageDataUrl ? 'outline' : 'default'} disabled={busy} onClick={() => void login()}><ScanLine />{qrImageDataUrl ? '重新获取二维码' : connected ? '重新授权抖音' : '扫码授权抖音'}</Button>
						{connected && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void disconnect()}>断开连接</Button>}
					</div>
				</>
			) : (
				<>
					<div className="flex flex-wrap gap-2">
						<Button size="sm" disabled={busy} onClick={() => void login()}><ExternalLink className="me-1.5 h-3.5 w-3.5" />{connected ? '重新连接' : '打开登录窗口'}</Button>
						{loginOpen && <Button size="sm" disabled={busy} onClick={() => void finishLogin()}><Check className="me-1.5 h-3.5 w-3.5" />我已登录，保存连接</Button>}
						<Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => { const result = await favoritesApi.importCookies(platform); if (result) { setFolders([]); setSelected([]); await reload(); setNotice('登录态已导入，请读取收藏夹验证。') } })}>导入 Cookie 文件</Button>
						{connected && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void disconnect()}>断开连接</Button>}
					</div>
					{loginOpen && <p className="text-xs text-muted-foreground">在独立窗口完成登录后，点击“我已登录，保存连接”。</p>}
				</>
			)}
		</section>}
		<section className="space-y-3 rounded-2xl border p-4">
			<div className="flex items-center justify-between"><h3 className="flex items-center gap-2 text-sm font-medium"><Bookmark className="h-4 w-4" />检查范围</h3><Button size="sm" variant="ghost" disabled={busy || !connected} onClick={() => void run(loadFolders)}><RefreshCw className={`me-1.5 h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />读取收藏夹</Button></div>
			<p className="text-xs text-muted-foreground">首次同步建立清单；后续新增视频会在“我的收藏”提醒。三个平台合计最多选择 20 个来源。</p>
			<div className="max-h-60 space-y-1 overflow-y-auto">
				{folders.map((folder) => <label key={folder.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-muted/50">
					<input type="checkbox" checked={selected.includes(folder.id)} disabled={busy || !selected.includes(folder.id) && selected.length >= 20} onChange={(event) => setSelected((previous) => event.target.checked ? [...previous, folder.id] : previous.filter((id) => id !== folder.id))} />
					<span className="min-w-0 flex-1 truncate text-sm">{folder.title}</span>{folder.count != null && <span className="text-xs text-muted-foreground">{folder.count} 条</span>}
				</label>)}
			</div>
			{folders.length > 0 && <Button size="sm" disabled={busy || !connected} onClick={() => void run(async () => { await favoritesApi.selectSources(platform, selected, bilibiliAccountKey ?? undefined); notifyFavoritesChanged(); setNotice('检查范围已保存。到“我的收藏”同步即可查看。') })}>保存检查范围</Button>}
		</section>
		{error && <p role="alert" className="rounded-xl bg-destructive/5 p-3 text-xs leading-relaxed text-destructive">{error}</p>}
		{notice && <p role="status" className="text-xs leading-relaxed text-muted-foreground">{notice}</p>}
		{!isBilibili && <p className="text-xs leading-relaxed text-muted-foreground">{isDouyin ? '抖音收藏目前仅同步清单。需要转录时，可导入已保存到本机的音视频。' : '登录态仅保存在本机，读取时只发送给对应平台。同步仅获取清单；下载和转录沿用现有设置。'}</p>}
	</div>
}
