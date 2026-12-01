import { ListPlus } from 'lucide-react'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Spinner } from '~/components/ui/spinner'
import { ACTION_TEXT_LIMIT, type TaskSource } from '~/lib/personal-workspace'
import { useOptionalPersonalWorkspace } from '~/providers/personal-workspace'
import { actionDraft, actionDraftSaving, actionSourceKey, beginActionSave, finishActionSave, setActionDraft, subscribeActionDrafts } from './personal-actions'

/** A deliberate action on a note creates a linked task; source text stays untouched. */
export default function NoteTaskAction({ source }: { source: TaskSource }) {
	const workspace = useOptionalPersonalWorkspace()
	const fieldId = useId()
	const limitId = `${fieldId}-limit`
	const key = actionSourceKey(source)
	const text = useSyncExternalStore(subscribeActionDrafts, () => actionDraft(key))
	const [open, setOpen] = useState(false)
	const saving = useSyncExternalStore(subscribeActionDrafts, () => actionDraftSaving(key))
	const [error, setError] = useState('')
	const [notice, setNotice] = useState('')
	const currentKey = useRef(key)
	currentKey.current = key
	const mounted = useRef(true)
	useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
	useEffect(() => { setOpen(false); setError(''); setNotice('') }, [key])
	if (!workspace) return null
	const length = [...text].length
	const blocked = workspace.loading || Boolean(workspace.error)
	const title = source.kind === 'note' ? workspace.data.notes.find((note) => note.id === source.id)?.title ?? '当前笔记' : source.title

	async function save() {
		if (!workspace || blocked || !text.trim() || length > ACTION_TEXT_LIMIT || !beginActionSave(key)) return
		setError(''); setNotice('')
		const submitted = text
		const targetKey = key
		try {
			await workspace.createTask(submitted.replace(/\s+/gu, ' ').trim(), source)
			if (actionDraft(targetKey) === submitted) setActionDraft(targetKey, '')
			if (mounted.current && currentKey.current === targetKey) { setOpen(false); setNotice('关联待办已保存，可在“行动”中查看。') }
		} catch {
			if (mounted.current && currentKey.current === targetKey) setError('待办未保存，输入已保留。请重试。')
		} finally {
			finishActionSave(targetKey)
		}
	}

	return <>
		<Button type="button" variant="ghost" size="sm" disabled={blocked} className="rounded-full text-xs" onClick={() => { setOpen(true); setNotice('') }}><ListPlus aria-hidden className="h-3.5 w-3.5" />添加待办</Button>
		{notice && <span role="status" className="text-xs text-muted-foreground">{notice}</span>}
		<Dialog open={open} onOpenChange={(value) => { if (!actionDraftSaving(key)) setOpen(value) }}>
			<DialogContent className={`w-[calc(100vw-2rem)] max-w-lg rounded-3xl p-6 ${saving ? '[&>button]:pointer-events-none [&>button]:opacity-40' : ''}`}
				onEscapeKeyDown={(event) => { if (actionDraftSaving(key)) event.preventDefault() }} onPointerDownOutside={(event) => { if (actionDraftSaving(key)) event.preventDefault() }}>
				<DialogHeader className="pr-6"><DialogTitle>从笔记添加待办</DialogTitle><DialogDescription className="pt-1 leading-relaxed">记录你准备采取的下一步行动，保存后可回到这篇笔记。</DialogDescription></DialogHeader>
				<p className="truncate rounded-xl bg-muted/40 px-3 py-2 text-xs text-muted-foreground" title={title}>关联来源：{title}</p>
				<form onSubmit={(event) => { event.preventDefault(); void save() }} className="space-y-3">
					<label htmlFor={fieldId} className="text-sm font-medium">待办内容</label>
					<textarea id={fieldId} aria-describedby={limitId} value={text} disabled={saving || blocked} onChange={(event) => { setActionDraft(key, event.target.value); setError('') }} rows={4}
						placeholder="写下准备做的事…" className="w-full resize-y select-text rounded-xl border border-border bg-transparent p-3 text-sm leading-relaxed outline-none focus:border-primary/40 disabled:opacity-60" />
					<p id={limitId} className={`text-xs ${length > ACTION_TEXT_LIMIT ? 'text-destructive' : 'text-muted-foreground'}`}>{length > ACTION_TEXT_LIMIT ? '待办不能超过 2000 字' : `${length} / ${ACTION_TEXT_LIMIT} 字 · 仅保存到本机`}</p>
					{workspace.error && <p role="alert" className="text-xs text-destructive">个人空间暂时无法读取，请先在“行动”页重新加载。</p>}
					{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
					<div className="flex justify-end gap-2 pt-2"><Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setOpen(false)}>稍后再写</Button><Button type="submit" size="sm" className="rounded-full" disabled={saving || blocked || !text.trim() || length > ACTION_TEXT_LIMIT}>{saving && <Spinner className="h-3.5 w-3.5" />}{saving ? '正在保存…' : '保存关联待办'}</Button></div>
				</form>
			</DialogContent>
		</Dialog>
	</>
}
