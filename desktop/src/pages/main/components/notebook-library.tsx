import { ArrowLeft, FileText, FolderOpen, NotebookPen, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { listTranscripts, readTranscript, TRANSCRIPTS_CHANGED_EVENT } from '~/lib/transcripts-store'
import { useNotebook } from '~/providers/notebook'
import { useSession } from '../session'
import { filterNotebook, notebookItem, type NotebookItem } from '../lib/notebook-library'
import { useOptionalPersonalWorkspace } from '~/providers/personal-workspace'
import type { PersonalNote } from '~/lib/personal-workspace'

const BATCH_SIZE = 6
const PAGE_SIZE = 100
function dateLabel(value: number) {
	return value ? new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '时间未知'
}

export default function NotebookLibrary() {
	const notebook = useNotebook()
	const personal = useOptionalPersonalWorkspace()
	const { preference, queue, startNew } = useSession()
	const [items, setItems] = useState<NotebookItem[]>([])
	const [loading, setLoading] = useState(true)
	const [failed, setFailed] = useState(0)
	const [error, setError] = useState('')
	const [revision, setRevision] = useState(0)
	const [query, setQuery] = useState('')
	const [group, setGroup] = useState('all')
	const [tag, setTag] = useState('all')
	const [sort, setSort] = useState<'updated' | 'created'>('updated')
	const [visible, setVisible] = useState(PAGE_SIZE)
	const [source, setSource] = useState<'all' | 'personal' | 'media'>('all')
	const [creating, setCreating] = useState(false)
	const generation = useRef(0)
	const loadedRoot = useRef<string | null | undefined>(undefined)

	useEffect(() => {
		const refresh = () => setRevision((value) => value + 1)
		window.addEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
		return () => window.removeEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
	}, [])
	useEffect(() => {
		const request = ++generation.current
		let active = true
		const current = () => active && request === generation.current
		const changedRoot = loadedRoot.current !== preference.projectsPath
		loadedRoot.current = preference.projectsPath
		setLoading(true); setError(''); setFailed(0)
		if (changedRoot) setItems([])
		void (async () => {
			let unavailable = false
			const entries = await listTranscripts(preference.projectsPath, () => { unavailable = true })
			if (!current()) return
			if (unavailable) { setError('无法读取笔记目录，请检查设置中的项目文件夹及访问权限。'); return }
			const loaded: NotebookItem[] = []
			let skipped = 0
			for (let offset = 0; offset < entries.length; offset += BATCH_SIZE) {
				const batch = await Promise.all(entries.slice(offset, offset + BATCH_SIZE).map(async (entry) => {
					try { const record = await readTranscript(entry.path); return record ? notebookItem(entry, record) : null }
					catch { return null }
				}))
				if (!current()) return
				for (const item of batch) { if (item) loaded.push(item); else skipped += 1 }
				if (changedRoot) setItems([...loaded])
				setFailed(skipped)
			}
			if (current()) setItems(loaded)
		})().catch(() => { if (current()) setError('笔记加载失败，请重试。原文件未被修改。') })
			.finally(() => { if (current()) setLoading(false) })
		return () => { active = false }
	}, [preference.projectsPath, revision])

	// Unsaved edits stay visible when returning to the library, rather than showing an older disk snapshot.
	const displayedItems = useMemo(() => items.map((item) => {
		const job = queue.jobs.find((candidate) => candidate.savedPath === item.entry.path)
		return job?.note ? notebookItem(item.entry, { ...item.record, note: job.note }) : item
	}), [items, queue.jobs])
	const groups = useMemo(() => [...new Map(displayedItems.flatMap((item) => item.group ? [[item.group.id, item.group] as const] : [])).values()]
		.sort((left, right) => left.title.localeCompare(right.title)), [displayedItems])
	const personalNotes = personal?.data.notes ?? []
	const tags = useMemo(() => [...new Set([...displayedItems.flatMap((item) => item.tags), ...personalNotes.flatMap((item) => item.document.tags)])].sort((left, right) => left.localeCompare(right)), [displayedItems, personalNotes])
	const filtered = useMemo(() => {
		const media = source === 'personal' ? [] : filterNotebook(displayedItems, { query, group, tag, sort }).map((item) => ({ ...item, key: item.entry.path, media: item, personal: undefined as PersonalNote | undefined }))
		const needle = query.trim().toLocaleLowerCase()
		const notes = source === 'media' || !['all', 'ungrouped'].includes(group) ? [] : personalNotes
			.filter((item) => (tag === 'all' || item.document.tags.includes(tag)) && (!needle || [item.title, item.document.text, ...item.document.tags].some((text) => text.toLocaleLowerCase().includes(needle))))
			.map((item) => ({ key: item.id, title: item.title, excerpt: item.document.text.replace(/\s+/gu, ' ').slice(0, 200), tags: item.document.tags,
				createdAt: Date.parse(item.document.createdAt), updatedAt: Date.parse(item.document.updatedAt), group: undefined,
				media: undefined as NotebookItem | undefined, personal: item }))
		return [...media, ...notes].sort((a, b) => (sort === 'created' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt) || a.key.localeCompare(b.key))
	}, [displayedItems, personalNotes, query, group, tag, sort, source])
	async function create() {
		if (!personal) { notebook.close(); startNew(); return }
		if (creating) return
		setCreating(true)
		try { const note = await personal.createNote({ text: '', title: '新笔记', state: 'organized' }); notebook.close(); personal.openNote(note.id) }
		catch { setError('独立笔记创建失败，请重试。') }
		finally { setCreating(false) }
	}
	const total = items.length + personalNotes.length
	const selectClass = 'h-9 min-w-0 rounded-xl border border-border bg-background px-3 text-xs outline-none focus:border-primary/40'

	return <section aria-label="笔记库" className="flex h-full min-h-0 flex-col bg-background">
		<header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-6 py-4">
			<div className="flex min-w-32 flex-1 items-center gap-2 whitespace-nowrap"><NotebookPen className="h-5 w-5 shrink-0 text-primary" /><h1 className="text-lg font-semibold">笔记库</h1><span className="text-xs text-muted-foreground">{total} 篇</span></div>
			{queue.selectedJob && <Button variant="ghost" size="sm" onClick={notebook.close}><ArrowLeft className="h-3.5 w-3.5" />返回文稿</Button>}
			<Button variant="ghost" size="sm" disabled={loading} onClick={() => setRevision((value) => value + 1)}><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新</Button>
			<Button size="sm" disabled={creating || Boolean(personal?.loading || personal?.error)} className="rounded-full" onClick={() => void create()}><Plus className="h-3.5 w-3.5" />新增笔记</Button>
		</header>
		<div className="shrink-0 space-y-3 border-b border-border/60 px-6 py-4">
			<p className="text-xs text-muted-foreground">保存自己的想法，也可以从音视频生成笔记。来源资料保留，笔记由你继续整理。</p>
			<div className="flex flex-wrap items-center gap-2">
				<div className="relative min-w-[180px] flex-1"><Search className="pointer-events-none absolute top-3 left-3 h-3.5 w-3.5 text-muted-foreground" /><input aria-label="搜索笔记" value={query} onChange={(event) => { setQuery(event.target.value); setVisible(PAGE_SIZE) }} placeholder="搜索标题、正文或标签" className="h-9 w-full select-text rounded-xl border border-border bg-background pr-3 pl-9 text-sm outline-none focus:border-primary/40" /></div>
				<select aria-label="笔记分组" value={group} onChange={(event) => { setGroup(event.target.value); setVisible(PAGE_SIZE) }} className={selectClass}><option value="all">全部分组</option><option value="ungrouped">未分组</option>{groups.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select>
				<select aria-label="笔记标签" value={tag} onChange={(event) => { setTag(event.target.value); setVisible(PAGE_SIZE) }} className={selectClass}><option value="all">全部标签</option>{tags.map((item) => <option key={item} value={item}>{item}</option>)}</select>
				<select aria-label="笔记排序" value={sort} onChange={(event) => { setSort(event.target.value as 'updated' | 'created'); setVisible(PAGE_SIZE) }} className={selectClass}><option value="updated">最近编辑</option><option value="created">最近创建</option></select>
				{personal && <select aria-label="笔记来源" value={source} onChange={(event) => { setSource(event.target.value as typeof source); setVisible(PAGE_SIZE) }} className={selectClass}><option value="all">全部来源</option><option value="personal">个人记录</option><option value="media">音视频笔记</option></select>}
			</div>
		</div>
		<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
			{personal?.error && <p role="alert" className="mb-4 text-sm text-destructive">{personal.error}<Button variant="ghost" size="sm" onClick={() => void personal.reload()}>重新读取个人记录</Button></p>}
			{error && <div role="alert" className="mb-4 space-y-2 rounded-xl bg-destructive/5 p-4 text-sm text-destructive"><p>{error}</p><Button variant="outline" size="sm" onClick={() => setRevision((value) => value + 1)}>重新加载笔记</Button></div>}
			{failed > 0 && <p role="status" className="mb-4 text-xs text-muted-foreground">{failed} 篇记录暂时无法读取，已保留原文件。可刷新重试。</p>}
			{loading && <p role="status" className="mb-4 flex items-center gap-2 text-xs text-muted-foreground"><Spinner className="h-3.5 w-3.5" />正在读取本地笔记…{items.length > 0 && ` 已读取 ${items.length} 篇`}</p>}
			{!loading && !error && !filtered.length && <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-center"><FileText className="h-8 w-8 text-muted-foreground/50" /><p className="text-sm text-muted-foreground">{total ? '没有符合条件的笔记，试试其他关键词或筛选。' : '写下一个想法，开始你的第一篇笔记。'}</p>{!total && <Button variant="outline" onClick={() => void create()}>创建独立笔记</Button>}</div>}
			<div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{filtered.slice(0, visible).map((item) => <button type="button" key={item.key} onClick={() => { if (item.media) void notebook.select(item.media.entry); else if (item.personal) { notebook.close(); personal?.openNote(item.personal.id) } }} className="min-w-0 cursor-pointer space-y-3 rounded-2xl border border-border/75 p-5 text-start transition-colors hover:border-primary/35 hover:bg-muted/20 focus-visible:outline-2 focus-visible:outline-primary">
				<div className="flex items-start gap-2"><FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" /><h2 className="line-clamp-2 min-w-0 text-sm leading-relaxed font-medium">{item.title}</h2></div>
				<p className="line-clamp-3 min-h-[3.75rem] break-words text-xs leading-5 text-muted-foreground">{item.excerpt || '暂无正文，可打开后编辑笔记。'}</p>
				<div className="flex flex-wrap items-center gap-1.5">{item.group && <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted/70 px-2 py-0.5 text-[11px] text-muted-foreground"><FolderOpen className="h-3 w-3 shrink-0" /><span className="truncate">{item.group.title}</span></span>}{item.tags.map((label) => <span key={label} className="rounded-md bg-primary/7 px-2 py-0.5 text-[11px] text-primary">#{label}</span>)}</div>
				<p className="text-[10px] text-muted-foreground">{item.personal ? `${item.personal.state === 'inbox' ? '收件箱' : '个人笔记'} · ` : '音视频笔记 · '}编辑于 {dateLabel(item.updatedAt)}</p>
			</button>)}</div>
			{filtered.length > visible && <div className="mt-5 text-center"><Button variant="outline" className="rounded-full" onClick={() => setVisible((value) => value + PAGE_SIZE)}>继续显示 · {visible} / {filtered.length} 篇</Button></div>}
		</div>
	</section>
}
