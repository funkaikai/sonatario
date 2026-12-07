import { useState } from 'react'
import { Bookmark, ChevronDown, RefreshCw, Settings } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '~/components/ui/dropdown-menu'
import { openSettingsSection } from '~/lib/app'
import { FAVORITES_LABELS, FAVORITES_LIMIT, FAVORITES_PLATFORMS, FAVORITES_SETTINGS_LABELS, favoritesError, uniqueFavorites, type FavoriteItem, type FavoriteSelection, type FavoriteSource, type FavoritesPlatform } from '~/lib/favorites'
import { supportsMediaUrlTranscription } from '~/lib/media-input'
import { canTranscribe } from '~/lib/transcription-source'
import { useFavorites } from '~/providers/favorites'
import { useSession } from '../session'

function key(source: FavoriteSource, item: FavoriteItem) { return `${source.id}/${item.id}` }
const labels = { pending: '待转录', submitted: '已提交', done: '已转录', ignored: '已忽略' }
export default function FavoritesDialog() {
	const favorites = useFavorites()
	const session = useSession()
	const [sourceId, setSourceId] = useState('all')
	const [filter, setFilter] = useState('pending')
	const [visibleCount, setVisibleCount] = useState(100)
	const [selected, setSelected] = useState<Set<string>>(new Set())
	const [sending, setSending] = useState(false)
	if (!favorites) return null
	const sources = favorites.catalog.sources.filter((source) => source.enabled)
	const selectedSource = sources.find((source) => source.id === sourceId)
	const entries = sources.flatMap((source) => source.items.map((item) => ({ source, item })))
	const rows = entries.filter(({ source, item }) => (!selectedSource || source.id === selectedSource.id)
		&& (filter === 'all' || (filter === 'new' ? item.isNew && item.state === 'pending' : item.state === filter)))
	const chosen = uniqueFavorites(entries.filter(({ source, item }) => selected.has(key(source, item)) && !favorites.isActive({ sourceId: source.id, itemId: item.id })))
	const transcribable = chosen.filter(({ source }) => supportsMediaUrlTranscription(source.platform))
	const busy = sending || favorites.syncing
	function toggle(entry: FavoriteSelection, checked: boolean) {
		setSelected((previous) => { const next = new Set(previous); if (checked) next.add(key(entry.source, entry.item)); else next.delete(key(entry.source, entry.item)); return next })
	}
	async function submit() {
		if (session.inputBusy || !transcribable.length || transcribable.length > FAVORITES_LIMIT) return
		setSending(true); favorites!.setError('')
		try {
			const marked: FavoriteSelection[] = []
			try {
				for (const entry of transcribable) { await favorites!.setStates(entry.source.id, [entry.item.id], 'submitted'); marked.push(entry) }
				if (!session.composer.submitFavorites(transcribable)) throw new Error('请先选择可用模型，或等待输入准备完成。')
			} catch (cause) {
				await Promise.allSettled(marked.map(({ source, item }) => favorites!.setStates(source.id, [item.id], 'pending')))
				throw cause
			}
			setSelected(new Set()); favorites!.setOpen(false); session.resumeInput(); await favorites!.refresh()
		} catch (cause) { favorites!.setError(favoritesError(cause)) }
		finally { setSending(false) }
	}
	async function ignore() {
		setSending(true)
		try { for (const { source, item } of chosen) await favorites!.setStates(source.id, [item.id], 'ignored'); setSelected(new Set()); await favorites!.refresh() }
		catch (cause) { favorites!.setError(favoritesError(cause)) }
		finally { setSending(false) }
	}
	function openPlatformSettings(platform: FavoritesPlatform) {
		favorites!.setOpen(false)
		openSettingsSection(`favorites-${platform}`)
	}
	return <Dialog open={favorites.open} onOpenChange={favorites.setOpen}>
		<DialogContent className="flex max-h-[85vh] max-w-3xl flex-col overflow-hidden">
			<DialogHeader><DialogTitle className="flex items-center gap-2"><Bookmark className="h-5 w-5" />我的收藏</DialogTitle><DialogDescription>查看收藏夹中的视频，勾选后批量转录。每批最多 20 条，文稿按收藏夹分组。</DialogDescription></DialogHeader>
			<div className="flex flex-wrap items-center gap-2">
				<select aria-label="收藏来源" className="h-9 min-w-0 flex-1 rounded-lg border bg-background px-3 text-sm" value={selectedSource?.id ?? 'all'} onChange={(event) => { setSourceId(event.target.value); setVisibleCount(100) }}>
					<option value="all">全部收藏来源</option>{sources.map((source) => <option key={source.id} value={source.id}>{FAVORITES_LABELS[source.platform]} · {source.folder.title}</option>)}
				</select>
				<Button size="sm" variant="outline" disabled={busy || !sources.length} onClick={() => void favorites.sync(selectedSource?.id)}><RefreshCw className={`me-1.5 h-3.5 w-3.5 ${favorites.syncing ? 'animate-spin' : ''}`} />{favorites.syncing ? '同步中' : '同步收藏'}</Button>
				{selectedSource ? <Button size="sm" variant="ghost" onClick={() => openPlatformSettings(selectedSource.platform)}>
					<Settings className="me-1.5 h-3.5 w-3.5" />{FAVORITES_SETTINGS_LABELS[selectedSource.platform]}设置
				</Button> : sources.length > 0 && <DropdownMenu>
					<DropdownMenuTrigger asChild><Button size="sm" variant="ghost"><Settings className="me-1.5 h-3.5 w-3.5" />收藏设置<ChevronDown className="ms-1 h-3.5 w-3.5" /></Button></DropdownMenuTrigger>
					<DropdownMenuContent align="end">{FAVORITES_PLATFORMS.map((platform) =>
						<DropdownMenuItem key={platform} onSelect={() => openPlatformSettings(platform)}>{FAVORITES_SETTINGS_LABELS[platform]}</DropdownMenuItem>
					)}</DropdownMenuContent>
				</DropdownMenu>}
			</div>
			<div className="flex flex-wrap items-center gap-1">{[['pending', '待转录'], ['new', '新增'], ['all', '全部'], ['done', '已转录'], ['ignored', '已忽略']].map(([value, label]) => <Button key={value} size="sm" variant={filter === value ? 'secondary' : 'ghost'} className="h-7 rounded-full text-xs" onClick={() => { setFilter(value); setVisibleCount(100) }}>{label}</Button>)}<span className="ms-auto text-xs text-muted-foreground">{rows.length} 条</span></div>
			{sources.filter((source) => source.error).map((source) => <p key={source.id} role="alert" className="text-xs text-destructive">{FAVORITES_LABELS[source.platform]} · {source.folder.title}：{source.error}（保留上次清单）</p>)}
			{favorites.error && <p role="alert" className="text-xs text-destructive">{favorites.error}</p>}
			<div className="min-h-32 flex-1 overflow-y-auto rounded-xl border">
				{!sources.length ? <div className="space-y-3 px-5 py-10 text-center"><p className="text-sm text-muted-foreground">选择平台，连接你的收藏账号</p>
					<div className="flex flex-wrap justify-center gap-2">{FAVORITES_PLATFORMS.map((platform) =>
						<Button key={platform} size="sm" variant="outline" onClick={() => openPlatformSettings(platform)}>{FAVORITES_SETTINGS_LABELS[platform]}</Button>
					)}</div>
				</div>
					: !rows.length ? <p className="px-5 py-10 text-center text-sm text-muted-foreground">{sources.some((source) => !source.syncedAt) ? '点击“同步收藏”建立第一份清单。' : '当前筛选下没有视频。'}</p>
						: rows.slice(0, visibleCount).map((entry) => <label key={key(entry.source, entry.item)} className="flex cursor-pointer items-start gap-3 border-b px-4 py-3 last:border-0 hover:bg-muted/30">
							<input type="checkbox" className="mt-1" checked={selected.has(key(entry.source, entry.item))} disabled={busy || !entry.item.available || entry.item.state === 'done' || favorites.isActive({ sourceId: entry.source.id, itemId: entry.item.id }) || !selected.has(key(entry.source, entry.item)) && selected.size >= FAVORITES_LIMIT} onChange={(event) => toggle(entry, event.target.checked)} />
							<div className="min-w-0 flex-1"><p className="text-sm leading-relaxed">{entry.item.title}</p><p className="mt-1 text-xs text-muted-foreground">{FAVORITES_LABELS[entry.source.platform]} · {entry.source.folder.title}{entry.item.author ? ` · ${entry.item.author}` : ''}{entry.item.duration ? ` · ${Math.floor(entry.item.duration / 60)}:${String(Math.floor(entry.item.duration % 60)).padStart(2, '0')}` : ''}</p></div>
							<span className="mt-0.5 shrink-0 text-xs text-muted-foreground">{!entry.item.available ? '不可用' : favorites.isActive({ sourceId: entry.source.id, itemId: entry.item.id }) ? '处理中' : entry.item.state === 'pending' && !supportsMediaUrlTranscription(entry.source.platform) ? '暂不支持转录' : entry.item.isNew && entry.item.state === 'pending' ? '新增' : labels[entry.item.state]}</span>
						</label>)}
				{rows.length > visibleCount && <Button variant="ghost" className="w-full text-xs" onClick={() => setVisibleCount((value) => value + 100)}>继续显示 · 已显示 {visibleCount} / {rows.length} 条</Button>}
			</div>
			<p className="text-xs text-muted-foreground">“已提交”且不在处理中的项目可重新勾选；请先检查最近记录，避免重复转录。平台删除或不可访问的视频无法下载。</p>
			<DialogFooter className="items-center gap-2"><span className="me-auto text-xs text-muted-foreground">已选 {chosen.length} / {FAVORITES_LIMIT} 条</span><Button size="sm" variant="ghost" disabled={busy || !chosen.length} onClick={() => void ignore()}>忽略所选</Button>{!canTranscribe(session.preference) ? <Button size="sm" onClick={() => { favorites.setOpen(false); openSettingsSection('transcription') }}>选择识别引擎</Button> : <Button size="sm" disabled={busy || session.inputBusy || !transcribable.length} onClick={() => void submit()}>{sending ? '正在提交…' : `转录 ${transcribable.length} 条`}</Button>}</DialogFooter>
		</DialogContent>
	</Dialog>
}
