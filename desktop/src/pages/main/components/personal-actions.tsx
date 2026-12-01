import { Check, CircleCheck, FileText, ListTodo, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import type { ActionTask, TaskSource } from '~/lib/personal-workspace'
import { ACTION_TEXT_LIMIT } from '~/lib/personal-workspace'
import { cn } from '~/lib/style'
import { usePersonalWorkspace } from '~/providers/personal-workspace'

const drafts = new Map<string, string>()
const saves = new Set<string>()
const listeners = new Set<() => void>()

/** Keep explicitly typed actions while switching pages; saving is always deliberate. */
export function actionDraft(key: string): string { return drafts.get(key) ?? '' }
export function setActionDraft(key: string, text: string) {
	if (text) drafts.set(key, text)
	else drafts.delete(key)
	for (const listener of listeners) listener()
}
export function subscribeActionDrafts(listener: () => void): () => void {
	listeners.add(listener)
	return () => { listeners.delete(listener) }
}
export function hasUnsavedActionDrafts(): boolean { return drafts.size > 0 }
export function actionDraftSaving(key: string): boolean { return saves.has(key) }
export function beginActionSave(key: string): boolean {
	if (saves.has(key)) return false
	saves.add(key)
	for (const listener of listeners) listener()
	return true
}
export function finishActionSave(key: string) {
	saves.delete(key)
	for (const listener of listeners) listener()
}
export function actionSourceKey(source: TaskSource): string {
	return source.kind === 'note' ? `note:${source.id}` : `transcript:${source.path}`
}

export default function PersonalActions({ onOpenTranscript }: { onOpenTranscript: (path: string) => Promise<void> }) {
	const workspace = usePersonalWorkspace()
	const text = useSyncExternalStore(subscribeActionDrafts, () => actionDraft('actions'))
	const [filter, setFilter] = useState<'open' | 'done' | 'all'>('open')
	const saving = useSyncExternalStore(subscribeActionDrafts, () => actionDraftSaving('actions'))
	const [error, setError] = useState('')
	const [notice, setNotice] = useState('')
	const pending = useSyncExternalStore(subscribeActionDrafts, () => workspace.data.tasks.filter((task) => actionDraftSaving(`toggle:${task.id}`)).map((task) => task.id).join('\0'))
	const pendingIds = new Set(pending.split('\0'))
	const mounted = useRef(true)
	useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
	const length = [...text].length
	const blocked = workspace.loading || Boolean(workspace.error)
	const open = workspace.data.tasks.filter((task) => task.status === 'open').length
	const completed = workspace.data.tasks.length - open
	const visible = useMemo(() => workspace.data.tasks.filter((task) => filter === 'all' || task.status === filter)
		.sort((left, right) => (filter === 'all' ? Number(left.status === 'done') - Number(right.status === 'done') : 0)
			|| right.createdAt.localeCompare(left.createdAt)), [workspace.data.tasks, filter])

	async function create() {
		if (blocked || !text.trim() || length > ACTION_TEXT_LIMIT || !beginActionSave('actions')) return
		setError(''); setNotice('')
		const submitted = text
		try {
			await workspace.createTask(submitted.replace(/\s+/gu, ' ').trim())
			if (actionDraft('actions') === submitted) setActionDraft('actions', '')
			if (mounted.current) { setNotice('待办已保存到本机。'); setFilter('open') }
		} catch {
			if (mounted.current) setError('待办未保存，输入已保留。请重试。')
		} finally {
			finishActionSave('actions')
		}
	}

	async function toggle(task: ActionTask) {
		if (blocked || !beginActionSave(`toggle:${task.id}`)) return
		setError(''); setNotice('')
		try {
			await workspace.toggleTask(task.id)
			if (mounted.current) setNotice(task.status === 'done' ? '待办已重新打开。' : '待办已完成。')
		} catch {
			if (mounted.current) setError('状态未能保存，待办保持原样。请重试。')
		} finally {
			finishActionSave(`toggle:${task.id}`)
		}
	}

	async function openSource(source: TaskSource) {
		setError('')
		if (source.kind === 'note') {
			if (!workspace.data.notes.some((note) => note.id === source.id)) {
				setError('关联笔记暂时找不到，待办仍已保留。')
				return
			}
			workspace.openNote(source.id)
			return
		}
		try { await onOpenTranscript(source.path) }
		catch { if (mounted.current) setError('关联文稿暂时无法打开，请检查原文件是否已移动。待办仍已保留。') }
	}

	function sourceTitle(source: TaskSource) {
		return source.kind === 'note' ? workspace.data.notes.find((note) => note.id === source.id)?.title ?? '关联笔记' : source.title
	}

	return <section aria-label="行动" className="flex h-full min-h-0 flex-col bg-background">
		<header className="flex shrink-0 items-center gap-3 border-b border-border px-6 py-4">
			<ListTodo aria-hidden className="h-5 w-5 text-primary" />
			<h1 className="flex-1 text-lg font-semibold">行动</h1>
			<span className="text-xs text-muted-foreground">{open} 项待完成</span>
		</header>
		<div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
			<div className="mx-auto max-w-3xl space-y-6">
				<p className="text-sm leading-relaxed text-muted-foreground">把值得做的事留下来。可以独立记录，也可以从一篇笔记里添加待办。</p>
				{workspace.error && <div role="alert" className="space-y-2 rounded-2xl border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
					<p>行动数据暂时无法读取，已暂停保存以保护原文件。</p>
					<Button type="button" variant="outline" size="sm" disabled={workspace.loading} onClick={() => void workspace.reload().catch(() => undefined)}><RefreshCw aria-hidden />重新加载</Button>
				</div>}
				<form onSubmit={(event) => { event.preventDefault(); void create() }} className="rounded-2xl border border-border bg-card p-4">
					<label htmlFor="personal-action-text" className="text-sm font-medium">添加待办</label>
					<textarea id="personal-action-text" value={text} disabled={saving || blocked} onChange={(event) => { setActionDraft('actions', event.target.value); setError(''); setNotice('') }}
						placeholder="下一步，你想做什么？" rows={2} className="mt-3 w-full resize-y select-text bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted-foreground/60 disabled:opacity-60" />
					<div className="mt-3 flex items-center gap-3">
						<span className={cn('me-auto text-xs text-muted-foreground', length > ACTION_TEXT_LIMIT && 'text-destructive')}>{length > ACTION_TEXT_LIMIT ? '待办不能超过 2000 字' : `${length} / ${ACTION_TEXT_LIMIT} 字`}</span>
						<Button type="submit" size="sm" className="rounded-full" disabled={saving || blocked || !text.trim() || length > ACTION_TEXT_LIMIT}>{saving ? <Spinner className="h-3.5 w-3.5" /> : <Plus aria-hidden className="h-3.5 w-3.5" />}{saving ? '正在保存…' : '保存待办'}</Button>
					</div>
				</form>
				{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
				{notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
				<div role="group" aria-label="筛选待办" className="flex flex-wrap gap-1 rounded-xl bg-muted/40 p-1">
					{([['open', '待完成', open], ['done', '已完成', completed], ['all', '全部', workspace.data.tasks.length]] as const).map(([value, label, count]) => <Button key={value} type="button" size="sm" variant={filter === value ? 'outline' : 'ghost'} aria-pressed={filter === value} onClick={() => setFilter(value)} className="flex-1 rounded-lg text-xs">{label}<span className="text-muted-foreground">{count}</span></Button>)}
				</div>
				{workspace.loading && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner className="h-4 w-4" />正在读取本地待办…</p>}
				{!workspace.loading && !workspace.error && visible.length === 0 && <div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border text-center"><CircleCheck aria-hidden className="h-7 w-7 text-muted-foreground/50" /><p className="text-sm text-muted-foreground">{filter === 'done' ? '完成的待办会留在这里。' : filter === 'open' && completed > 0 ? '当前待办都已完成。' : '还没有待办，从一件小事开始。'}</p></div>}
				<ul className="space-y-2">{visible.map((task) => <li key={task.id} className="flex items-start gap-3 rounded-2xl border border-border/75 bg-card p-4">
					<button type="button" role="checkbox" aria-checked={task.status === 'done'} aria-label={`${task.status === 'done' ? '重新打开' : '完成'}待办：${task.text}`}
						disabled={blocked || pendingIds.has(task.id)} onClick={() => void toggle(task)} className={cn('mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border text-primary transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default disabled:opacity-60', task.status === 'done' && 'border-primary/30 bg-primary/10')}>
						{pendingIds.has(task.id) ? <Spinner className="h-3 w-3" /> : task.status === 'done' ? <Check aria-hidden className="h-3 w-3" /> : null}
					</button>
					<div className="min-w-0 flex-1 space-y-2"><p className={cn('select-text whitespace-pre-wrap break-words text-sm leading-relaxed', task.status === 'done' && 'text-muted-foreground line-through')}>{task.text}</p>
						{task.source && <button type="button" onClick={() => void openSource(task.source!)} className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg bg-muted/50 px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" title={sourceTitle(task.source)} aria-label={`打开来源：${sourceTitle(task.source)}`}><FileText aria-hidden className="h-3 w-3 shrink-0" /><span className="truncate">{sourceTitle(task.source)}</span></button>}
					</div>
				</li>)}</ul>
			</div>
		</div>
	</section>
}
