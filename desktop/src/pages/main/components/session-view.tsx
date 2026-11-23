import { motion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import { useSession } from '../session'
import { useTranscriptViewOptions, type TranscriptTab } from '../hooks/use-transcript-view'
import BatchBanner from './batch-banner'
import TranscriptToolbar from './transcript-toolbar'
import TranscriptView from './transcript-view'
import ReadingDraftView from './reading-draft-view'
import TranscriptInfo from './transcript-info'
import IllustratedNoteView from './illustrated-note-view'
import { validReadingDraft } from '~/lib/ai/reading-draft'
import NoteView from './note-view'
import { OPEN_NOTE_EVENT } from '~/providers/notebook'

export default function SessionView() {
	const { queue, summaries, proofreading } = useSession()
	const [query, setQuery] = useState('')
	const [tab, setTab] = useState<TranscriptTab>('transcript')
	const options = useTranscriptViewOptions()
	const selected = queue.selectedJob
	const shownIllustrations = useRef(new Set<string>())
	const shownNotes = useRef(new Set<string>())

	useEffect(() => {
		setQuery('')
		setTab(selected?.status === 'done' && (selected.segments.length > 0 || selected.note) ? 'note' : 'transcript')
	}, [queue.selectedId])
	useEffect(() => {
		const show = (event: Event) => {
			if ((event as CustomEvent<{ savedPath: string }>).detail?.savedPath === selected?.savedPath) setTab('note')
		}
		window.addEventListener(OPEN_NOTE_EVENT, show)
		return () => window.removeEventListener(OPEN_NOTE_EVENT, show)
	}, [selected?.savedPath])
	useEffect(() => {
		if (!selected || selected.status !== 'done' || !selected.segments.length || shownNotes.current.has(selected.id)) return
		shownNotes.current.add(selected.id)
		setTab('note')
	}, [selected?.id, selected?.status, selected?.segments.length])

	// Preserve the personal note view while generated source material finishes in the background.
	useEffect(() => {
		if (!summaries.showSummary) return
		if (summaries.showSummary === queue.selectedId && !(selected && validReadingDraft(selected.readingDraft, selected.segments, selected.speakerNames))) setTab((current) => current === 'illustrated' || current === 'note' ? current : 'summary')
		summaries.clearShowSummary()
	}, [queue.selectedId, summaries])

	useEffect(() => {
		if (!proofreading.showReading) return
		if (proofreading.showReading === queue.selectedId) setTab((current) => current === 'illustrated' || current === 'note' ? current : 'reading')
		proofreading.clearShowReading()
	}, [queue.selectedId, proofreading])

	useEffect(() => {
		if (!selected?.generateIllustrations || selected.hydrated || selected.status !== 'done' || shownIllustrations.current.has(selected.id)) return
		shownIllustrations.current.add(selected.id)
		setTab('illustrated')
	}, [selected?.id, selected?.status, selected?.generateIllustrations, selected?.hydrated])

	return (
		<motion.div
			initial={{ opacity: 0, y: 8 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.25, ease: 'easeOut' }}
			className="flex min-h-0 flex-1">
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<BatchBanner />
				<TranscriptToolbar job={selected} query={query} setQuery={setQuery} options={options} tab={tab} setTab={setTab} />
				{selected && <TranscriptInfo key={selected.id} job={selected} />}
				<div className="min-h-0 flex-1">{selected && (tab === 'note'
					? <NoteView key={selected.id} job={selected} query={query} options={options} />
					: tab === 'illustrated'
					? <IllustratedNoteView key={selected.id} job={selected} query={query} options={options} />
					: tab === 'reading'
					? <ReadingDraftView job={selected} query={query} options={options} />
					: <TranscriptView job={selected} query={query} options={options} tab={tab} />)}</div>
			</div>
		</motion.div>
	)
}
