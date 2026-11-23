import { readingSource, validReadingDraft, type ReadingDraft } from './ai/reading-draft'
import { utf8Bytes } from './ai/text'
import type { Segment, SpeakerNames } from './transcript'

export const NOTE_TEXT_LIMIT = 2 * 1024 * 1024
export const NOTE_TAG_LIMIT = 20
export const NOTE_TAG_LENGTH = 40
const ANSWER_LIMIT = 1000

/** Personal writing is independent of generated source material. An empty body is intentional. */
export interface NoteDocument {
	version: 1
	text: string
	tags: string[]
	createdAt: string
	updatedAt: string
	collectedAnswers: string[]
}

export interface NoteSource {
	note?: NoteDocument
	readingDraft?: ReadingDraft
	segments: Segment[]
	speakerNames?: SpeakerNames
	createdAt?: string
}

function date(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined
	const parsed = new Date(value)
	return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined
}

function tags(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || value.length > NOTE_TAG_LIMIT) return undefined
	const result: string[] = []
	for (const item of value) {
		if (typeof item !== 'string' || item.length > NOTE_TAG_LENGTH * 2) return undefined
		const cleaned = item.trim()
		if (!cleaned || Array.from(cleaned).length > NOTE_TAG_LENGTH || Array.from(cleaned).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return undefined
		if (!result.includes(cleaned)) result.push(cleaned)
	}
	return result
}

/** Invalid optional metadata is ignored when opening legacy or manually modified project files. */
export function parseNote(value: unknown): NoteDocument | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const candidate = value as Partial<NoteDocument>
	if (candidate.version !== 1 || typeof candidate.text !== 'string' || utf8Bytes(candidate.text) > NOTE_TEXT_LIMIT) return undefined
	const labels = tags(candidate.tags)
	const createdAt = date(candidate.createdAt)
	const updatedAt = date(candidate.updatedAt)
	if (!labels || !createdAt || !updatedAt || !Array.isArray(candidate.collectedAnswers) || candidate.collectedAnswers.length > ANSWER_LIMIT
		|| candidate.collectedAnswers.some((id) => typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id))) return undefined
	return { version: 1, text: candidate.text, tags: labels, createdAt, updatedAt, collectedAnswers: [...new Set(candidate.collectedAnswers)] }
}

/** Missing notes use the latest source; saved personal notes never follow generated changes. */
export function noteText(job: NoteSource): string {
	return job.note ? job.note.text : validReadingDraft(job.readingDraft, job.segments, job.speakerNames)
		? job.readingDraft!.text : readingSource(job.segments, job.speakerNames)
}

export function createNote(job: NoteSource, text: string, labels: string[], now = new Date()): NoteDocument {
	const createdAt = job.note?.createdAt ?? date(job.createdAt) ?? now.toISOString()
	const result = parseNote({ version: 1, text, tags: labels, createdAt, updatedAt: new Date(Math.max(Date.parse(createdAt), now.getTime())).toISOString(),
		collectedAnswers: job.note?.collectedAnswers ?? [] })
	if (!result) throw new Error('笔记内容或标签超出限制。')
	return result
}

/** A bounded, deterministic content identity for local deduplication, not a security digest. */
function answerIdentity(question: string, answer: string): string {
	const text = JSON.stringify([question, answer])
	return [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35].map((seed) => {
		let value = seed
		for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 0x01000193)
		return (value >>> 0).toString(16).padStart(8, '0')
	}).join('')
}

/** Check collection status without constructing or validating another full document. */
export function hasCollectedAnswer(note: NoteDocument | undefined, question: string, answer: string): boolean {
	return Boolean(note?.collectedAnswers.includes(answerIdentity(question.replace(/\s+/gu, ' ').trim(), answer.trim())))
}

/** Only an explicit UI action collects an answer. Repeated collection retains the original object. */
export function collectAnswer(note: NoteDocument, question: string, answer: string, now = new Date()): NoteDocument {
	const heading = question.replace(/\s+/gu, ' ').trim()
	const body = answer.trim()
	if (!heading || !body || !parseNote(note)) throw new Error('没有可收录的完整回答。')
	const id = answerIdentity(heading, body)
	if (note.collectedAnswers.includes(id)) return note
	const text = `${note.text}${note.text ? '\n\n' : ''}## ${heading}\n\n${body}`
	const result = parseNote({ ...note, text, updatedAt: new Date(Math.max(Date.parse(note.createdAt), now.getTime())).toISOString(), collectedAnswers: [...note.collectedAnswers, id] })
	if (!result) throw new Error('笔记已达到容量或收录数量上限。')
	return result
}
