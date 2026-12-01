import { useEffect, useRef, useState } from 'react'
import { cancelMediaDownload, ensureMediaDownloader } from '~/lib/media-download'
import { COLLECTION_PREVIEW_LIMIT, COLLECTION_SELECTION_LIMIT, resolveMediaCollection, type MediaCollectionEntry, type MediaCollectionPage } from '~/lib/media-collection'

export interface CollectionPreview {
	page: MediaCollectionPage
	loading: boolean
	error: string | null
	canStart: boolean
	limitReached?: boolean
	loadMore: () => Promise<void>
	confirm: (urls: string[]) => void
	cancel: () => void
}

/** Collection browsing owns no audio files and never enqueues a transcription. */
export function useCollectionPreview() {
	const [preview, setPreview] = useState<CollectionPreview | null>(null)
	const active = useRef<{ cancel: () => void } | null>(null)
	const mounted = useRef(true)
	useEffect(() => {
		mounted.current = true
		return () => { mounted.current = false; active.current?.cancel() }
	}, [])

	async function choose(url: string, signal: AbortSignal, canStart: boolean): Promise<{ page: MediaCollectionPage; entries: MediaCollectionEntry[] }> {
		if (signal.aborted) throw new Error('已取消合集解析')
		await ensureMediaDownloader(signal)
		if (signal.aborted || !mounted.current) throw new Error('已取消合集解析')
		return new Promise((resolve, reject) => {
			let page: MediaCollectionPage | null = null
			let requestId: string | null = null
			let busy = false
			let settled = false
			let nextOffset = 0
			const finish = () => {
				settled = true
				signal.removeEventListener('abort', cancel)
				if (requestId) void cancelMediaDownload(requestId).catch(() => undefined)
				active.current = null
				if (mounted.current) setPreview(null)
			}
			const cancel = () => { if (!settled) { finish(); reject(new Error('已取消合集选择')) } }
			const show = (error: string | null = null) => {
				if (settled || !mounted.current || !page) return
				setPreview({ page, loading: busy, error, canStart, limitReached: page.hasMore && nextOffset >= COLLECTION_PREVIEW_LIMIT, loadMore: load, confirm, cancel })
			}
			const confirm = (urls: string[]) => {
				if (settled || busy || !page || !canStart) return
				const selected = new Set(urls)
				const entries = page.entries.filter((entry) => selected.has(entry.url))
				if (!entries.length || entries.length > COLLECTION_SELECTION_LIMIT || selected.size !== entries.length) return
				const selectedPage = page
				finish()
				resolve({ page: selectedPage, entries })
			}
			async function load() {
				if (settled || busy || (page && (!page.hasMore || nextOffset >= COLLECTION_PREVIEW_LIMIT))) return
				busy = true
				show()
				requestId = `collection-${Date.now()}-${crypto.randomUUID()}`
				try {
					const next = await resolveMediaCollection(url, requestId, nextOffset)
					if (settled || signal.aborted || !mounted.current) return
					if (page && (next.id !== page.id || next.platform !== page.platform)) throw new Error('合集信息发生变化，请重新解析')
					const seen = new Set(page?.entries.map((entry) => entry.url))
					const entries = [...page?.entries ?? [], ...next.entries.filter((entry) => !seen.has(entry.url))].slice(0, COLLECTION_PREVIEW_LIMIT)
					nextOffset += 50
					page = { ...next, entries }
					busy = false
					show()
				} catch (error) {
					if (settled) return
					busy = false
					if (page) show(String(error instanceof Error ? error.message : error))
					else { finish(); reject(error) }
				} finally { requestId = null }
			}
			active.current = { cancel }
			signal.addEventListener('abort', cancel, { once: true })
			if (signal.aborted) cancel()
			else void load()
		})
	}

	return { preview, choose }
}
