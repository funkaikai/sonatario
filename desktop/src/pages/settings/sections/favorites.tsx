import { useEffect, useRef, useState } from 'react'
import { Bookmark, Check, ExternalLink, RefreshCw } from 'lucide-react'
import { ensureMediaDownloader } from '~/lib/media-download'
import { Button } from '~/components/ui/button'
import { BilibiliQrDialog } from './bilibili-qr-dialog'
import { FAVORITES_LABELS, FAVORITES_PLATFORMS, favoritesApi, favoritesError, notifyFavoritesChanged, type FavoriteFolder, type FavoritesAuth, type FavoritesPlatform } from '~/lib/favorites'

export function FavoritesSection() {
	const [auth, setAuth] = useState<FavoritesAuth[]>([])
	const [platform, setPlatform] = useState<FavoritesPlatform>('bilibili')
	const [folders, setFolders] = useState<FavoriteFolder[]>([])
	const [selected, setSelected] = useState<string[]>([])
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState('')
	const [notice, setNotice] = useState('')
	const [loginOpen, setLoginOpen] = useState(false)
	const [qrOpen, setQrOpen] = useState(false)
	const lock = useRef(false)
	const connected = auth.find((entry) => entry.platform === platform)?.connected
	async function run(work: () => Promise<void>) {
		if (lock.current) return
		lock.current = true; setBusy(true); setError(''); setNotice('')
		try { await work() } catch (cause) { setError(favoritesError(cause)) }
		finally { lock.current = false; setBusy(false) }
	}
	async function reload() { setAuth(await favoritesApi.status()); notifyFavoritesChanged() }
	useEffect(() => { void run(async () => setAuth(await favoritesApi.status())) }, [])
	async function loadFolders() {
		if (platform === 'youtube') await ensureMediaDownloader(new AbortController().signal)
		const [next, catalog] = await Promise.all([favoritesApi.folders(platform), favoritesApi.catalog()])
		setFolders(next)
		setSelected(catalog.sources.filter((source) => source.platform === platform && source.enabled).map((source) => source.folder.id))
		if (!next.length) setNotice('没有找到收藏夹或播放列表。可先在平台创建，再刷新。')
	}
	function choosePlatform(next: FavoritesPlatform) {
		setPlatform(next); setFolders([]); setSelected([]); setError(''); setNotice(''); setLoginOpen(false)
	}
	async function login() {
		if (platform === 'bilibili') { setQrOpen(true); return }
		await run(async () => { await favoritesApi.startLogin(platform); setLoginOpen(true) })
	}
	return <div className="space-y-5">
		<p className="text-xs leading-relaxed text-muted-foreground">连接自己的账号，选择需要检查的收藏夹。启动时检查新增内容，由你选择后转录。</p>
		<div className="flex gap-1 rounded-xl bg-muted/50 p-1">
			{FAVORITES_PLATFORMS.map((entry) => <Button key={entry} size="sm" variant={platform === entry ? 'secondary' : 'ghost'} className="flex-1 rounded-lg" disabled={busy || qrOpen} onClick={() => choosePlatform(entry)}>{FAVORITES_LABELS[entry]}</Button>)}
		</div>
		<section className="space-y-4 rounded-2xl border p-4" aria-busy={busy}>
			<div className="flex items-center justify-between gap-3"><h3 className="text-sm font-medium">{FAVORITES_LABELS[platform]} 账号</h3><span className="text-xs text-muted-foreground">{connected ? '登录态已保存 · 同步时验证' : '未连接'}</span></div>
			{platform === 'douyin' && <p className="text-xs leading-relaxed text-muted-foreground">实验性接入：首版读取全部已收藏视频。平台要求验证或登录过期时，请回到登录窗口完成验证。</p>}
			{platform === 'youtube' && <p className="text-xs leading-relaxed text-muted-foreground">读取自建播放列表和“稍后观看”。登录在独立窗口完成，使用软件内置的 yt-dlp 读取清单。</p>}
			<div className="flex flex-wrap gap-2">
				<Button size="sm" disabled={busy} onClick={() => void login()}><ExternalLink className="me-1.5 h-3.5 w-3.5" />{connected ? '重新连接' : platform === 'bilibili' ? '扫码连接' : '打开登录窗口'}</Button>
				{loginOpen && <Button size="sm" disabled={busy} onClick={() => void run(async () => { await favoritesApi.finishLogin(platform); await reload(); setLoginOpen(false); setNotice('登录态已保存，请读取收藏夹验证。') })}><Check className="me-1.5 h-3.5 w-3.5" />我已登录，保存连接</Button>}
				<Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => { const result = await favoritesApi.importCookies(platform); if (result) { setFolders([]); setSelected([]); await reload(); setNotice('登录态已导入，请读取收藏夹验证。') } })}>导入 Cookie 文件</Button>
				{connected && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => { await favoritesApi.disconnect(platform); setFolders([]); setSelected([]); await reload() })}>断开连接</Button>}
			</div>
			{loginOpen && <p className="text-xs text-muted-foreground">在独立窗口完成登录后，点击“我已登录，保存连接”。</p>}
		</section>
		<section className="space-y-3 rounded-2xl border p-4">
			<div className="flex items-center justify-between"><h3 className="flex items-center gap-2 text-sm font-medium"><Bookmark className="h-4 w-4" />检查范围</h3><Button size="sm" variant="ghost" disabled={busy || !connected} onClick={() => void run(loadFolders)}><RefreshCw className={`me-1.5 h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />读取收藏夹</Button></div>
			<p className="text-xs text-muted-foreground">首次同步建立清单；后续新增视频会在“我的收藏”提醒。三个平台合计最多选择 20 个来源。</p>
			<div className="max-h-60 space-y-1 overflow-y-auto">
				{folders.map((folder) => <label key={folder.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-muted/50">
					<input type="checkbox" checked={selected.includes(folder.id)} disabled={busy || !selected.includes(folder.id) && selected.length >= 20} onChange={(event) => setSelected((previous) => event.target.checked ? [...previous, folder.id] : previous.filter((id) => id !== folder.id))} />
					<span className="min-w-0 flex-1 truncate text-sm">{folder.title}</span>{folder.count != null && <span className="text-xs text-muted-foreground">{folder.count} 条</span>}
				</label>)}
			</div>
			{folders.length > 0 && <Button size="sm" disabled={busy} onClick={() => void run(async () => { await favoritesApi.selectSources(platform, selected); notifyFavoritesChanged(); setNotice('检查范围已保存。到“我的收藏”同步即可查看。') })}>保存检查范围</Button>}
		</section>
		{error && <p role="alert" className="rounded-xl bg-destructive/5 p-3 text-xs leading-relaxed text-destructive">{error}</p>}
		{notice && <p role="status" className="text-xs leading-relaxed text-muted-foreground">{notice}</p>}
		<p className="text-xs leading-relaxed text-muted-foreground">登录态仅保存在本机，读取时只发送给对应平台。同步仅获取清单；下载和转录沿用现有设置。</p>
		<BilibiliQrDialog open={qrOpen} onOpenChange={setQrOpen} onAuthenticated={() => { setFolders([]); void run(reload) }} />
	</div>
}
