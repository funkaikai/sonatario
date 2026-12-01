import { useMemo, type RefObject } from 'react'
import { validReadingDraft, type ReadingDraft } from '~/lib/ai/reading-draft'
import { parseReadingAnnotations, type ReadingAnnotation } from '~/lib/reading-annotations'
import type { Segment, SpeakerNames } from '~/lib/transcript'
import {
	notifyTranscriptsChanged,
	renameTranscript,
	saveTranscript,
	updateTranscriptContent,
	type AiThreadEntry,
	type SaveTranscriptResult,
	type TranscriptEntry,
} from '~/lib/transcripts-store'
import type { Preference } from '~/providers/preference'
import type { Job } from './transcribe-queue-types'
import type { TranscriptionSource } from '~/lib/transcription-source'
import { parseNote, type NoteDocument } from '~/lib/notes'

/** Re-read the live title after every rename so slow disk I/O cannot restore a stale draft. */
export async function reconcileProjectName(
	initialName: string,
	saved: SaveTranscriptResult,
	latestName: () => string | undefined,
	rename: (path: string, name: string) => Promise<TranscriptEntry | null> = renameTranscript,
	onRenamed?: (saved: SaveTranscriptResult) => void,
) {
	let current = saved
	let appliedName = initialName
	for (;;) {
		const desiredName = latestName()
		if (!desiredName || desiredName === appliedName) return current
		const renamed = await rename(current.recordPath, desiredName)
		if (!renamed) return current
		current = { recordPath: renamed.path, mediaPath: renamed.mediaPath ?? current.mediaPath }
		appliedName = desiredName
		onRenamed?.(current)
	}
}

interface ProjectEditsInput {
	jobsRef: RefObject<Job[]>
	preferenceRef: RefObject<Preference>
	patch: (id: string, changes: Partial<Job>) => void
}

/** All read/modify/write operations for one project share a lane, including its first save. */
export function createProjectEdits({ jobsRef, preferenceRef, patch }: ProjectEditsInput) {
	const operations = new Map<string, Promise<unknown>>()
	const annotationSaves = new Map<string, {
		batch: { text: string; annotations: ReadingAnnotation[] }
		promise: Promise<boolean>
	}>()
	const find = (id: string) => jobsRef.current.find((job) => job.id === id)
	const serializeProjectOperation = <T,>(id: string, operation: () => Promise<T>): Promise<T> => {
		const previous = operations.get(id) ?? Promise.resolve()
		const current = previous.catch(() => undefined).then(operation)
		operations.set(id, current)
		const cleanup = () => {
			if (operations.get(id) === current) operations.delete(id)
		}
		void current.then(cleanup, cleanup)
		return current
	}

	const writeCurrent = async (id: string, transcription?: { modelPath: string | null; language: string; transcriptionSource?: TranscriptionSource }, refreshRecents = true) => {
		const job = find(id)
		if (!job?.savedPath) return false
		if (
			await updateTranscriptContent(job.savedPath, {
				segments: job.segments,
				speakerNames: job.speakerNames,
				summary: job.summary,
				thread: job.thread,
				readingDraft: job.readingDraft,
				note: job.note,
				transcriptionSource: job.transcriptionSource,
				...transcription,
			})
		) {
			if (job.note && find(id)?.note === job.note) patch(id, { noteUnsaved: false })
			if (refreshRecents) notifyTranscriptsChanged()
			return true
		}
		return false
	}

	const saveJob = (id: string, transcription?: { modelPath: string | null; language: string; transcriptionSource?: TranscriptionSource }) =>
		serializeProjectOperation(id, () => writeCurrent(id, transcription))

	/** Edits update the screen immediately; disk writes always resolve the newest path and fields. */
	const edit = (id: string, changes: Partial<Job>) => {
		patch(id, changes)
		void saveJob(id)
	}

	const publishProject = async (job: Job, segments: Segment[], current: Preference, moveSourceMedia: boolean) => {
		const createdAt = job.createdAt ? new Date(job.createdAt) : undefined
		const saved = await saveTranscript({
			name: job.name,
			sourcePath: job.path,
			createdAt: createdAt && Number.isFinite(createdAt.getTime()) ? createdAt : undefined,
			projectsPath: current.projectsPath,
			moveSourceMedia,
			segments,
			language: job.language ?? current.modelOptions.lang,
			modelPath: job.transcriptionSource ? null : job.modelPath ?? current.modelPath,
			transcriptionSource: job.transcriptionSource,
			sourceUrl: job.sourceUrl,
			collection: job.collection,
			planningSkill: job.planningSkill,
			note: find(job.id)?.note,
		})
		if (!saved) return false
		// Staged media may already have moved, so publish its durable path before slower I/O.
		patch(job.id, { savedPath: saved.recordPath, path: saved.mediaPath })
		const final = await reconcileProjectName(job.name, saved, () => find(job.id)?.name, renameTranscript, (step) =>
			patch(job.id, { savedPath: step.recordPath, path: step.mediaPath }),
		)
		patch(job.id, { savedPath: final.recordPath, path: final.mediaPath })
		// CLI results and edits can finish before the initial media copy. Merge their live state.
		const updated = await writeCurrent(job.id)
		notifyTranscriptsChanged()
		return updated
	}

	const persist = (job: Job, segments: Segment[], current = preferenceRef.current) => {
		if (!current.saveTranscripts || segments.length === 0) return
		return serializeProjectOperation(job.id, () => find(job.id)?.savedPath ? writeCurrent(job.id)
			: publishProject(job, segments, current, job.source === 'record' || job.source === 'url'))
	}

	const updateSegmentText = (id: string, segmentIndex: number, text: string) => {
		const job = find(id)
		const segment = job?.segments[segmentIndex]
		if (!job || !segment || segment.text === text) return
		edit(id, { segments: job.segments.map((item, index) => (index === segmentIndex ? { ...item, text } : item)), readingDraft: undefined })
	}

	const setSegmentSpeaker = (id: string, segmentIndex: number, speaker: number) => {
		const job = find(id)
		const segment = job?.segments[segmentIndex]
		if (!job || !segment || segment.speaker === speaker) return
		edit(id, { segments: job.segments.map((item, index) => (index === segmentIndex ? { ...item, speaker } : item)), readingDraft: undefined })
	}

	const renameJob = (id: string, name: string) => {
		const next = name.trim()
		if (!next) return Promise.resolve(false)
		return serializeProjectOperation(id, async () => {
			const job = find(id)
			if (!job) return false
			if (!job.savedPath) {
				patch(id, { name: next })
				return true
			}
			const renamed = await renameTranscript(job.savedPath, next)
			if (!renamed) return false
			const latest = find(id)
			patch(id, {
				...(latest?.name === job.name || latest?.name === next ? { name: next } : {}),
				savedPath: renamed.path,
				path: renamed.mediaPath ?? job.path,
			})
			notifyTranscriptsChanged()
			return true
		})
	}

	const setJobSummary = (id: string, summary: string) => {
		const job = find(id)
		if (job && job.summary !== summary) edit(id, { summary })
	}
	const setJobThread = (id: string, thread: AiThreadEntry[]) => {
		if (find(id)) edit(id, { thread })
	}
	const setJobReadingDraft = (id: string, readingDraft: ReadingDraft) => {
		const job = find(id)
		if (job && validReadingDraft(readingDraft, job.segments, job.speakerNames)) edit(id, { readingDraft })
	}
	const setJobNote = (id: string, note: NoteDocument | ((job: Job) => NoteDocument)): Promise<boolean> => {
		if (!find(id)) return Promise.resolve(false)
		if (typeof note !== 'function') {
			const parsed = parseNote(note)
			if (!parsed) return Promise.resolve(false)
			// Keep edits visible on a failed write; the caller can retry the same snapshot.
			patch(id, { note: parsed, noteUnsaved: true })
		}
		return serializeProjectOperation(id, async () => {
			try {
				// Read/derive inside the lane so consecutive AI collections cannot overwrite one another.
				if (typeof note === 'function') {
					const current = find(id)
					if (!current) return false
					const parsed = parseNote(note(current))
					if (!parsed) return false
					patch(id, { note: parsed, noteUnsaved: true })
				}
				const current = find(id)
				if (!current) return false
				// Explicit save remains available when automatic transcript saving was disabled or failed.
				// Copy app-created staging media as well: a personal edit never deletes its source.
				return current.savedPath ? await writeCurrent(id) : await publishProject(current, current.segments, preferenceRef.current, false)
			}
			catch { return false }
		})
	}
	const setJobReadingAnnotations = (id: string, text: string, annotations: ReadingAnnotation[]): Promise<boolean> => {
		const job = find(id)
		const readingDraft = job?.readingDraft
		if (!job || !readingDraft || !Array.isArray(annotations) || readingDraft.text !== text || !validReadingDraft(readingDraft, job.segments, job.speakerNames)) return Promise.resolve(false)
		const parsed = parseReadingAnnotations(annotations, text)
		if (parsed.length !== annotations.length) return Promise.resolve(false)
		// Feedback is immediate even when the project lane is waiting for a copy or rename.
		patch(id, { readingDraft: { ...readingDraft, annotations: parsed.length ? parsed : undefined } })
		const pending = annotationSaves.get(id)
		if (pending?.batch.text === text) {
			pending.batch.annotations = parsed
			return pending.promise
		}
		const batch = { text, annotations: parsed }
		const promise = serializeProjectOperation(id, async () => {
			// A new draft can supersede an old queued batch; never replay its stale selection.
			if (annotationSaves.get(id)?.batch !== batch) return false
			annotationSaves.delete(id)
			const job = find(id)
			const readingDraft = job?.readingDraft
			if (!job || !readingDraft || readingDraft.text !== text || !validReadingDraft(readingDraft, job.segments, job.speakerNames)) return false
			// Only marks change: a queued operation must retain the latest draft's source and CLI metadata.
			const annotations = batch.annotations.length ? batch.annotations : undefined
			if (readingDraft.annotations !== annotations) patch(id, { readingDraft: { ...readingDraft, annotations } })
			// Marks do not change project names or directory entries, so skip the recents scan.
			try { return await writeCurrent(id, undefined, false) }
			catch { return false }
		})
		annotationSaves.set(id, { batch, promise })
		return promise
	}
	const setSpeakerName = (id: string, speaker: number, name: string) => {
		const job = find(id)
		if (!job) return
		const next = name.trim()
		if ((job.speakerNames?.[speaker] ?? '') === next) return
		const speakerNames: SpeakerNames = { ...job.speakerNames }
		if (next) speakerNames[speaker] = next
		else delete speakerNames[speaker]
		edit(id, { speakerNames, readingDraft: undefined })
	}

	return {
		persist,
		saveJob,
		serializeProjectOperation,
		updateSegmentText,
		setSegmentSpeaker,
		renameJob,
		previewJobName: (id: string, name: string) => patch(id, { name }),
		setJobSummary,
		setJobThread,
		setJobReadingDraft,
		setJobNote,
		setJobReadingAnnotations,
		setSpeakerName,
	}
}

export function useProjectEdits(input: ProjectEditsInput) {
	const { jobsRef, preferenceRef, patch } = input
	return useMemo(() => createProjectEdits({ jobsRef, preferenceRef, patch }), [jobsRef, preferenceRef, patch])
}
