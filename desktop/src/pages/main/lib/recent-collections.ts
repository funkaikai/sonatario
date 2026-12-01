import { collectionKey, type CollectionMembership } from '~/lib/media-collection'
import type { TranscriptGroup, TranscriptGrouping } from '~/lib/transcript-grouping'
import type { TranscriptEntry } from '~/lib/transcripts-store'
import type { Job } from '../hooks/transcribe-queue-types'

export type RecentMember = (
	{ kind: 'record'; key: string; entry: TranscriptEntry }
	| { kind: 'job'; key: string; job: Job; savedEntry?: TranscriptEntry }
) & { group?: TranscriptGroup }
export interface RecentCollection {
	kind: 'collection'
	key: string
	group: TranscriptGroup
	members: RecentMember[]
	updated: number
	pending: number
	failed: number
	completed: number
}
export type RecentListRow = RecentMember | RecentCollection

type Groupable = { collection?: CollectionMembership; grouping?: TranscriptGrouping }

/** Explicit assignment (including no group) overrides media provenance only in the sidebar. */
export function effectiveRecentGroup(item: Groupable): TranscriptGroup | undefined {
	if (item.grouping !== undefined) return item.grouping.group ?? undefined
	return item.collection ? { id: `collection:${collectionKey(item.collection)}`, title: item.collection.title } : undefined
}

function source(item: RecentMember): Groupable {
	return item.kind === 'job' ? { collection: item.savedEntry?.collection ?? item.job.collection, grouping: item.savedEntry?.grouping } : item.entry
}

function recentMembers(entries: TranscriptEntry[], jobs: Job[]): RecentMember[] {
	const records = new Map(entries.map((entry) => [entry.path, entry]))
	const livePaths = new Set(jobs.flatMap((job) => job.savedPath ? [job.savedPath] : []))
	return [
		...entries.filter((entry) => !livePaths.has(entry.path)).map((entry): RecentMember => (
			{ kind: 'record', key: entry.path, entry, group: effectiveRecentGroup(entry) })),
		...jobs.map((job): RecentMember => {
			const savedEntry = job.savedPath ? records.get(job.savedPath) : undefined
			const item: RecentMember = { kind: 'job', key: `job:${job.id}`, job, savedEntry }
			item.group = effectiveRecentGroup(source(item))
			return item
		}),
	]
}

function timestamp(item: RecentMember) {
	const value = item.kind === 'job' ? Date.parse(item.job.createdAt ?? '') : item.entry.createdAt.getTime()
	return Number.isFinite(value) ? value : 0
}

function memberOrder(a: RecentMember, b: RecentMember) {
	const left = source(a)
	const right = source(b)
	// Imported/manual members append after original playlist members, irrespective of their source index.
	const manual = Number(left.grouping !== undefined) - Number(right.grouping !== undefined)
	if (manual) return manual
	const order = (left.grouping?.order ?? left.collection?.index ?? 0) - (right.grouping?.order ?? right.collection?.index ?? 0)
	return order || timestamp(b) - timestamp(a) || a.key.localeCompare(b.key)
}

function groupMembers(members: RecentMember[]): (RecentCollection | RecentMember)[] {
	const groups = new Map<string, RecentCollection>()
	const top: (RecentCollection | RecentMember)[] = []
	for (const item of members) {
		const descriptor = item.group
		if (!descriptor) { top.push(item); continue }
		const key = descriptor.id
		let group = groups.get(key)
		if (!group) {
			group = { kind: 'collection', key, group: descriptor, members: [], updated: 0, pending: 0, failed: 0, completed: 0 }
			groups.set(key, group)
			top.push(group)
		}
		group.members.push(item)
		group.updated = Math.max(group.updated, timestamp(item))
		if (item.kind === 'job' && ['queued', 'running'].includes(item.job.status)) group.pending++
		else if (item.kind === 'job' && ['error', 'cancelled'].includes(item.job.status)) group.failed++
		else group.completed++
	}
	return top.sort((a, b) => (b.kind === 'collection' ? b.updated : timestamp(b)) - (a.kind === 'collection' ? a.updated : timestamp(a)) || a.key.localeCompare(b.key))
}

/** The move dialog sees all nonempty effective groups, independent of search or collapsed state. */
export function availableRecentGroups(entries: TranscriptEntry[], jobs: Job[]): TranscriptGroup[] {
	return groupMembers(recentMembers(entries, jobs)).flatMap((item) => item.kind === 'collection' ? [item.group] : [])
}

/** Group by visible assignment, retaining original playlist order and avoiding saved/live duplicates. */
export function recentCollectionRows(entries: TranscriptEntry[], jobs: Job[], query: string, collapsed: Set<string>): RecentListRow[] {
	const needle = query.trim().toLocaleLowerCase()
	const matches = (item: RecentMember) => (item.kind === 'job' ? item.job.name : item.entry.name).toLocaleLowerCase().includes(needle)
	return groupMembers(recentMembers(entries, jobs))
		.flatMap((item): RecentListRow[] => {
			if (item.kind !== 'collection') return matches(item) ? [item] : []
			const groupMatches = item.group.title.toLocaleLowerCase().includes(needle)
			const selected = item.members.filter((member) => groupMatches || matches(member))
			if (!selected.length) return []
			selected.sort(memberOrder)
			return [item, ...((needle || !collapsed.has(item.key)) ? selected : [])]
		})
}
