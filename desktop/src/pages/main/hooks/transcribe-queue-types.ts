import type { NamedPath, ProjectSource } from '~/lib/types'
import type { Segment, SpeakerNames } from '~/lib/transcript'
import type { AiThreadEntry, TranscriptRecord } from '~/lib/transcripts-store'
import type { AutoExportResult } from '~/lib/auto-export'
import type { ReadingDraft } from '~/lib/ai/reading-draft'
import type { ReadingAnnotation } from '~/lib/reading-annotations'
import type { Preference } from '~/providers/preference'
import type { TranscriptionSource } from '~/lib/transcription-source'
import type { CollectionMembership } from '~/lib/media-collection'
import type { MediaPlanningSkillIdentity } from '~/lib/media-planning-skill'
import type { SubtitlePayload } from '~/lib/media-subtitles'
import type { NoteDocument } from '~/lib/notes'

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'

/** One transcription input. `projectName` re-runs an existing project under the title it already has. */
export interface EnqueueItem extends NamedPath {
	/** Composer item that produced this input, retained only for the current session. */
	inputId?: string
	/** Title of the project this input came from; used verbatim, without a source prefix. */
	projectName?: string
	sourceUrl?: string
	collection?: CollectionMembership
	planningSkill?: MediaPlanningSkillIdentity
	/** Already validated platform subtitles; never supplied by a media re-transcription. */
	subtitle?: SubtitlePayload
	/** This submission keeps video and generates an illustrated note after transcription. */
	generateIllustrations?: boolean
}

export interface Job {
	id: string
	/** Stable local identity persisted with the article; unrelated to cloudNoteId. */
	articleId?: string
	/** Composer lineage for the current session; never saved in the project. */
	inputId?: string
	name: string
	path: string
	/** Session-only request; reopening a saved project never triggers new work. */
	generateIllustrations?: boolean
	/** Initial persistence is moving the staged media into its project. */
	savingMedia?: boolean
	/** Project creation time, retained across saving and reopening. ISO 8601. */
	createdAt?: string
	/** Origin of this newly created project. */
	source?: ProjectSource
	sourceUrl?: string
	collection?: CollectionMembership
	planningSkill?: MediaPlanningSkillIdentity
	modelPath?: string | null
	transcriptionSource?: TranscriptionSource
	cloudRequestId?: string
	cloudStage?: string
	cloudProgress?: number | null
	language?: string
	status: JobStatus
	/** Cancellation is pending only for this task. */
	cancelling?: boolean
	/** 0..100, only meaningful while running */
	progress: number
	segments: Segment[]
	error?: string
	/** wall clock seconds the transcription took */
	seconds?: number
	/** path of the .vibe.json this job was saved to / loaded from, when persisted */
	savedPath?: string
	cloudNoteId?: string
	/** A newly completed transcription has reached disk in this session. */
	cloudArchiveReady?: boolean
	/** true when the job was loaded from the store rather than transcribed in this session */
	hydrated?: boolean
	/** Last AI summary of this transcript, when one was made. */
	summary?: string
	/** Questions asked about this transcript and their answers, oldest first. */
	thread?: AiThreadEntry[]
	/** Readable prose produced by the bundled proofreading rules. */
	readingDraft?: ReadingDraft
	/** Personal note content is never overwritten by transcription or proofreading. */
	note?: NoteDocument
	/** An explicit note edit has not yet reached the local project file. Session-only. */
	noteUnsaved?: boolean
	/** Names the user gave the diarized speakers, by zero-based speaker index. */
	speakerNames?: SpeakerNames
	/** What auto-export did with this transcript, when it ran. */
	exported?: AutoExportResult
}

/** A run of two or more files: what batch users watch instead of the transcripts. */
export interface BatchProgress {
	total: number
	done: number
	startedAt: number
	/** Seconds per finished file so far, for the time estimate; null until one finished. */
	secondsPerFile: number | null
}

export interface BatchSummary {
	total: number
	seconds: number
	exported: number
	skipped: number
	fallback: number
	failed: number
	/** The one folder everything went to, when there is one. */
	folder: string | null
	/** Jobs whose export did not go as planned, for "Show details". */
	exceptions: { name: string; detail: string }[]
}

export interface TranscribeQueue {
	jobs: Job[]
	activeId: string | null
	selectedId: string | null
	selectedJob: Job | null
	running: boolean
	isAborting: boolean
	hasResults: boolean
	selectJob: (id: string) => void
	enqueue: (files: EnqueueItem[], snapshot?: Preference, selectFirst?: boolean) => void
	/** Transcribe the media already attached to a hydrated project with no transcript. */
	transcribeJob: (jobId: string) => void
	/**
	 * Open a saved transcript alongside existing jobs, reusing it when already loaded.
	 * `audioPath` is the media copy kept in the project folder, when it still has one; it becomes the
	 * job's path so the player keeps working after the original file moved away.
	 */
	hydrate: (record: TranscriptRecord, savedPath: string, audioPath?: string | null, source?: ProjectSource, select?: boolean, cloudArchiveReady?: boolean) => string | null
	prepareCloudNote: (jobId: string) => Promise<string>
	prepareArticleUsage: (jobId: string) => Promise<string | undefined>
	getCloudProject: (jobId: string) => Job | undefined
	applyCloudNote: (jobId: string, expected: { title: string; body: string }, next: { title: string; body: string }) => Promise<boolean>
	/** Inline edit of one segment's text. Persists to the job's saved file when it has one. */
	updateSegmentText: (jobId: string, segmentIndex: number, text: string) => void
	/** Rename the visible project and its persisted record, when one exists. */
	renameJob: (jobId: string, name: string) => Promise<boolean>
	/** Update the visible title while the inline rename editor is open. */
	previewJobName: (jobId: string, name: string) => void
	/** Attach an AI summary to a job. Persists to the job's saved file when it has one. */
	setJobSummary: (jobId: string, summary: string) => void
	/** Replace the question-and-answer thread of a job. Persists like the summary. */
	setJobThread: (jobId: string, thread: AiThreadEntry[]) => void
	/** Accept a completed draft only while it still matches the current source. */
	setJobReadingDraft: (jobId: string, draft: ReadingDraft) => void
	setJobReadingSpeakerAttribution: (jobId: string, expected: ReadingDraft, value: NonNullable<ReadingDraft['speakerAttribution']>) => boolean
	setJobReadingAnnotations: (jobId: string, text: string, annotations: ReadingAnnotation[]) => Promise<boolean>
	setJobNote: (jobId: string, note: NoteDocument | ((job: Job) => NoteDocument)) => Promise<boolean>
	/** Name one diarized speaker; an empty name restores "Speaker N". Persists like the segment edits. */
	setSpeakerName: (jobId: string, speaker: number, name: string) => void
	/** Attribute one line to a speaker: a line diarization missed, or one it got wrong. */
	setSegmentSpeaker: (jobId: string, segmentIndex: number, speaker: number) => void
	cancelCurrent: () => void
	cancelJob: (jobId: string) => void
	/** Cancel one fixed set atomically before scheduling any other queued work. */
	cancelJobs: (jobIds: string[]) => void
	cancelAll: () => void
	/** Show a fresh input without discarding background work. */
	openComposer: () => void
	reset: () => void
	/** Progress across a run of several files, null for a single file or when idle. */
	batch: BatchProgress | null
	/** The finished card's content, until dismissed. */
	batchSummary: BatchSummary | null
	dismissBatchSummary: () => void
	/** Finished jobs auto-export has not written yet: the count behind "Export all". */
	unexportedCount: number
	/** Export every finished job that has nothing written yet, with the current settings. */
	exportFinished: () => Promise<void>
}
