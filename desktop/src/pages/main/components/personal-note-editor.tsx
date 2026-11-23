import { ArrowLeft, Check, Clipboard, FileText, Mic, Pencil, Save, X } from 'lucide-react'
import { useMemo, useState, useSyncExternalStore } from 'react'
import Markdown from 'react-markdown'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Spinner } from '~/components/ui/spinner'
import { NOTE_TAG_LENGTH, NOTE_TAG_LIMIT, NOTE_TEXT_LIMIT } from '~/lib/notes'
import { usePersonalWorkspace } from '~/providers/personal-workspace'
import NoteTaskAction from './note-task-action'
import {
	beginPersonalEdit, personalDraftDirty, personalDraftSaving, personalEditorDraft, personalTags,
	setPersonalDraftSaving, setPersonalEditorDraft, subscribePersonalDrafts,
} from './personal-editor-state'

const SAFE_MARKDOWN = { img: () => null }

export default function PersonalNoteEditor({ onOpenTranscript }: { onOpenTranscript?: (path: string) => Promise<void> } = {}) {
	const workspace = usePersonalWorkspace()
	return <PersonalNoteContent key={workspace.selectedNoteId ?? ''} onOpenTranscript={onOpenTranscript} />
}

/** Key transient view state by note, while the text drafts remain outside the component. */
function PersonalNoteContent({ onOpenTranscript }: { onOpenTranscript?: (path: string) => Promise<void> }) {
	const workspace = usePersonalWorkspace()
	const note = workspace.data.notes.find((candidate) => candidate.id === workspace.selectedNoteId)
	const id = workspace.selectedNoteId ?? ''
	const draft = useSyncExternalStore(subscribePersonalDrafts, () => personalEditorDraft(id))
	const saving = useSyncExternalStore(subscribePersonalDrafts, () => personalDraftSaving(id))
	const [preview, setPreview] = useState(false)
	const [discard, setDiscard] = useState(false)
	const [status, setStatus] = useState('')
	const [sourcePending, setSourcePending] = useState(false)
	const text = draft?.text ?? note?.document.text ?? ''
	const tags = useMemo(() => draft ? personalTags(draft.tags) : note?.document.tags ?? [], [draft, note?.document.tags])
	const tooLarge = useMemo(() => new TextEncoder().encode(text).length > NOTE_TEXT_LIMIT, [text])
	const invalidTitle = Boolean(draft && (!draft.title.trim() || [...draft.title.trim()].length > 200))
	const invalidTags = tags.length > NOTE_TAG_LIMIT || tags.some((tag) => [...tag].length > NOTE_TAG_LENGTH)
	const dirty = Boolean(draft && personalDraftDirty(draft))
	const blocked = workspace.loading || Boolean(workspace.error)

	async function save() {
		const candidate = personalEditorDraft(id)
		if (!candidate || personalDraftSaving(id) || invalidTitle || invalidTags || tooLarge || blocked) return
		setPersonalDraftSaving(id, true)
		setPersonalEditorDraft(id, { ...candidate, error: '' })
		try {
			await workspace.updateNote(id, { title: candidate.title.trim(), text: candidate.text, tags: personalTags(candidate.tags) }, candidate.baseUpdatedAt)
			setPersonalEditorDraft(id, undefined)
			setStatus('笔记已保存到本机')
		} catch (error) {
			const current = personalEditorDraft(id)
			if (current) setPersonalEditorDraft(id, { ...current, error: error && typeof error === 'object' && 'code' in error && error.code === 'conflict'
				? '笔记已有更新。本次编辑已保留，请先复制你的内容，再取消编辑查看最新笔记。'
				: '笔记尚未保存到本机，编辑内容已保留，请重试。' })
		} finally { setPersonalDraftSaving(id, false) }
	}

	async function copy() {
		try { await writeText(text); setStatus('已复制当前内容') }
		catch { setStatus('复制失败，请重试。') }
	}

	async function openSource(path: string) {
		if (!onOpenTranscript || sourcePending) return
		setSourcePending(true); setStatus('')
		try { await onOpenTranscript(path) }
		catch { setStatus('暂时无法打开来源录音，笔记内容仍保留。') }
		finally { setSourcePending(false) }
	}

	function cancelEdit() {
		setPersonalEditorDraft(id, undefined); setDiscard(false); setPreview(false); setStatus('')
	}

	if (!note) return <section aria-label="独立笔记" className="flex h-full items-center justify-center p-8"><div className="space-y-3 text-center"><FileText className="mx-auto h-7 w-7 text-muted-foreground/50" /><p className="text-sm text-muted-foreground">{workspace.loading ? '正在读取本机笔记…' : '这篇笔记暂时无法打开。'}</p>{workspace.error && <p role="alert" className="text-sm text-destructive">{workspace.error}</p>}<Button variant="outline" size="sm" onClick={() => workspace.show('inbox')}>返回收件箱</Button></div></section>

	return <section aria-label="独立笔记" className="flex h-full min-h-0 flex-col bg-background">
		<header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-5 py-3">
			<Button variant="ghost" size="sm" onClick={() => workspace.show('inbox')}><ArrowLeft className="h-3.5 w-3.5" />收件箱</Button>
			<span className="me-auto flex items-center gap-1.5 text-xs text-muted-foreground">{note.origin === 'recording' ? <Mic className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />}{note.state === 'inbox' ? '待整理记录' : '个人笔记'}</span>
			{note.transcriptPath && onOpenTranscript && <Button variant="ghost" size="sm" disabled={sourcePending} onClick={() => void openSource(note.transcriptPath!)}>来源录音</Button>}
			<Button variant="ghost" size="sm" onClick={() => void copy()}><Clipboard className="h-3.5 w-3.5" />复制内容</Button>
			{!draft && <Button variant="outline" size="sm" disabled={blocked} onClick={() => { beginPersonalEdit(note); setStatus(''); setPreview(false) }}><Pencil className="h-3.5 w-3.5" />编辑笔记</Button>}
		</header>
		<div className="min-h-0 flex-1 overflow-y-auto">
			<article className="mx-auto w-full max-w-[88ch] space-y-6 px-7 py-8 lg:px-10">
				{workspace.error && <p role="alert" className="rounded-xl bg-destructive/5 p-3 text-sm text-destructive">{workspace.error} 编辑仍保留，恢复读取后可继续保存。</p>}
				{draft ? <div className="space-y-4">
					<input aria-label="独立笔记标题" value={draft.title} disabled={saving} onChange={(event) => setPersonalEditorDraft(id, { ...draft, title: event.target.value, error: '' })} placeholder="笔记标题" className="w-full select-text border-b border-border bg-transparent pb-3 text-2xl leading-9 font-semibold outline-none focus:border-primary/40" />
					<label className="block space-y-1.5 text-xs text-muted-foreground">标签<input aria-label="独立笔记标签" value={draft.tags} disabled={saving} onChange={(event) => setPersonalEditorDraft(id, { ...draft, tags: event.target.value, error: '' })} placeholder="用逗号分隔，例如：灵感，产品思考" className="w-full select-text rounded-xl border border-border bg-transparent px-3 py-2 text-sm text-foreground outline-none focus:border-primary/40" /></label>
					<div className="flex items-center gap-2 text-xs"><Button variant={preview ? 'ghost' : 'secondary'} size="sm" onClick={() => setPreview(false)} aria-pressed={!preview}>编辑正文</Button><Button variant={preview ? 'secondary' : 'ghost'} size="sm" onClick={() => setPreview(true)} aria-pressed={preview}>预览</Button><span className="ms-auto text-muted-foreground">支持 Markdown</span></div>
					{preview ? <div aria-label="笔记预览" className="prose prose-neutral min-h-72 max-w-none select-text break-words rounded-xl border border-border p-4 text-sm leading-7 dark:prose-invert"><Markdown components={SAFE_MARKDOWN}>{draft.text}</Markdown></div>
						: <textarea aria-label="独立笔记正文" value={draft.text} disabled={saving} spellCheck={false} onChange={(event) => setPersonalEditorDraft(id, { ...draft, text: event.target.value, error: '' })} className="min-h-[46vh] w-full resize-y select-text rounded-xl border border-border bg-transparent p-4 text-sm leading-8 outline-none focus:border-primary/40" />}
					{invalidTitle && <p role="alert" className="text-xs text-destructive">请填写标题，最多 200 字。</p>}
					{invalidTags && <p role="alert" className="text-xs text-destructive">最多 20 个标签，每个标签不超过 40 字。</p>}
					{tooLarge && <p role="alert" className="text-xs text-destructive">笔记正文不能超过 2 MiB，请缩短后保存。</p>}
					{draft.error && <p role="alert" className="text-xs text-destructive">{draft.error}</p>}
					<div className="flex flex-wrap items-center justify-end gap-2"><span role="status" className="me-auto text-xs text-muted-foreground">{saving ? '正在保存到本机…' : dirty ? '有未保存的编辑 · 切换页面会保留' : '编辑模式'}</span><Button variant="ghost" size="sm" disabled={saving} onClick={() => dirty ? setDiscard(true) : cancelEdit()}><X className="h-3.5 w-3.5" />取消编辑</Button><Button size="sm" disabled={saving || blocked || invalidTitle || invalidTags || tooLarge} onClick={() => void save()}>{saving ? <Spinner className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}保存笔记</Button></div>
				</div> : <>
					<div className="space-y-3"><h1 className="select-text break-words text-2xl leading-10 font-semibold">{note.title}</h1><div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{note.document.tags.map((tag) => <span key={tag} className="rounded-full bg-primary/7 px-2.5 py-1 text-primary">#{tag}</span>)}<span className="flex items-center gap-1"><Check className="h-3 w-3" />已保存到本机 · {new Date(note.document.updatedAt).toLocaleString('zh-CN', { hour12: false })}</span></div></div>
					{text ? <div className="prose prose-neutral max-w-none select-text break-words text-[15px] leading-8 dark:prose-invert"><Markdown components={SAFE_MARKDOWN}>{text}</Markdown></div> : <p className="text-sm text-muted-foreground">这里留给接下来的想法。点击“编辑笔记”开始记录。</p>}
				</>}
				{status && <p role="status" className="text-xs text-muted-foreground">{status}</p>}
				<div className="border-t border-border pt-4"><NoteTaskAction source={{ kind: 'note', id: note.id }} /></div>
			</article>
		</div>
		<Dialog open={discard} onOpenChange={setDiscard}><DialogContent><DialogHeader><DialogTitle>放弃本次编辑？</DialogTitle><DialogDescription>将恢复到已保存的笔记。继续编辑可以保留这次修改。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setDiscard(false)}>继续编辑</Button><Button variant="destructive" onClick={cancelEdit}>放弃编辑</Button></DialogFooter></DialogContent></Dialog>
	</section>
}
