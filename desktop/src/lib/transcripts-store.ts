import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { validReadingDraft, type ReadingDraft } from './ai/reading-draft'
import { isAgentId } from './ai/config'
import { parseTranscriptionSource, type TranscriptionSource } from './transcription-source'
import type { Segment, SpeakerNames } from './transcript'
import { parseReadingAnnotations } from './reading-annotations'
import { parseCollectionMembership, type CollectionMembership } from './media-collection'
import { readCollectionMetadata, writeCollectionMetadata } from './collection-metadata'
import { parseMediaPlanningSkillIdentity, type MediaPlanningSkillIdentity } from './media-planning-skill'
import { readTranscriptGrouping, renameTranscriptGrouping, removeTranscriptGrouping, type TranscriptGrouping } from './transcript-grouping'
import { renameIllustratedAttachments, removeIllustratedAttachments } from './illustrated-attachments'
import { parseNote, type NoteDocument } from './notes'

/**
 * Transcript persistence.
 *
 * The store is *a folder of project folders*: `Documents/Sonatario/<name>-<yyyyMMdd-HHmmss>/` holding
 * `transcript.vibe.json` next to a copy of the media it was transcribed from (`audio.<ext>`), so a
 * saved transcript stays playable even after the original file moves or is deleted.
 *
 * There is no index and no database — listing derives titles and dates from folder names and
 * reads only optional collection sidecars, so it never parses every transcript's body.
 * Legacy flat saves (`Documents/Vibe Qwen/<name>-<stamp>.vibe.json`) are still listed, read, renamed and
 * deleted in place; only new saves use project folders.
 *
 * Every operation here is best-effort: failures are logged and reported as null/empty so a broken
 * disk, a missing folder or a corrupt file can never break the transcription flow.
 */

export const TRANSCRIPTS_FOLDER = 'Sonatario'
export const TRANSCRIPT_EXTENSION = '.vibe.json'
/** Name of the record inside a project folder. */
export const TRANSCRIPT_FILENAME = `transcript${TRANSCRIPT_EXTENSION}`

export const TRANSCRIPT_VERSION = 1

export interface TranscriptRecord {
	version: number
	name: string
	sourcePath: string
	/** Public share URL only; expiring media URLs are never saved. */
	sourceUrl?: string
	/** Stable collection identity and original position, independent of the project title. */
	collection?: CollectionMembership
	planningSkill?: MediaPlanningSkillIdentity
	/** ISO 8601 */
	createdAt: string
	language?: string
	modelPath?: string | null
	transcriptionSource?: TranscriptionSource
	/** Filename of the media copy inside the project folder, relative to it (e.g. `audio.mp3`). */
	audioFile?: string
	segments: Segment[]
	/** Names the user gave the diarized speakers, by zero-based speaker index. */
	speakerNames?: SpeakerNames
	/** Last AI summary of this transcript, when one was made. */
	summary?: string
	/** Questions asked about this transcript and the model's answers, oldest first. */
	thread?: AiThreadEntry[]
	/** Proofread prose, kept separate from the timestamped source segments. */
	readingDraft?: ReadingDraft
	note?: NoteDocument
}

/** Keep only public platform share URLs, never CDN signatures or direct media credentials. */
export function publicSourceUrl(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > 8192) return undefined
	try {
		const url = new URL(value)
		const platforms = [
			'bilibili.com',
			'b23.tv',
			'xiaohongshu.com',
			'xhslink.com',
			'youtube.com',
			'youtu.be',
			'douyin.com',
			'iesdouyin.com',
			'weibo.com',
			'weibo.cn',
		]
		if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port || url.hash) return undefined
		if (!platforms.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) return undefined
		if (
			[...url.searchParams.keys()].some((key) => {
				if (key === 'xsec_token' && (url.hostname === 'xiaohongshu.com' || url.hostname.endsWith('.xiaohongshu.com'))) return false
				return /token|sign|auth|expire|credential|key|secret|cookie/i.test(key)
			})
		)
			return undefined
		return url.href
	} catch {
		return undefined
	}
}

export interface AiThreadEntry {
	question: string
	answer: string
}

function parseThread(value: unknown): AiThreadEntry[] | undefined {
	if (!Array.isArray(value)) return undefined
	const entries = value.filter(
		(entry): entry is AiThreadEntry =>
			typeof entry === 'object' && entry !== null && typeof entry.question === 'string' && typeof entry.answer === 'string',
	)
	return entries.length > 0 ? entries : undefined
}

function parseReadingDraft(value: unknown): ReadingDraft | undefined {
	if (typeof value !== 'object' || value === null) return undefined
	const draft = value as Record<string, unknown>
	if (typeof draft.text !== 'string' || typeof draft.source !== 'string' || typeof draft.skillVersion !== 'string' || !isAgentId(draft.agent))
		return undefined
	const annotations = parseReadingAnnotations(draft.annotations, draft.text)
	return {
		text: draft.text, source: draft.source, agent: draft.agent, skillVersion: draft.skillVersion,
		...(annotations.length ? { annotations } : {}),
	}
}

export interface TranscriptEntry {
	/** absolute path of the .vibe.json file (inside its project folder, for non-legacy saves) */
	path: string
	/** display name, derived from the filename */
	name: string
	/** parsed from the filename stamp; falls back to the epoch when unparsable */
	createdAt: Date
	/** Updated stable media path when returned by renameTranscript. */
	mediaPath?: string
	collection?: CollectionMembership
	grouping?: TranscriptGrouping
}

export interface SaveTranscriptInput {
	name: string
	sourcePath: string
	/** Public share URL only; expiring media URLs are never saved. */
	sourceUrl?: string
	collection?: CollectionMembership
	planningSkill?: MediaPlanningSkillIdentity
	/** Custom project root; otherwise use the current default or the existing legacy directory. */
	projectsPath?: string | null
	/** App-created media is removed only after its project copy and metadata are durable. */
	moveSourceMedia?: boolean
	segments: Segment[]
	language?: string
	modelPath?: string | null
	transcriptionSource?: TranscriptionSource
	createdAt?: Date
	readingDraft?: ReadingDraft
	note?: NoteDocument
}

export interface SaveTranscriptResult {
	recordPath: string
	/** Stable playback path: the project media copy when one was made, otherwise the source. */
	mediaPath: string
}

function pad(value: number, length = 2) {
	return String(value).padStart(length, '0')
}

/** `yyyyMMdd-HHmmss` in local time — sortable and readable in the file manager. */
function stamp(date: Date) {
	return (
		`${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
	)
}

const stampPattern = /-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/

function parseStamp(stem: string): { name: string; createdAt: Date } {
	const match = stem.match(stampPattern)
	if (!match) return { name: stem, createdAt: new Date(0) }
	const [, year, month, day, hours, minutes, seconds] = match
	const createdAt = new Date(Number(year), Number(month) - 1, Number(day), Number(hours), Number(minutes), Number(seconds))
	return {
		name: stem.slice(0, match.index) || stem,
		createdAt: Number.isNaN(createdAt.getTime()) ? new Date(0) : createdAt,
	}
}

/** Strip the extension and anything a file system would object to. */
function toFileStem(name: string) {
	const withoutExtension = name.replace(/\.[^./\\]+$/, '')
	const cleaned = withoutExtension
		.replace(/[/\\?%*:|"<>]/g, '-')
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u001f]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^\.+/, '')
	return (cleaned || 'transcript').slice(0, 120)
}

/** Last path segment, for both posix and windows separators. */
function basename(path: string) {
	return path.split(/[/\\]/).pop() ?? path
}

/** Containing folder of a path, or `''` when there is none. */
function parentOf(path: string) {
	const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
	return index > 0 ? path.slice(0, index) : ''
}

/** Lowercase-free extension of a filename, without the dot; `''` when it has none. */
function extensionOf(path: string) {
	const name = basename(path)
	const dot = name.lastIndexOf('.')
	if (dot <= 0) return ''
	const extension = name.slice(dot + 1)
	return /^[A-Za-z0-9]{1,10}$/.test(extension) ? extension : ''
}

/** A project save is a `transcript.vibe.json` inside its own folder; anything else is legacy flat. */
function isProjectRecordPath(path: string) {
	return basename(path) === TRANSCRIPT_FILENAME
}

/** Absolute path of the store folder, created on demand. */
export async function transcriptsFolder(projectsPath?: string | null): Promise<string> {
	const folder = await resolveProjectsFolder(projectsPath)
	if (!(await fs.exists(folder))) await fs.mkdir(folder, { recursive: true })
	return folder
}

/** Match the native settings default without moving or hiding existing projects. */
async function resolveProjectsFolder(projectsPath?: string | null): Promise<string> {
	if (projectsPath) return projectsPath
	const documents = await pathApi.documentDir()
	const current = await pathApi.join(documents, TRANSCRIPTS_FOLDER)
	// exists() reports false on an OS permission failure. Read the parent so denied access
	// cannot silently redirect existing projects into a new folder or hide the history.
	const entries = await fs.readDir(documents)
	if (entries.some((entry) => entry.name === TRANSCRIPTS_FOLDER && entry.isDirectory)) return current
	if (entries.some((entry) => entry.name === 'Vibe Qwen' && entry.isDirectory)) return pathApi.join(documents, 'Vibe Qwen')
	return current
}

function isRecord(value: unknown): value is TranscriptRecord {
	if (typeof value !== 'object' || value === null) return false
	const candidate = value as Partial<TranscriptRecord>
	return typeof candidate.name === 'string' && Array.isArray(candidate.segments)
}

/** Only numeric speaker indexes with non-empty names survive; anything else in the file is ignored. */
function parseSpeakerNames(value: unknown): SpeakerNames | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
	const names: SpeakerNames = {}
	for (const [key, name] of Object.entries(value as Record<string, unknown>)) {
		const speaker = Number(key)
		if (Number.isInteger(speaker) && speaker >= 0 && typeof name === 'string' && name.trim()) names[speaker] = name.trim()
	}
	return Object.keys(names).length ? names : undefined
}

function serialize(record: TranscriptRecord) {
	return JSON.stringify(record, null, '\t')
}

let temporaryFileCounter = 0

/** Publish a complete JSON record without exposing a partially written target. */
async function writeRecordAtomic(target: string, record: TranscriptRecord) {
	temporaryFileCounter += 1
	const temporary = `${target}.tmp-${Date.now()}-${temporaryFileCounter}`
	const backup = `${target}.bak-${Date.now()}-${temporaryFileCounter}`
	await fs.writeTextFile(temporary, serialize(record))
	try {
		try {
			await fs.rename(temporary, target)
			return
		} catch (replaceError) {
			if (!(await fs.exists(target))) throw replaceError
		}

		// Some platforms do not replace an existing file with rename. Keep a rollback copy while
		// swapping it, so a failed second rename never destroys the last durable record.
		await fs.rename(target, backup)
		try {
			await fs.rename(temporary, target)
		} catch (error) {
			try {
				await fs.rename(backup, target)
			} catch (rollbackError) {
				console.error('failed to restore transcript metadata after write failure:', target, rollbackError)
			}
			throw error
		}
		try {
			await fs.remove(backup)
		} catch (error) {
			console.warn('failed to remove transcript metadata backup:', backup, error)
		}
	} finally {
		try {
			if (await fs.exists(temporary)) await fs.remove(temporary)
		} catch {
			/* best-effort temporary cleanup */
		}
	}
}

async function removeFolderBestEffort(folder: string) {
	try {
		await fs.remove(folder, { recursive: true })
	} catch (error) {
		console.warn('failed to clean incomplete transcript project:', folder, error)
	}
}

/** mkdir itself is the reservation: concurrent saves cannot both claim the same candidate. */
async function reserveProjectFolder(root: string, name: string, createdAt: Date) {
	const stem = toFileStem(name)
	const suffix = stamp(createdAt)
	for (let attempt = 1; ; attempt += 1) {
		const folderName = attempt === 1 ? `${stem}-${suffix}` : `${stem}-${attempt}-${suffix}`
		const candidate = await pathApi.join(root, folderName)
		try {
			await fs.mkdir(candidate)
			return candidate
		} catch (error) {
			if (await fs.exists(candidate)) continue
			throw error
		}
	}
}

/**
 * Store the transcribed media next to its record so the project folder stays self-contained.
 * Every source is copied first. App-created staging media is removed only after final metadata is
 * durable; imported media always remains user-owned.
 */
async function copySourceMedia(projectFolder: string, sourcePath: string): Promise<{ audioFile: string; path: string } | undefined> {
	const extension = extensionOf(sourcePath)
	if (!sourcePath || !extension) return undefined
	const audioFile = `audio.${extension}`
	const target = await pathApi.join(projectFolder, audioFile)
	await fs.copyFile(sourcePath, target)
	return { audioFile, path: target }
}

/**
 * Write one transcript into the store as a project folder holding the record and a copy of its
 * media.
 * @returns durable record/playback paths, or null when saving failed (never throws).
 */

export async function saveTranscript(input: SaveTranscriptInput): Promise<SaveTranscriptResult | null> {
	let projectFolder: string | null = null
	try {
		const createdAt = input.createdAt ?? new Date()
		const folder = await transcriptsFolder(input.projectsPath)
		projectFolder = await reserveProjectFolder(folder, input.name, createdAt)
		const target = await pathApi.join(projectFolder, TRANSCRIPT_FILENAME)
		const baseRecord: TranscriptRecord = {
			version: TRANSCRIPT_VERSION,
			name: input.name,
			sourcePath: input.sourcePath,
			sourceUrl: publicSourceUrl(input.sourceUrl),
			collection: parseCollectionMembership(input.collection),
			planningSkill: parseMediaPlanningSkillIdentity(input.planningSkill),
			createdAt: createdAt.toISOString(),
			language: input.language,
			modelPath: input.modelPath ?? null,
			transcriptionSource: parseTranscriptionSource(input.transcriptionSource),
			segments: input.segments,
			readingDraft: validReadingDraft(input.readingDraft, input.segments) ? parseReadingDraft(input.readingDraft) : undefined,
			note: parseNote(input.note),
		}

		let media: { audioFile: string; path: string } | undefined
		try {
			media = await copySourceMedia(projectFolder, input.sourcePath)
		} catch (error) {
			if (input.moveSourceMedia) throw error
			console.warn('failed to copy imported media; saving its external source path:', input.sourcePath, error)
		}
		if (input.moveSourceMedia && !media) throw new Error(`Sonatario-created media has no usable extension: ${input.sourcePath}`)

		const record: TranscriptRecord = {
			...baseRecord,
			...(media ? { audioFile: media.audioFile } : {}),
			...(input.moveSourceMedia && media ? { sourcePath: media.path } : {}),
		}
		if (record.collection) await writeCollectionMetadata(target, record.collection)
		await writeRecordAtomic(target, record)

		if (input.moveSourceMedia) {
			try {
				await fs.remove(input.sourcePath)
			} catch (error) {
				// The final project is complete; leaving a staged duplicate is safer than hiding it.
				console.warn('failed to remove staged media after publishing its project:', input.sourcePath, error)
			}
		}
		return { recordPath: target, mediaPath: media?.path ?? input.sourcePath }
	} catch (error) {
		console.warn('failed to save transcript:', error)
		if (projectFolder) await removeFolderBestEffort(projectFolder)
		return null
	}
}

/**
 * Every saved transcript, newest first: project folders plus legacy flat files. Reads folder and
 * file names plus small optional collection sidecars — never the transcript bodies.
 */
export async function listTranscripts(projectsPath?: string | null, onError?: (error: unknown) => void): Promise<TranscriptEntry[]> {
	try {
		const folder = await resolveProjectsFolder(projectsPath)
		if (!(await fs.exists(folder))) return []
		const entries = await fs.readDir(folder)
		const found: TranscriptEntry[] = []
		for (const entry of entries) {
			if (entry.isDirectory) {
				const record = await pathApi.join(folder, entry.name, TRANSCRIPT_FILENAME)
				if (!(await fs.exists(record))) continue
				const { name, createdAt } = parseStamp(entry.name)
				const collection = await readCollectionMetadata(record)
				const grouping = await readTranscriptGrouping(record)
				found.push({ path: record, name, createdAt, ...(collection ? { collection } : {}), ...(grouping ? { grouping } : {}) })
				continue
			}
			if (!entry.name.endsWith(TRANSCRIPT_EXTENSION)) continue
			const stem = entry.name.slice(0, -TRANSCRIPT_EXTENSION.length)
			const { name, createdAt } = parseStamp(stem)
			const record = await pathApi.join(folder, entry.name)
			const grouping = await readTranscriptGrouping(record)
			found.push({ path: record, name, createdAt, ...(grouping ? { grouping } : {}) })
		}
		return found.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.path.localeCompare(a.path))
	} catch (error) {
		console.warn('failed to list transcripts:', error)
		onError?.(error)
		return []
	}
}

/** Read and validate one transcript. Corrupt or foreign files resolve to null. */
export async function readTranscript(path: string): Promise<TranscriptRecord | null> {
	try {
		const raw = await fs.readTextFile(path)
		const parsed: unknown = JSON.parse(raw)
		if (!isRecord(parsed)) {
			console.warn('skipping malformed transcript:', path)
			return null
		}
		const record: TranscriptRecord = {
			version: typeof parsed.version === 'number' ? parsed.version : TRANSCRIPT_VERSION,
			name: parsed.name,
			sourcePath: typeof parsed.sourcePath === 'string' ? parsed.sourcePath : '',
			sourceUrl: publicSourceUrl(parsed.sourceUrl),
			collection: parseCollectionMembership(parsed.collection),
			planningSkill: parseMediaPlanningSkillIdentity(parsed.planningSkill),
			createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date(0).toISOString(),
			language: typeof parsed.language === 'string' ? parsed.language : undefined,
			modelPath: typeof parsed.modelPath === 'string' ? parsed.modelPath : null,
			transcriptionSource: parseTranscriptionSource(parsed.transcriptionSource),
			audioFile: typeof parsed.audioFile === 'string' && parsed.audioFile ? basename(parsed.audioFile) : undefined,
			segments: parsed.segments.filter(
				(segment): segment is Segment => typeof segment === 'object' && segment !== null && typeof (segment as Segment).text === 'string',
			),
			speakerNames: parseSpeakerNames(parsed.speakerNames),
			summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
			thread: parseThread(parsed.thread),
			readingDraft: parseReadingDraft(parsed.readingDraft),
			note: parseNote(parsed.note),
		}
		if (!validReadingDraft(record.readingDraft, record.segments, record.speakerNames)) record.readingDraft = undefined
		return record
	} catch (error) {
		console.warn('failed to read transcript:', path, error)
		return null
	}
}

/**
 * Absolute path of the media copy stored beside a record, when the project folder still has one.
 * Legacy flat saves (and records whose copy was deleted) resolve to null — the caller falls back to
 * `record.sourcePath`.
 */
export async function resolveProjectAudio(jsonPath: string, record: TranscriptRecord): Promise<string | null> {
	try {
		if (!record.audioFile) return null
		const audioPath = await pathApi.join(await pathApi.dirname(jsonPath), record.audioFile)
		return (await fs.exists(audioPath)) ? audioPath : null
	} catch (error) {
		console.warn('failed to resolve the transcript media copy:', jsonPath, error)
		return null
	}
}

/**
 * Rewrite the segments of an already stored transcript, keeping every other field untouched.
 * Used by inline editing, which changes text only.
 * @returns whether the file now holds the new segments (never throws).
 */
export async function updateTranscriptSegments(
	path: string,
	segments: Segment[],
	transcription?: { modelPath: string | null; language: string },
): Promise<boolean> {
	return updateTranscriptContent(path, { ...transcription, segments })
}

/** Store the speaker names alongside an already saved transcript. @returns whether it was written. */
export async function updateTranscriptSpeakerNames(path: string, speakerNames: SpeakerNames): Promise<boolean> {
	return updateTranscriptContent(path, { speakerNames })
}

/** Store the question-and-answer thread alongside an already saved transcript. */
export async function updateTranscriptThread(path: string, thread: AiThreadEntry[]): Promise<boolean> {
	return updateTranscriptContent(path, { thread: thread.length > 0 ? thread : undefined })
}

/** Store the AI summary alongside an already saved transcript. @returns whether it was written. */
export async function updateTranscriptSummary(path: string, summary: string): Promise<boolean> {
	return updateTranscriptContent(path, { summary })
}

/** The queue serializes updates per job and supplies its newest complete editable snapshot. */
export type TranscriptContent = Partial<Pick<TranscriptRecord, 'segments' | 'speakerNames' | 'summary' | 'thread' | 'readingDraft' | 'note' | 'modelPath' | 'language' | 'transcriptionSource'>>

export async function updateTranscriptContent(path: string, content: TranscriptContent): Promise<boolean> {
	try {
		const record = await readTranscript(path)
		if (!record) return false
		const next = { ...record, ...content }
		if (content.note !== undefined && !parseNote(content.note)) return false
		next.note = parseNote(next.note)
		if (!validReadingDraft(next.readingDraft, next.segments, next.speakerNames)) next.readingDraft = undefined
		else next.readingDraft = parseReadingDraft(next.readingDraft)
		await writeRecordAtomic(path, next)
		return true
	} catch (error) {
		console.warn('failed to update transcript content:', path, error)
		return false
	}
}

/**
 * Fired on `window` whenever the store changed (a save or a delete) so open lists can refresh
 * without the writer having to know about them.
 */
export const TRANSCRIPTS_CHANGED_EVENT = 'vibe:transcripts-changed'

export function notifyTranscriptsChanged() {
	window.dispatchEvent(new CustomEvent(TRANSCRIPTS_CHANGED_EVENT))
}

/**
 * Remove one transcript: the whole project folder (media copy included) for project saves, the
 * single file for legacy ones. Returns whether it is gone.
 */
export async function deleteTranscript(path: string): Promise<boolean> {
	try {
		if (isProjectRecordPath(path)) {
			await fs.remove(await pathApi.dirname(path), { recursive: true })
			return true
		}
		await fs.remove(path)
		await removeTranscriptGrouping(path)
		await removeIllustratedAttachments(path)
		return true
	} catch (error) {
		console.warn('failed to delete transcript:', path, error)
		return false
	}
}

/**
 * Remove every saved transcript in the projects folder. The folder itself stays — only what Sonatario
 * put there goes, so anything else the user keeps alongside it survives.
 * @returns how many were deleted and how many resisted.
 */
export async function deleteAllTranscripts(projectsPath?: string | null): Promise<{ deleted: number; failed: number }> {
	const entries = await listTranscripts(projectsPath)
	let deleted = 0
	for (const entry of entries) {
		if (await deleteTranscript(entry.path)) deleted++
	}
	return { deleted, failed: entries.length - deleted }
}

/** The stamp suffix of a folder/file stem, or a fresh one when the old name carries none. */
function keptStampOf(stem: string) {
	const match = stem.match(stampPattern)
	return match ? stem.slice(match.index) : `-${stamp(new Date())}`
}

/**
 * Rename a stored transcript: updates the record's `name` and moves the project folder (legacy: the
 * file) to one carrying the new name while keeping the original timestamp stamp.
 * @returns the new entry, or null on failure (never throws).
 */
export async function renameTranscript(path: string, newName: string): Promise<TranscriptEntry | null> {
	try {
		const record = await readTranscript(path)
		if (!record) return null
		const stem = toFileStem(newName)
		const grouping = await readTranscriptGrouping(path)

		if (isProjectRecordPath(path)) {
			const projectFolder = await pathApi.dirname(path)
			const oldFolderName = basename(projectFolder)
			const keptStamp = keptStampOf(oldFolderName)
			const root = parentOf(projectFolder) || (await transcriptsFolder())
			let renamedFolder = projectFolder
			let folderName = oldFolderName

			if (`${stem}${keptStamp}` !== oldFolderName) {
				for (let attempt = 1; ; attempt += 1) {
					folderName = `${stem}${attempt === 1 ? '' : `-${attempt}`}${keptStamp}`
					const candidate = await pathApi.join(root, folderName)
					if (await fs.exists(candidate)) continue
					try {
						await fs.rename(projectFolder, candidate)
						renamedFolder = candidate
						break
					} catch (error) {
						if (await fs.exists(candidate)) continue
						throw error
					}
				}
			}

			const target = await pathApi.join(renamedFolder, TRANSCRIPT_FILENAME)
			let sourcePath = record.sourcePath
			if (record.audioFile) {
				const oldAudioPath = await pathApi.join(projectFolder, record.audioFile)
				if (record.sourcePath === oldAudioPath) sourcePath = await pathApi.join(renamedFolder, record.audioFile)
			}
			try {
				await writeRecordAtomic(target, { ...record, name: stem, sourcePath })
			} catch (error) {
				if (renamedFolder !== projectFolder) {
					try {
						await fs.rename(renamedFolder, projectFolder)
					} catch (rollbackError) {
						console.error('failed to roll back transcript project rename:', renamedFolder, rollbackError)
					}
				}
				throw error
			}
			return {
				path: target,
				name: stem,
				...(record.collection ? { collection: record.collection } : {}),
				...(grouping ? { grouping } : {}),
				createdAt: parseStamp(folderName).createdAt,
				mediaPath: record.audioFile ? await pathApi.join(renamedFolder, record.audioFile) : record.sourcePath,
			}
		}

		const filename = basename(path)
		const oldStem = filename.slice(0, -TRANSCRIPT_EXTENSION.length)
		const keptStamp = keptStampOf(oldStem)
		const folder = parentOf(path) || (await transcriptsFolder())
		let target = path
		if (`${stem}${keptStamp}${TRANSCRIPT_EXTENSION}` !== filename) {
			for (let attempt = 1; ; attempt += 1) {
				const candidate = await pathApi.join(folder, `${stem}${attempt === 1 ? '' : `-${attempt}`}${keptStamp}${TRANSCRIPT_EXTENSION}`)
				if (await fs.exists(candidate)) continue
				target = candidate
				break
			}
		}
		await writeRecordAtomic(target, { ...record, name: stem })
		const metadata = { ...(record.collection ? { collection: record.collection } : {}), ...(grouping ? { grouping } : {}) }
		if (target === path) return { path, name: stem, createdAt: parseStamp(oldStem).createdAt, mediaPath: record.sourcePath, ...metadata }
		let movedGrouping = false
		let movedIllustrations = false
		try {
			await renameTranscriptGrouping(path, target)
			movedGrouping = true
			await renameIllustratedAttachments(path, target)
			movedIllustrations = true
			await fs.remove(path)
		} catch (error) {
			try { if (movedIllustrations) await renameIllustratedAttachments(target, path) }
			catch { console.error('failed to roll back legacy illustrated attachments') }
			try { if (movedGrouping) await renameTranscriptGrouping(target, path); await fs.remove(target) }
			catch { console.error('failed to roll back legacy transcript rename') }
			throw error
		}
		return { path: target, name: stem, createdAt: parseStamp(target.slice(0, -TRANSCRIPT_EXTENSION.length)).createdAt, mediaPath: record.sourcePath, ...metadata }
	} catch (error) {
		console.warn('failed to rename transcript:', path, error)
		return null
	}
}
