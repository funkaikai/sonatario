import { useEffect, useMemo, useRef, useState } from 'react'
import type { TranscriptEntry } from '~/lib/transcripts-store'
import type { Job } from './transcribe-queue-types'
import { effectiveRecentGroup, recentCollectionRows } from '../lib/recent-collections'

const COLLAPSED_KEY = 'vibe_recent_collections_collapsed'
function restored() {
	try {
		const values: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
		return new Set<string>(Array.isArray(values) ? values.filter((item): item is string => typeof item === 'string').slice(0, 1000) : [])
	} catch { return new Set<string>() }
}

export function useRecentCollectionRows(entries: TranscriptEntry[], jobs: Job[], query: string) {
	const [collapsed, setCollapsed] = useState(restored)
	const seenJobs = useRef(new Set(jobs.map((job) => job.id)))
	const rows = useMemo(() => recentCollectionRows(entries, jobs, query, collapsed), [entries, jobs, query, collapsed])
	useEffect(() => {
		const records = new Map(entries.map((entry) => [entry.path, entry]))
		const newGroups = new Set(jobs.filter((job) => !seenJobs.current.has(job.id))
			.flatMap((job) => {
				const saved = job.savedPath ? records.get(job.savedPath) : undefined
				const group = effectiveRecentGroup({ collection: saved?.collection ?? job.collection, grouping: saved?.grouping })
				return group ? [group.id] : []
			}))
		seenJobs.current = new Set(jobs.map((job) => job.id))
		if (!newGroups.size) return
		setCollapsed((current) => {
			const next = new Set([...current].filter((key) => !newGroups.has(key)))
			return next.size === current.size ? current : next
		})
	}, [entries, jobs])
	useEffect(() => {
		try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed].slice(-1000))) } catch { /* session-only when storage unavailable */ }
	}, [collapsed])
	return { rows, collapsed, expand: (key: string) => setCollapsed((current) => {
		if (!current.has(key)) return current
		const next = new Set(current)
		next.delete(key)
		return next
	}), toggle: (key: string) => setCollapsed((current) => {
		const next = new Set(current)
		if (next.has(key)) next.delete(key); else next.add(key)
		return next
	}) }
}
