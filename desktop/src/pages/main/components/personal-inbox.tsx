import { Archive, ArrowRight, Check, FileText, Inbox, Mic, NotebookPen, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { NOTE_TEXT_LIMIT } from '~/lib/notes'
import { usePersonalWorkspace } from '~/providers/personal-workspace'
import { captureDraft, updateCaptureDraft, useCaptureDraft } from './personal-editor-state'

function dateLabel(date: string) {
	return new Date(date).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
}

/** Capture first; deciding where the thought belongs can happen later. */
export default function PersonalInbox({ onRecord }: { onRecord: () => void }) {
	const workspace = usePersonalWorkspace()
	const draft = useCaptureDraft()
	const [query, setQuery] = useState('')
	const [visible, setVisible] = useState(50)
	const [organizing, setOrganizing] = useState<string[]>([])
	const [itemError, setItemError] = useState('')
	const pending = useRef(new Set<string>())
	const mounted = useRef(true)
	useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
	const tooLarge = useMemo(() => new TextEncoder().encode(draft.text).length > NOTE_TEXT_LIMIT, [draft.text])
	const notes = useMemo(() => workspace.data.notes.filter((note) => note.state === 'inbox')
		.sort((left, right) => right.document.createdAt.localeCompare(left.document.createdAt)), [workspace.data.notes])
	const filtered = useMemo(() => {
		const needle = query.trim().toLocaleLowerCase()
		return needle ? notes.filter((note) => `${note.title}\n${note.document.text}`.toLocaleLowerCase().includes(needle)) : notes
	}, [notes, query])
	const blocked = workspace.loading || Boolean(workspace.error)

	async function save(state: 'inbox' | 'organized') {
		const current = captureDraft()
		if (current.pending || !current.text.trim() || tooLarge || blocked) return
		updateCaptureDraft({ pending: true, error: '', saved: '' })
		try {
			const note = await workspace.createNote({ text: current.text, state })
			// A navigation or future input method may update the draft while the write is running.
			updateCaptureDraft(captureDraft().text === current.text
				? { text: '', saved: state === 'inbox' ? '已保存到本机收件箱' : '已保存为本机笔记' }
				: { saved: '上一条记录已保存到本机' })
			if (state === 'organized' && mounted.current) workspace.openNote(note.id)
		} catch {
			updateCaptureDraft({ error: '记录尚未保存到本机，输入已保留，请重试。' })
		} finally { updateCaptureDraft({ pending: false }) }
	}

	async function organize(id: string) {
		if (pending.current.has(id) || blocked) return
		pending.current.add(id); setOrganizing([...pending.current]); setItemError('')
		try { await workspace.organizeNote(id) }
		catch { setItemError('暂时无法整理这条记录，原内容仍在收件箱中，请重试。') }
		finally { pending.current.delete(id); setOrganizing([...pending.current]) }
	}

	return <section aria-label="收件箱" className="flex h-full min-h-0 flex-col bg-background">
		<header className="flex shrink-0 items-center gap-3 border-b border-border px-6 py-4">
			<Inbox className="h-5 w-5 text-primary" /><h1 className="flex-1 text-lg font-semibold">收件箱</h1>
			<Button variant="ghost" size="sm" disabled={workspace.loading} onClick={() => void workspace.reload()}><RefreshCw className={`h-3.5 w-3.5 ${workspace.loading ? 'animate-spin' : ''}`} />刷新</Button>
		</header>
		<div className="min-h-0 flex-1 overflow-y-auto">
			<div className="mx-auto w-full max-w-4xl space-y-7 px-6 py-7 lg:px-9">
				<div className="space-y-1.5"><h2 className="text-xl font-semibold tracking-tight">先记下来，再慢慢想清楚。</h2><p className="text-sm leading-6 text-muted-foreground">一个念头、一段语音，或还没想完的事，都可以留在这里。</p></div>
				{workspace.error && <div role="alert" className="rounded-xl bg-destructive/5 p-4 text-sm text-destructive"><p>{workspace.error}</p><p className="mt-1 text-xs">本机内容读取成功后才能保存。你的输入会继续保留。</p><Button variant="outline" size="sm" className="mt-3" onClick={() => void workspace.reload()}>重试读取个人空间</Button></div>}
				<div className="overflow-hidden rounded-2xl border border-border/80 bg-card shadow-xs focus-within:border-primary/40">
					<textarea aria-label="快速记录" value={draft.text} disabled={draft.pending} spellCheck={false}
						onChange={(event) => updateCaptureDraft({ text: event.target.value, error: '', saved: '' })}
						placeholder="刚想到什么？一句话也可以。" className="min-h-36 w-full resize-y select-text bg-transparent px-5 pt-5 pb-3 text-sm leading-7 outline-none placeholder:text-muted-foreground/60" />
					<div className="flex flex-wrap items-center gap-2 px-4 pb-4">
						<Button variant="ghost" size="sm" disabled={draft.pending} onClick={onRecord}><Mic className="h-4 w-4" />语音记录</Button>
						<div className="ms-auto flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={blocked || draft.pending || !draft.text.trim() || tooLarge} onClick={() => void save('organized')}><NotebookPen className="h-3.5 w-3.5" />保存为笔记</Button>
							<Button size="sm" disabled={blocked || draft.pending || !draft.text.trim() || tooLarge} onClick={() => void save('inbox')}>{draft.pending ? <Spinner className="h-3.5 w-3.5" /> : <ArrowRight className="h-3.5 w-3.5" />}保存到收件箱</Button></div>
					</div>
				</div>
				<div className="-mt-4 space-y-2 text-xs"><p className="text-muted-foreground">文字仅保存在本机；语音记录沿用当前录音与识别引擎。</p>
					{tooLarge && <p role="alert" className="text-destructive">记录正文不能超过 2 MiB，请缩短后保存。</p>}
					{draft.error && <p role="alert" className="text-destructive">{draft.error}</p>}
					{draft.pending && <p role="status" className="text-muted-foreground">正在保存到本机…</p>}
					{draft.saved && <p role="status" className="flex items-center gap-1 text-primary"><Check className="h-3.5 w-3.5" />{draft.saved}</p>}
				</div>
				<div className="space-y-4">
					<div className="flex flex-wrap items-center gap-3"><h2 className="flex-1 text-sm font-medium">待整理 <span className="ms-1 font-normal text-muted-foreground">{notes.length}</span></h2><input aria-label="搜索收件箱" placeholder="搜索待整理的记录" value={query} onChange={(event) => { setQuery(event.target.value); setVisible(50) }} className="h-9 w-56 max-w-full select-text rounded-xl border border-border bg-background px-3 text-xs outline-none focus:border-primary/40" /></div>
					{workspace.loading && <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><Spinner className="h-3.5 w-3.5" />正在读取本机记录…</p>}
					{itemError && <p role="alert" className="text-xs text-destructive">{itemError}</p>}
					{!workspace.loading && !workspace.error && !filtered.length && <div className="rounded-2xl border border-dashed border-border/80 px-6 py-10 text-center"><Inbox className="mx-auto mb-3 h-6 w-6 text-muted-foreground/45" /><p className="text-sm text-muted-foreground">{query.trim() ? '没有找到这条记录，试试其他关键词。' : '收件箱很清爽。随手写下的想法，会先留在这里。'}</p></div>}
					<div className="space-y-3">{filtered.slice(0, visible).map((note) => <article key={note.id} className="rounded-2xl border border-border/75 bg-card p-4 transition-colors hover:border-primary/30">
						<button type="button" onClick={() => workspace.openNote(note.id)} className="block w-full cursor-pointer space-y-2 text-start focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-primary"><h3 className="line-clamp-2 text-sm leading-6 font-medium">{note.title}</h3><p className="line-clamp-3 select-none break-words text-xs leading-6 text-muted-foreground">{note.document.text || '语音已保留，可以打开来源文稿后继续整理。'}</p></button>
						<div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground"><span className="inline-flex items-center gap-1 rounded-full bg-muted/60 px-2 py-1">{note.origin === 'recording' ? <Mic className="h-3 w-3" /> : <FileText className="h-3 w-3" />}{note.origin === 'recording' ? '语音记录' : '文字记录'}</span><time dateTime={note.document.createdAt}>{dateLabel(note.document.createdAt)}</time><Button variant="ghost" size="sm" className="ms-auto h-7 text-xs" disabled={blocked || organizing.includes(note.id)} onClick={() => void organize(note.id)}>{organizing.includes(note.id) ? <Spinner className="h-3 w-3" /> : <Archive className="h-3 w-3" />}整理为笔记</Button></div>
					</article>)}</div>
					{filtered.length > visible && <Button variant="outline" size="sm" className="w-full" onClick={() => setVisible((value) => value + 50)}>继续显示 · {visible} / {filtered.length} 条</Button>}
				</div>
			</div>
		</div>
	</section>
}
