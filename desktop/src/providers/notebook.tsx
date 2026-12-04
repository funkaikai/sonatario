import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { NotebookPen } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { readTranscript, resolveProjectAudio, type TranscriptEntry } from '~/lib/transcripts-store'
import { useSession } from '~/pages/main/session'
import { useOptionalPersonalWorkspace } from './personal-workspace'

export const OPEN_NOTE_EVENT = 'sonatario:open-note'

interface NotebookNavigation {
	open: boolean
	show: () => void
	close: () => void
	select: (entry: TranscriptEntry) => Promise<void>
}

const NotebookContext = createContext<NotebookNavigation | null>(null)

/** The library occupies the main pane; loading a note reuses its existing project and running jobs. */
export function NotebookProvider({ children }: { children: ReactNode }) {
	const { queue } = useSession()
	const personal = useOptionalPersonalWorkspace()
	const personalRef = useRef(personal)
	personalRef.current = personal
	const [open, setOpen] = useState(false)
	const [pendingPath, setPendingPath] = useState<string | null>(null)
	const sequence = useRef(0)
	const shownSelection = useRef<string | null>(null)
	const live = useRef(true)
	const queueRef = useRef(queue)
	queueRef.current = queue

	useEffect(() => { live.current = true; return () => { live.current = false; sequence.current += 1 } }, [])
	const show = useCallback(() => {
		personalRef.current?.close()
		sequence.current += 1
		shownSelection.current = queueRef.current.selectedId
		setPendingPath(null); setOpen(true)
	}, [])
	const close = useCallback(() => { sequence.current += 1; setPendingPath(null); setOpen(false) }, [])
	useEffect(() => {
		if (open && shownSelection.current !== queue.selectedId) close()
	}, [open, queue.selectedId, close])
	const select = useCallback(async (entry: TranscriptEntry) => {
		personalRef.current?.close()
		const request = ++sequence.current
		try {
			const record = await readTranscript(entry.path)
			if (!live.current || request !== sequence.current) return
			if (!record) throw new Error('Unreadable note')
			const audioPath = await resolveProjectAudio(entry.path, record)
			if (!live.current || request !== sequence.current) return
			const id = queueRef.current.hydrate({ ...record, name: entry.name }, entry.path, audioPath)
			if (!id) throw new Error('Unable to open note')
			setPendingPath(entry.path)
			setOpen(false)
		} catch {
			if (live.current && request === sequence.current) toast.error('笔记打开失败，请刷新后重试。原文件未被修改。')
		}
	}, [])

	// Publish the view request after React has selected/hydrated the target, including an already open job.
	useEffect(() => {
		if (!pendingPath || queue.selectedJob?.savedPath !== pendingPath) return
		window.dispatchEvent(new CustomEvent(OPEN_NOTE_EVENT, { detail: { savedPath: pendingPath } }))
		setPendingPath(null)
	}, [pendingPath, queue.selectedJob?.savedPath])

	return <NotebookContext.Provider value={{ open, show, close, select }}>{children}</NotebookContext.Provider>
}

export function useNotebook() {
	const value = useContext(NotebookContext)
	if (!value) throw new Error('useNotebook requires NotebookProvider')
	return value
}

export function useOptionalNotebook() { return useContext(NotebookContext) }

/** Optional for legacy/isolated sidebar mounts; the production shell always supplies the provider. */
export function NotebookEntry() {
	const notebook = useContext(NotebookContext)
	const personal = useOptionalPersonalWorkspace()
	if (!notebook) return null
	const selected = notebook.open && !personal?.usageOpen
	return <Button variant={selected ? 'secondary' : 'ghost'} aria-pressed={selected}
		className="h-9 w-full justify-start gap-2 rounded-xl px-3 text-[13px]" onClick={notebook.show}>
		<NotebookPen className="h-4 w-4 text-muted-foreground" />笔记库
	</Button>
}
