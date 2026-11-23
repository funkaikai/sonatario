import { Check, NotebookPen } from 'lucide-react'
import { useMemo, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { collectAnswer, createNote, hasCollectedAnswer, noteText } from '~/lib/notes'
import type { Job } from '../hooks/use-transcribe-queue'
import { useSession } from '../session'
import { noteHasUnsavedDraft } from './note-editor-state'

// Different answers in one project share a lane so their append operations cannot overwrite each other.
const lanes = new Map<string, Promise<void>>()
const states = new Map<string, 'pending' | 'failed'>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
function status(key: string, value?: 'pending' | 'failed') {
	if (value) states.set(key, value); else states.delete(key)
	for (const listener of listeners) listener()
}

/** Completed answers are collected only through an explicit click, never while streaming. */
export default function NoteCollectAnswer({ job, question, answer }: { job: Job; question: string; answer: string }) {
	const { queue } = useSession()
	const latest = useRef({ job, queue })
	latest.current = { job, queue }
	const key = `${job.id}\0${question}\0${answer}`
	const state = useSyncExternalStore(subscribe, () => states.get(key))
	const current = queue.jobs.find((item) => item.id === job.id) ?? job
	const found = useMemo(() => hasCollectedAnswer(current.note, question, answer), [current.note, question, answer])
	const collected = found && !current.noteUnsaved

	async function collect() {
		if (states.get(key) === 'pending' || (collected && state !== 'failed')) return
		if (noteHasUnsavedDraft(job.id)) {
			toast.warning('请先保存或取消笔记中的编辑，再收录回答。')
			return
		}
		status(key, 'pending')
		const previous = lanes.get(job.id) ?? Promise.resolve()
		const operation = previous.catch(() => undefined).then(async () => {
			try {
				if (noteHasUnsavedDraft(job.id)) {
					status(key)
					toast.warning('请先保存或取消笔记中的编辑，再收录回答。')
					return
				}
				const ok = await latest.current.queue.setJobNote(job.id, (current) => {
					if (noteHasUnsavedDraft(job.id)) throw new Error('Editor opened while collection was queued')
					const base = current.note ?? createNote(current, noteText(current), [])
					return collectAnswer(base, question, answer)
				})
				if (!ok) throw new Error('Note not saved')
				status(key)
				toast.success('已收录到笔记')
			} catch {
				status(key, 'failed')
				toast.error('尚未保存到本机，请点击重试收录。')
			}
		})
		lanes.set(job.id, operation)
		await operation
		if (lanes.get(job.id) === operation) lanes.delete(job.id)
	}

	return <Button type="button" variant="ghost" size="sm"
		className="h-7 gap-1.5 rounded-full px-2 text-[11px] text-muted-foreground"
		disabled={state === 'pending' || collected || !answer.trim() || job.status !== 'done'} onClick={() => void collect()}>
		{state === 'pending' ? <Spinner className="h-3 w-3" /> : collected ? <Check className="h-3 w-3" /> : <NotebookPen className="h-3 w-3" />}
		{state === 'pending' ? '正在收录…' : collected ? '已收录到笔记' : state === 'failed' ? '重试收录' : '收录到笔记'}
	</Button>
}
