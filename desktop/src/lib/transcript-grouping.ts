import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'

export interface TranscriptGroup {
	id: string
	title: string
}

/** Missing metadata means automatic grouping; an explicit null keeps the record ungrouped. */
export interface TranscriptGrouping {
	group: TranscriptGroup | null
	order: number
}

const MAX_LENGTH = 4096
const writes = new Map<string, Promise<unknown>>()

export function parseTranscriptGrouping(value: unknown): TranscriptGrouping | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const item = value as Partial<TranscriptGrouping>
	if (!Number.isSafeInteger(item.order) || item.order! < 0) return undefined
	if (item.group === null) return { group: null, order: item.order! }
	if (!item.group || typeof item.group !== 'object' || Array.isArray(item.group)
		|| typeof item.group.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(item.group.id)
		|| typeof item.group.title !== 'string' || item.group.title.length > 500) return undefined
	const title = Array.from(item.group.title).filter((character) => {
		const code = character.charCodeAt(0)
		return code >= 32 && code !== 127
	}).join('').trim()
	if (!title) return undefined
	return { group: { id: item.group.id, title }, order: item.order! }
}

async function metadataPath(recordPath: string) {
	if (typeof recordPath !== 'string' || recordPath.length > 4096 || recordPath.includes('\0')
		|| !/^(?:\/|[A-Za-z]:[\\/])/.test(recordPath) || !recordPath.endsWith('.vibe.json')
		|| recordPath.split(/[\\/]/).some((part) => part === '.' || part === '..')) throw new Error('Invalid transcript path')
	return /(?:^|[\\/])transcript\.vibe\.json$/.test(recordPath)
		? pathApi.join(await pathApi.dirname(recordPath), 'grouping.json') : `${recordPath}.grouping.json`
}

/** A small, independent sidecar never changes source collection, transcript text or media paths. */
export async function readTranscriptGrouping(recordPath: string): Promise<TranscriptGrouping | undefined> {
	try {
		const target = await metadataPath(recordPath)
		if (!(await fs.exists(target))) return undefined
		const raw = await fs.readTextFile(target)
		return raw.length <= MAX_LENGTH ? parseTranscriptGrouping(JSON.parse(raw)) : undefined
	} catch { return undefined }
}

async function cleanup(path: string) {
	try { if (await fs.exists(path)) await fs.remove(path) } catch { /* Keep a failed cleanup from changing a published result. */ }
}

async function writeAtomic(target: string, value: TranscriptGrouping) {
	const suffix = crypto.randomUUID()
	const temporary = `${target}.tmp-${suffix}`
	const backup = `${target}.bak-${suffix}`
	try {
		await fs.writeTextFile(temporary, JSON.stringify(value))
		try { await fs.rename(temporary, target); return }
		catch (error) { if (!(await fs.exists(target))) throw error }
		// Windows may refuse replacement. Keep the previous complete metadata until the swap succeeds.
		await fs.rename(target, backup)
		try { await fs.rename(temporary, target) }
		catch (error) { await fs.rename(backup, target); throw error }
		await cleanup(backup)
	} finally { await cleanup(temporary) }
}

/** Serialize rapid moves of one record, and reject stale actions after rename or deletion. */
export async function writeTranscriptGrouping(recordPath: string, value: TranscriptGrouping): Promise<void> {
	const grouping = parseTranscriptGrouping(value)
	if (!grouping) throw new Error('Invalid transcript grouping')
	const target = await metadataPath(recordPath)
	const previous = writes.get(target) ?? Promise.resolve()
	const pending = previous.catch(() => undefined).then(async () => {
		if (!(await fs.exists(recordPath))) throw new Error('Transcript no longer exists')
		await writeAtomic(target, grouping)
	})
	writes.set(target, pending)
	try { await pending }
	finally { if (writes.get(target) === pending) writes.delete(target) }
}

/** Project folders carry the sidecar naturally; legacy flat records need an explicit move. */
export async function renameTranscriptGrouping(oldRecordPath: string, newRecordPath: string): Promise<void> {
	const source = await metadataPath(oldRecordPath)
	const target = await metadataPath(newRecordPath)
	if (source === target) return
	if (await fs.exists(target)) throw new Error('Grouping destination already exists')
	if (!(await fs.exists(source))) return
	await fs.rename(source, target)
}

export async function removeTranscriptGrouping(recordPath: string): Promise<void> {
	const target = await metadataPath(recordPath)
	if (await fs.exists(target)) await fs.remove(target)
}
