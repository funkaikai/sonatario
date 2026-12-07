import { cloudNotesInvoke } from './cloud-notes'

export interface CloudDocument {
	spaceId: string
	nodeToken: string
	docToken: string
}
export interface CloudLayout { bodyHeadingId: string; originalHeadingId: string }
export interface CloudImage { afterLine: number; blockId: string; token: string; sourceHash?: string }
export interface CloudSnapshot extends CloudDocument {
	title: string
	body: string
	original: string
	revision: number
	hash: string
	layout?: CloudLayout
	images?: CloudImage[]
	imageHash?: string
}
export interface CloudSpace { spaceId: string; name: string; visibility: string }

export interface Link {
	stop?: { state: 'requested' | 'stopped'; taskId?: string }
	path?: string
	lastConfirmedAt?: number
	operationId: string
	attempted?: boolean
	document?: CloudDocument
	baseline?: Omit<CloudSnapshot, 'body' | 'original'> & { bodyHash: string; originalHash: string }
	publication?: { key: string; kind: 'reading' | 'illustrated'; useNote?: boolean }
	pending?: {
		id: string; kind: 'seed' | 'write'; title: string; bodyHash: string; originalHash: string
		body?: string; original?: string; publication?: Link['publication']; illustrationDirectory?: string; illustrations?: { afterLine: number; image: string }[]
		expectedRevision?: number; expectedHash?: string; expectedImageHash?: string
	}
	attention?: 'format' | 'remote' | 'missing' | 'duplicate'
}
export interface CloudNotesJournal {
	version: 1
	connectionId?: string
	initializing?: { id: string; name: string; projectId?: string; projectPath?: string; accountId: string; tenantId?: string; attempted?: boolean }
	links: Record<string, Link>
}

export function emptyCloudNotesJournal(): CloudNotesJournal { return { version: 1, links: {} } }

export async function loadCloudNotesJournal(): Promise<CloudNotesJournal> {
	const raw = await cloudNotesInvoke<string | null>('cloud_notes_read_state')
	if (raw === null) return emptyCloudNotesJournal()
	const state = JSON.parse(raw) as CloudNotesJournal
	if (!state || state.version !== 1 || !state.links || Array.isArray(state.links) || typeof state.links !== 'object') throw new Error('云笔记同步记录无效。')
	return state
}

export function saveCloudNotesJournal(state: CloudNotesJournal) {
	return cloudNotesInvoke<void>('cloud_notes_write_state', { contents: JSON.stringify(state) })
}

export async function contentHash(text: string) {
	const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
	return Array.from(new Uint8Array(buffer), (value) => value.toString(16).padStart(2, '0')).join('')
}

export async function snapshotBaseline(snapshot: CloudSnapshot): Promise<NonNullable<Link['baseline']>> {
	const { body, original, ...metadata } = snapshot
	const [bodyHash, originalHash] = await Promise.all([contentHash(body), contentHash(original)])
	return { ...metadata, bodyHash, originalHash }
}

export function normalizeCloudText(text: string) { return text.replace(/\r\n?/gu, '\n') }
