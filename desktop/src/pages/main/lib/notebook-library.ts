import { noteText } from '~/lib/notes'
import { projectDisplayName } from '~/lib/project-name'
import type { TranscriptGroup } from '~/lib/transcript-grouping'
import type { TranscriptEntry, TranscriptRecord } from '~/lib/transcripts-store'
import { effectiveRecentGroup } from './recent-collections'

export interface NotebookItem {
	entry: TranscriptEntry
	record: TranscriptRecord
	title: string
	text: string
	excerpt: string
	tags: string[]
	group?: TranscriptGroup
	createdAt: number
	updatedAt: number
}

function timestamp(value: string | undefined, fallback: number) {
	const parsed = value ? Date.parse(value) : NaN
	return Number.isFinite(parsed) ? parsed : fallback
}

/** Old projects are notes immediately; only deliberate note edits get their own stored document. */
export function notebookItem(entry: TranscriptEntry, record: TranscriptRecord): NotebookItem {
	const text = noteText(record)
	const createdAt = timestamp(record.note?.createdAt ?? record.createdAt, entry.createdAt.getTime())
	return {
		entry, record, title: projectDisplayName(entry.name), text,
		excerpt: text.replace(/\s+/gu, ' ').trim().slice(0, 200),
		tags: record.note?.tags ?? [],
		group: effectiveRecentGroup({ collection: entry.collection ?? record.collection, grouping: entry.grouping }),
		createdAt, updatedAt: timestamp(record.note?.updatedAt, createdAt),
	}
}

export interface NotebookFilter {
	query: string
	group: string
	tag: string
	sort: 'updated' | 'created'
}

/** Filtering is independent of card pagination, so search covers the whole local library. */
export function filterNotebook(items: NotebookItem[], filter: NotebookFilter): NotebookItem[] {
	const needle = filter.query.trim().toLocaleLowerCase()
	return items.filter((item) => (filter.group === 'all' || (filter.group === 'ungrouped' ? !item.group : item.group?.id === filter.group))
		&& (filter.tag === 'all' || item.tags.includes(filter.tag))
		&& (!needle || [item.title, item.text, ...item.tags].some((value) => value.toLocaleLowerCase().includes(needle))))
		.sort((left, right) => (filter.sort === 'created' ? right.createdAt - left.createdAt : right.updatedAt - left.updatedAt)
			|| right.createdAt - left.createdAt || left.entry.path.localeCompare(right.entry.path))
}
