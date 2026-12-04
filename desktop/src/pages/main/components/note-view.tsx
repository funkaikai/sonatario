import { Check, Clipboard, Download, Pencil, Save, X } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Markdown from 'react-markdown'
import { downloadDir, join } from '@tauri-apps/api/path'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { save } from '@tauri-apps/plugin-dialog'
import { writeTextFile } from '@tauri-apps/plugin-fs'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { createNote, noteText, NOTE_TAG_LENGTH, NOTE_TAG_LIMIT, NOTE_TEXT_LIMIT, type NoteDocument } from '~/lib/notes'
import { projectDisplayName, projectExportFilename } from '~/lib/project-name'
import { cn } from '~/lib/style'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job } from '../hooks/use-transcribe-queue'
import { textSizeClass, type TranscriptViewOptions } from '../hooks/use-transcript-view'
import { useSession } from '../session'
import { CloudNoteActions } from './cloud-note-actions'
import NoteTaskAction from './note-task-action'
import {
	hasUnsavedNoteDrafts, noteDraftDirty, noteDraftSaving, noteEditorDraft, setNoteDraftSaving, setNoteEditorDraft,
	splitNoteTags, subscribeNoteDrafts,
} from './note-editor-state'

// Notes may contain pasted external content. Previewing never fetches remote images or HTML.
const NOTE_MARKDOWN = { img: () => null }
const NotePreview = memo(function NotePreview({ text, textSize }: { text: string; textSize: TranscriptViewOptions['textSize'] }) {
	return <div className={cn('prose prose-neutral max-w-none select-text break-words dark:prose-invert', textSizeClass[textSize])}><Markdown components={NOTE_MARKDOWN}>{text}</Markdown></div>
})

/** A saved note is independent of the transcript and any later proofreading result. */
export default function NoteView({ job, query, options }: { job: Job; query: string; options: TranscriptViewOptions }) {
	const { queue } = useSession()
	const preference = usePreferenceProvider()
	const latest = useRef({ job, queue })
	latest.current = { job, queue }
	const draft = useSyncExternalStore(subscribeNoteDrafts, () => noteEditorDraft(job.id))
	const saving = useSyncExternalStore(subscribeNoteDrafts, () => noteDraftSaving(job.id))
	const [error, setError] = useState('')
	const [retrying, setRetrying] = useState(false)
	const [exporting, setExporting] = useState(false)
	const alive = useRef(true)
	const sourceText = useMemo(() => noteText(job), [job.note, job.readingDraft, job.segments, job.speakerNames])
	const text = draft?.text ?? sourceText
	const tags = draft ? splitNoteTags(draft.tags) : job.note?.tags ?? []
	const dirty = Boolean(draft && noteDraftDirty(draft))
	const invalidTags = tags.length > NOTE_TAG_LIMIT || tags.some((tag) => [...tag].length > NOTE_TAG_LENGTH)
	const tooLarge = useMemo(() => new TextEncoder().encode(text).length > NOTE_TEXT_LIMIT, [text])
	const currentSource = !job.note && !draft
	const matching = query.trim() ? text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) : true

	useEffect(() => {
		alive.current = true
		const beforeUnload = (event: BeforeUnloadEvent) => {
			if (!hasUnsavedNoteDrafts()) return
			event.preventDefault()
			event.returnValue = ''
		}
		window.addEventListener('beforeunload', beforeUnload)
		return () => { alive.current = false; window.removeEventListener('beforeunload', beforeUnload) }
	}, [])

	function beginEdit() {
		const current = latest.current.job
		const text = noteText(current)
		const tags = current.note?.tags ?? []
		setError('')
		setNoteEditorDraft(current.id, { text, tags: tags.join('，'), baseText: text, baseTags: tags, baseNote: current.note ? JSON.stringify(current.note) : undefined })
	}

	async function saveNote() {
		if (!draft || noteDraftSaving(job.id) || invalidTags || tooLarge) return
		const targetId = job.id
		setNoteDraftSaving(targetId, true)
		setError('')
		try {
			let next: NoteDocument | undefined
			let conflict = false
			const ok = await latest.current.queue.setJobNote(targetId, (current) => {
				// Validate in the project lane, after earlier answer collections or saves finish.
				if ((current.note ? JSON.stringify(current.note) : undefined) !== draft.baseNote) {
					conflict = true
					throw new Error('Note changed while editing')
				}
				next = createNote(current, draft.text, tags)
				return next
			})
			if (!ok) {
				// The queue retains the candidate in memory on a failed disk write. Allow this same
				// draft to retry, without treating its own in-memory candidate as an outside edit.
				const pending = noteEditorDraft(targetId)
				if (pending === draft && next) setNoteEditorDraft(targetId, { ...draft, baseNote: JSON.stringify(next) })
				if (alive.current) setError(conflict ? '笔记已有更新。请先复制你的编辑，再取消编辑查看最新内容，避免覆盖已收录的内容。' : '笔记尚未保存到本机，编辑内容已保留，请重试。')
				return
			}
			if (noteEditorDraft(targetId) === draft) setNoteEditorDraft(targetId, undefined)
			toast.success('笔记已保存')
		} catch {
			if (alive.current) setError('保存笔记失败，编辑内容已保留，请重试。')
		} finally {
			setNoteDraftSaving(targetId, false)
		}
	}

	async function retrySave() {
		if (retrying) return
		setRetrying(true)
		try {
			const ok = await latest.current.queue.setJobNote(job.id, (current) => current.note ?? createNote(current, noteText(current), []))
			if (ok) toast.success('笔记已保存')
			else toast.error('笔记尚未保存到本机，请重试。')
		} catch { toast.error('保存笔记失败，请重试。') }
		finally { if (alive.current) setRetrying(false) }
	}

	async function copy() {
		try { await writeText(text); toast.success('已复制笔记') }
		catch { toast.error('复制失败，请重试。') }
	}

	async function exportMarkdown() {
		if (exporting) return
		setExporting(true)
		try {
			const filename = projectExportFilename(projectDisplayName(job.name), 'md')
			let defaultPath = filename
			try { defaultPath = await join(await downloadDir(), filename) } catch { /* The picker can choose a directory. */ }
			const target = await save({ defaultPath, filters: [{ name: 'Markdown', extensions: ['md'] }], canCreateDirectories: true })
			if (!target) return
			await writeTextFile(target, text)
			toast.success('笔记已导出')
		} catch { toast.error('导出笔记失败，请重试。') }
		finally { if (alive.current) setExporting(false) }
	}

	return <div className="h-full overflow-y-auto" dir={preference.textAreaDirection}>
		<article aria-label="笔记正文" className="mx-auto w-full max-w-[86ch] px-8 py-8 xl:max-w-[96ch]">
			<header className="mb-7 space-y-3">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0 grow basis-64"><h1 className="select-text break-words text-xl font-semibold">{projectDisplayName(job.name)}</h1>
						<p className="mt-1.5 text-xs text-muted-foreground">{draft ? '支持 Markdown · 编辑草稿会保留到本次会话结束' : currentSource ? '源自阅读稿或原始转录 · 编辑保存后独立管理' : '个人笔记 · 原始转录与阅读稿保留在来源视图'}</p>
					</div>
					<div className="flex max-w-full flex-wrap items-center gap-1">
						{job.savedPath && <NoteTaskAction source={{ kind: 'transcript', path: job.savedPath, title: [...projectDisplayName(job.name)].slice(0, 200).join('') }} />}
						<Button variant="ghost" size="sm" onClick={() => void copy()}><Clipboard className="h-3.5 w-3.5" />{draft ? '复制编辑内容' : '复制笔记'}</Button>
						<Button variant="ghost" size="sm" disabled={exporting} onClick={() => void exportMarkdown()}><Download className="h-3.5 w-3.5" />导出 Markdown</Button>
						{!draft && <Button variant="outline" size="sm" onClick={beginEdit} disabled={job.status !== 'done'}><Pencil className="h-3.5 w-3.5" />编辑笔记</Button>}
					</div>
				</div>
				<CloudNoteActions key={job.id} job={job} editing={Boolean(draft) || saving} />
				{!draft && <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
					{tags.map((tag) => <span key={tag} className="rounded-full bg-primary/7 px-2.5 py-1 text-primary">{tag}</span>)}
					{job.note?.updatedAt && !job.noteUnsaved && <span className="ms-auto flex items-center gap-1"><Check className="h-3 w-3" />更新于 {new Date(job.note.updatedAt).toLocaleString('zh-CN', { hour12: false })}</span>}
				</div>}
			</header>
			{!draft && job.noteUnsaved && <div role="alert" className="mb-5 flex items-center gap-3 text-xs text-destructive">
				<span>笔记尚未保存到本机，当前内容暂留在本次会话中。</span>
				<Button variant="outline" size="sm" disabled={retrying} onClick={() => void retrySave()}>重试保存</Button>
			</div>}
			{draft ? <div className="space-y-4">
				<label className="block space-y-1.5 text-xs text-muted-foreground">标签
					<input aria-label="笔记标签" value={draft.tags} disabled={saving}
						onChange={(event) => setNoteEditorDraft(job.id, { ...draft, tags: event.target.value })}
						placeholder="用逗号分隔，例如：产品思考，学习笔记" className="w-full rounded-xl border border-border bg-transparent px-3 py-2 text-sm text-foreground outline-none focus:border-primary/40" />
				</label>
				<textarea aria-label="编辑笔记正文" value={draft.text} disabled={saving} spellCheck={false}
					onChange={(event) => setNoteEditorDraft(job.id, { ...draft, text: event.target.value })}
					className={cn('min-h-[50vh] w-full resize-y select-text rounded-xl border border-border bg-transparent p-4 outline-none focus:border-primary/40', textSizeClass[options.textSize])} />
				{invalidTags && <p role="alert" className="text-xs text-destructive">最多 20 个标签，每个标签不超过 40 字。</p>}
				{tooLarge && <p role="alert" className="text-xs text-destructive">笔记正文不能超过 2 MiB，请缩短后保存。</p>}
				{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
				<div className="flex items-center justify-end gap-2">
					<span role="status" className="me-auto text-xs text-muted-foreground">{saving ? '正在保存到本机…' : dirty ? '有未保存的编辑' : '编辑模式'}</span>
					<Button variant="ghost" size="sm" disabled={saving} onClick={() => { setNoteEditorDraft(job.id, undefined); setError('') }}><X className="h-3.5 w-3.5" />取消编辑</Button>
					<Button size="sm" disabled={saving || invalidTags || tooLarge} onClick={() => void saveNote()}>{saving ? <Spinner className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}保存笔记</Button>
				</div>
			</div> : <>
				{query.trim() && <p role="status" className="mb-4 text-xs text-muted-foreground">{matching ? `正文包含“${query.trim()}”` : `笔记中未找到“${query.trim()}”`}</p>}
				{text ? <NotePreview text={text} textSize={options.textSize} />
					: <p className="text-sm text-muted-foreground">这篇笔记还没有正文，点击“编辑笔记”写下你的想法。</p>}
			</>}
		</article>
	</div>
}
