import { createNote, parseNote, type NoteDocument } from './notes'

export const PERSONAL_TITLE_LIMIT = 200
export const ACTION_TEXT_LIMIT = 2000
export const WORKSPACE_FILE_LIMIT = 64 * 1024 * 1024
const NOTE_COUNT_LIMIT = 10_000
const TASK_COUNT_LIMIT = 50_000

export interface PersonalNote {
	id: string
	title: string
	document: NoteDocument
	state: 'inbox' | 'organized'
	origin: 'text' | 'recording'
	transcriptPath?: string
}

export type TaskSource = { kind: 'note'; id: string } | { kind: 'transcript'; path: string; title: string }
export interface ActionTask {
	id: string
	text: string
	status: 'open' | 'done'
	source?: TaskSource
	createdAt: string
	updatedAt: string
	completedAt?: string
}
export interface WorkspaceData { version: 1; notes: PersonalNote[]; tasks: ActionTask[] }
export interface CreatePersonalNoteInput {
	text: string
	title?: string
	tags?: string[]
	origin?: PersonalNote['origin']
	transcriptPath?: string
	state?: PersonalNote['state']
}
export interface PersonalNoteUpdate { text: string; title: string; tags: string[] }
export type WorkspaceErrorCode = 'invalid' | 'read' | 'write' | 'conflict' | 'missing' | 'not_ready'
export class PersonalWorkspaceError extends Error {
	constructor(public readonly code: WorkspaceErrorCode, message: string) { super(message); this.name = 'PersonalWorkspaceError' }
}

export function emptyPersonalWorkspace(): WorkspaceData { return { version: 1, notes: [], tasks: [] } }

function object(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function identity(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/u.test(value) }
function hasControlCharacters(value: string): boolean { return [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) }
function cleanLine(value: unknown, limit: number): string | undefined {
	if (typeof value !== 'string' || value.length > limit * 2) return undefined
	const cleaned = value.trim()
	return cleaned && [...cleaned].length <= limit && !hasControlCharacters(cleaned) ? cleaned : undefined
}
function isoDate(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T/u.test(value)) return undefined
	const time = Date.parse(value)
	return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}
export function validWorkspaceTranscriptPath(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 4096 && /^(?:\/|[A-Za-z]:[\\/])/u.test(value)
		&& !value.startsWith('//') && !hasControlCharacters(value) && value.endsWith('.vibe.json')
		&& !value.split(/[\\/]/u).some((part) => part === '.' || part === '..')
}
export function parseTaskSource(value: unknown): TaskSource | undefined {
	if (!object(value)) return undefined
	if (value.kind === 'note' && identity(value.id)) return { kind: 'note', id: value.id }
	const title = cleanLine(value.title, PERSONAL_TITLE_LIMIT)
	return value.kind === 'transcript' && validWorkspaceTranscriptPath(value.path) && title
		? { kind: 'transcript', path: value.path, title } : undefined
}

function parsePersonalNote(value: unknown): PersonalNote | undefined {
	if (!object(value) || !identity(value.id)) return undefined
	const title = cleanLine(value.title, PERSONAL_TITLE_LIMIT)
	const document = parseNote(value.document)
	if (!title || !document || Date.parse(document.updatedAt) < Date.parse(document.createdAt)
		|| !['inbox', 'organized'].includes(value.state as string) || !['text', 'recording'].includes(value.origin as string)
		|| (value.transcriptPath !== undefined && !validWorkspaceTranscriptPath(value.transcriptPath))
		|| (value.origin === 'recording' && !value.transcriptPath)) return undefined
	return { id: value.id, title, document, state: value.state as PersonalNote['state'], origin: value.origin as PersonalNote['origin'],
		...(value.transcriptPath !== undefined ? { transcriptPath: value.transcriptPath as string } : {}) }
}
function parseActionTask(value: unknown): ActionTask | undefined {
	if (!object(value) || !identity(value.id)) return undefined
	const text = cleanLine(value.text, ACTION_TEXT_LIMIT)
	const createdAt = isoDate(value.createdAt)
	const updatedAt = isoDate(value.updatedAt)
	const completedAt = isoDate(value.completedAt)
	const source = value.source === undefined ? undefined : parseTaskSource(value.source)
	if (!text || !createdAt || !updatedAt || Date.parse(updatedAt) < Date.parse(createdAt)
		|| (value.source !== undefined && !source) || !['open', 'done'].includes(value.status as string)
		|| (value.status === 'done' && (!completedAt || Date.parse(completedAt) < Date.parse(createdAt) || Date.parse(completedAt) > Date.parse(updatedAt)))
		|| (value.status === 'open' && value.completedAt !== undefined)) return undefined
	return { id: value.id, text, status: value.status as ActionTask['status'], createdAt, updatedAt,
		...(source ? { source } : {}), ...(completedAt ? { completedAt } : {}) }
}

/** The whole file must be valid: dropping a broken item would silently lose personal writing on save. */
export function parsePersonalWorkspace(value: unknown): WorkspaceData | undefined {
	if (!object(value) || value.version !== 1 || !Array.isArray(value.notes) || !Array.isArray(value.tasks)
		|| value.notes.length > NOTE_COUNT_LIMIT || value.tasks.length > TASK_COUNT_LIMIT) return undefined
	const notes = value.notes.map(parsePersonalNote)
	const tasks = value.tasks.map(parseActionTask)
	if (notes.some((note) => !note) || tasks.some((task) => !task)
		|| new Set(notes.map((note) => note!.id)).size !== notes.length || new Set(tasks.map((task) => task!.id)).size !== tasks.length) return undefined
	return { version: 1, notes: notes as PersonalNote[], tasks: tasks as ActionTask[] }
}

function nextTime(previous: string): string { return new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString() }
function noteById(data: WorkspaceData, id: string): PersonalNote {
	const note = data.notes.find((item) => item.id === id)
	if (!note) throw new PersonalWorkspaceError('missing', '这篇笔记已不存在，请刷新后重试。')
	return note
}
export function newPersonalNote(data: WorkspaceData, input: CreatePersonalNoteInput): PersonalNote {
	if (input.origin === 'recording' && input.transcriptPath) {
		const existing = data.notes.find((note) => note.origin === 'recording' && note.transcriptPath === input.transcriptPath)
		if (existing) return existing
	}
	const state = input.state ?? 'inbox'
	if (typeof input.text !== 'string' || (!input.text.trim() && state !== 'organized'))
		throw new PersonalWorkspaceError('invalid', '请先写下一点内容，再保存到收件箱。')
	if (data.notes.length >= NOTE_COUNT_LIMIT) throw new PersonalWorkspaceError('invalid', '笔记数量已达到本地空间上限，请先导出整理。')
	const title = input.title === undefined ? [...(input.text.split(/\r?\n/u).find((line) => line.trim())?.trim() ?? '新笔记')].slice(0, PERSONAL_TITLE_LIMIT).join('') : input.title
	let document: NoteDocument
	try { document = createNote({ segments: [] }, input.text, input.tags ?? []) }
	catch { throw new PersonalWorkspaceError('invalid', '笔记正文或标签超出限制，请缩短后再保存。') }
	const note = parsePersonalNote({ id: crypto.randomUUID(), title, document, state, origin: input.origin ?? 'text', transcriptPath: input.transcriptPath })
	if (!note) throw new PersonalWorkspaceError('invalid', '笔记标题或来源无效，请检查后再保存。')
	return note
}
export function editedPersonalNote(data: WorkspaceData, id: string, input: PersonalNoteUpdate, expectedUpdatedAt: string): PersonalNote {
	const note = noteById(data, id)
	if (note.document.updatedAt !== expectedUpdatedAt) throw new PersonalWorkspaceError('conflict', '这篇笔记已在其他操作中更新，请重新打开后再保存；本次编辑仍保留。')
	let document: NoteDocument
	try { document = createNote({ segments: [], note: note.document }, input.text, input.tags, new Date(nextTime(note.document.updatedAt))) }
	catch { throw new PersonalWorkspaceError('invalid', '笔记正文或标签超出限制，请缩短后再保存。') }
	const updated = parsePersonalNote({ ...note, title: input.title, document })
	if (!updated) throw new PersonalWorkspaceError('invalid', '笔记标题不能为空，且最多为 200 字。')
	return updated
}
export function organizedPersonalNote(data: WorkspaceData, id: string): PersonalNote {
	const note = noteById(data, id)
	return note.state === 'organized' ? note : { ...note, state: 'organized', document: { ...note.document, updatedAt: nextTime(note.document.updatedAt) } }
}
export function newActionTask(data: WorkspaceData, text: string, source?: TaskSource): ActionTask {
	if (data.tasks.length >= TASK_COUNT_LIMIT) throw new PersonalWorkspaceError('invalid', '待办数量已达到本地空间上限。')
	const parsedSource = source === undefined ? undefined : parseTaskSource(source)
	if (source !== undefined && (!parsedSource || (parsedSource.kind === 'note' && !data.notes.some((note) => note.id === parsedSource.id))))
		throw new PersonalWorkspaceError('missing', '待办来源无效或笔记已不存在，请刷新后重试。')
	const now = new Date().toISOString()
	const task = parseActionTask({ id: crypto.randomUUID(), text, status: 'open', source: parsedSource, createdAt: now, updatedAt: now })
	if (!task) throw new PersonalWorkspaceError('invalid', '请填写 1 至 2000 字的待办内容。')
	return task
}
export function toggledActionTask(data: WorkspaceData, id: string): ActionTask {
	const task = data.tasks.find((item) => item.id === id)
	if (!task) throw new PersonalWorkspaceError('missing', '这条待办已不存在，请刷新后重试。')
	const updatedAt = nextTime(task.updatedAt)
	const { completedAt: _completedAt, ...rest } = task
	return task.status === 'open' ? { ...task, status: 'done', updatedAt, completedAt: updatedAt } : { ...rest, status: 'open', updatedAt }
}
