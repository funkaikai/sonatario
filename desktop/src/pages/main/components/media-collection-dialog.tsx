import { useMemo, useState } from 'react'
import { FolderOpen, Search } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Spinner } from '~/components/ui/spinner'
import { COLLECTION_PREVIEW_LIMIT, COLLECTION_SELECTION_LIMIT } from '~/lib/media-collection'
import { openSettingsSection } from '~/lib/app'
import type { CollectionPreview } from '../hooks/use-collection-preview'
import { useSession } from '../session'

function durationLabel(seconds?: number) {
	if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return ''
	return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

export default function MediaCollectionDialog() {
	const { composer } = useSession()
	const preview = composer?.collectionPreview
	return preview ? <MediaCollectionPicker key={preview.page.id} preview={preview} /> : null
}

export function MediaCollectionPicker({ preview }: { preview: CollectionPreview }) {
	const { page, loading, error, canStart } = preview
	const [query, setQuery] = useState('')
	const [selected, setSelected] = useState<string[]>([])
	const visible = useMemo(() => page.entries.filter((entry) => entry.title.toLowerCase().includes(query.trim().toLowerCase())), [page.entries, query])
	const remaining = COLLECTION_SELECTION_LIMIT - selected.length
	const selectedDuration = page.entries.filter((entry) => selected.includes(entry.url)).reduce((sum, entry) => sum + (entry.duration ?? 0), 0)
	function toggle(url: string) {
		setSelected((current) => current.includes(url) ? current.filter((entry) => entry !== url)
			: current.length < COLLECTION_SELECTION_LIMIT ? [...current, url] : current)
	}
	function selectVisible() {
		setSelected((current) => [...new Set([...current, ...visible.map((entry) => entry.url)])].slice(0, COLLECTION_SELECTION_LIMIT))
	}
	return <Dialog open onOpenChange={(open) => { if (!open) preview.cancel() }}>
		<DialogContent className="flex max-h-[85vh] w-[calc(100vw-2rem)] max-w-2xl flex-col gap-4 overflow-hidden rounded-3xl p-6">
			<DialogHeader className="pr-7">
				<DialogTitle className="flex items-center gap-2"><FolderOpen className="h-5 w-5 text-muted-foreground" />选择合集视频</DialogTitle>
				<DialogDescription className="pt-1 leading-relaxed">{page.title} · 选中的视频会自动归入同一组，组名取自合集标题。</DialogDescription>
			</DialogHeader>
			<div className="relative">
				<Search className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-muted-foreground" />
				<input aria-label="搜索合集视频" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索视频标题"
					className="h-10 w-full select-text rounded-full border border-border bg-transparent pl-10 pr-4 text-sm outline-none focus:border-ring/50" />
			</div>
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
				<span>已加载 {page.entries.length} 条 · 单次最多 {COLLECTION_SELECTION_LIMIT} 条</span>
				<div className="flex items-center gap-3">
					<button type="button" onClick={selectVisible} disabled={!remaining || !visible.length} className="cursor-pointer hover:text-foreground disabled:cursor-default disabled:opacity-40">{visible.length > COLLECTION_SELECTION_LIMIT ? '选择前 20 条' : '全选当前列表'}</button>
					<button type="button" onClick={() => setSelected([])} disabled={!selected.length} className="cursor-pointer hover:text-foreground disabled:cursor-default disabled:opacity-40">取消全选</button>
				</div>
			</div>
			<div className="min-h-32 min-w-0 flex-1 overflow-y-auto rounded-2xl border border-border">
				{visible.length ? <ul aria-label="合集视频清单" className="divide-y divide-border/60">
					{visible.map((entry) => <li key={entry.url}>
						<label className="flex cursor-pointer items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40">
							<input type="checkbox" aria-label={`选择 ${entry.title}`} checked={selected.includes(entry.url)} disabled={!remaining && !selected.includes(entry.url)}
								onChange={() => toggle(entry.url)} className="h-4 w-4 shrink-0 accent-primary disabled:opacity-40" />
							<span className="w-7 shrink-0 text-xs tabular-nums text-muted-foreground">{entry.index}</span>
							<span className="min-w-0 flex-1 text-[13px] leading-relaxed">{entry.title}</span>
							<span className="shrink-0 text-xs tabular-nums text-muted-foreground">{durationLabel(entry.duration)}</span>
						</label>
					</li>)}
				</ul> : <p className="px-4 py-8 text-center text-sm text-muted-foreground">{query ? '没有匹配的视频' : '此合集没有可导入的视频'}</p>}
				{page.hasMore && !preview.limitReached && <div className="p-2 text-center">
					<Button type="button" variant="ghost" size="sm" className="rounded-full" disabled={loading} onClick={() => void preview.loadMore()}>
						{loading && <Spinner className="h-3.5 w-3.5" />} {loading ? '正在读取更多视频…' : '加载更多视频'}
					</Button>
				</div>}
			</div>
			{preview.limitReached && <p className="text-xs text-muted-foreground">当前预览前 {COLLECTION_PREVIEW_LIMIT} 条；后续视频可单独粘贴链接导入。</p>}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			{!canStart && <p className="text-xs text-destructive">已读取合集清单，请先选择可用的识别引擎再开始转录。</p>}
			<div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
				<p className="text-xs text-muted-foreground">已选择 {selected.length} 条{selectedDuration > 0 ? ` · 已知时长约 ${Math.ceil(selectedDuration / 60)} 分钟` : ''}</p>
				<div className="flex gap-2">
					<Button type="button" variant="outline" className="rounded-full" onClick={preview.cancel}>取消</Button>
					{canStart ? <Button type="button" className="rounded-full" disabled={!selected.length || loading} onClick={() => preview.confirm(selected)}>开始转录 {selected.length} 条</Button>
						: <Button type="button" className="rounded-full" onClick={() => { preview.cancel(); openSettingsSection('transcription') }}>选择识别引擎</Button>}
				</div>
			</div>
		</DialogContent>
	</Dialog>
}
