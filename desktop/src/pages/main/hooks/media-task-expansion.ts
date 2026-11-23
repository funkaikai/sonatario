import type { AiConnection } from '~/lib/ai/config'
import { cancelMediaDownload, ensureMediaDownloader } from '~/lib/media-download'
import { extractMediaUrls } from '~/lib/media-input'
import {
	COLLECTION_PREVIEW_LIMIT, COLLECTION_SELECTION_LIMIT, isExpandableMediaUrl,
	parseCollectionMembership, resolveMediaCollection, type MediaCollectionEntry, type MediaCollectionPage,
} from '~/lib/media-collection'
import { selectMediaCollectionEntries } from '~/lib/transcription-harness'
import type { MediaPlanningSkillSnapshot } from '~/lib/media-planning-skill'

const PAGE_SIZE = 50

/** Read metadata before selecting; no source in this phase owns an audio file or starts STT. */
export async function expandMediaTask(
	url: string, instruction: string, connection: AiConnection, signal: AbortSignal, skill: MediaPlanningSkillSnapshot,
): Promise<{ page: MediaCollectionPage; entries: MediaCollectionEntry[] }> {
	if (!isExpandableMediaUrl(url)) throw new Error('当前尚不支持展开此来源，请提供 B 站视频、合集或系列链接。')
	if (signal.aborted) throw new Error('已取消媒体任务解析')
	await ensureMediaDownloader(signal)
	let page: MediaCollectionPage | null = null
	const seenUrls = new Set<string>()
	const seenIndices = new Set<number>()
	for (let offset = 0; offset < COLLECTION_PREVIEW_LIMIT; offset += PAGE_SIZE) {
		if (signal.aborted) throw new Error('已取消媒体任务解析')
		const requestId = `media-task-${crypto.randomUUID()}`
		const cancel = () => { void cancelMediaDownload(requestId).catch(() => undefined) }
		signal.addEventListener('abort', cancel, { once: true })
		let next: MediaCollectionPage
		try {
			if (signal.aborted) throw new Error('已取消媒体任务解析')
			next = await resolveMediaCollection(url, requestId, offset)
		} finally { signal.removeEventListener('abort', cancel) }
		if (signal.aborted) throw new Error('已取消媒体任务解析')
		if (!next || !Array.isArray(next.entries) || next.entries.length > PAGE_SIZE || typeof next.hasMore !== 'boolean'
			|| !parseCollectionMembership({ ...next, index: 1 })) throw new Error('媒体目录格式无效，请重新解析。')
		if (page && (next.id !== page.id || next.platform !== page.platform || next.url !== page.url)) {
			throw new Error('媒体目录发生变化，请重新提交。')
		}
		for (const entry of next.entries) {
			if (!entry || !Number.isSafeInteger(entry.index) || entry.index < offset + 1 || entry.index > offset + PAGE_SIZE
				|| typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 500
				|| typeof entry.url !== 'string' || extractMediaUrls(entry.url).length !== 1
				|| seenUrls.has(entry.url) || seenIndices.has(entry.index)) throw new Error('媒体目录含无效或重复条目，请重新解析。')
			seenUrls.add(entry.url)
			seenIndices.add(entry.index)
		}
		const previousEntries: MediaCollectionEntry[] = page === null ? [] : (page as MediaCollectionPage).entries
		page = { ...next, entries: [...previousEntries, ...next.entries] }
		if (!next.hasMore) break
		if (!next.entries.length) throw new Error('媒体目录不完整，请重新解析或明确较小范围。')
	}
	if (!page?.entries.length) throw new Error('未找到可处理的媒体分集。')
	if (page.hasMore) throw new Error(`媒体目录超过 ${COLLECTION_PREVIEW_LIMIT} 条，尚未完整读取，请提供较小的合集。`)
	const selected = await selectMediaCollectionEntries(instruction, page, connection, signal, skill)
	if (signal.aborted) throw new Error('已取消媒体任务解析')
	if (!selected.length || selected.length > COLLECTION_SELECTION_LIMIT) {
		throw new Error(`一次最多处理 ${COLLECTION_SELECTION_LIMIT} 条，请明确较小范围。`)
	}
	const indices = new Set(selected.map((entry) => entry.index))
	if (indices.size !== selected.length || selected.some((entry) => !page!.entries.some((actual) => actual.index === entry.index && actual.url === entry.url))) {
		throw new Error('Agent 选择了目录中不存在的条目，请重新提交。')
	}
	// Return metadata from the real directory, retaining platform order and original positions.
	return { page, entries: page.entries.filter((entry) => indices.has(entry.index)) }
}
