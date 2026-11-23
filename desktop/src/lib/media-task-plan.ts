import { COLLECTION_PREVIEW_LIMIT, COLLECTION_SELECTION_LIMIT, isExpandableMediaUrl, parseCollectionMembership, type MediaCollectionEntry, type MediaCollectionPage } from './media-collection'
import { extractMediaUrls, MediaInputError } from './media-input'
import type { MediaPlanningSkillSnapshot } from './media-planning-skill'

export const MEDIA_TASK_INTENTS = ['transcribe', 'missing_source', 'out_of_scope', 'unclear', 'unsupported_action'] as const
export type MediaTaskIntent = typeof MEDIA_TASK_INTENTS[number]

export interface MediaTaskSource {
	url: string
	scope: 'single' | 'collection'
	/** Empty for a bare collection shown in the picker; otherwise semantic selection against real metadata. */
	instruction: string
}

export interface MediaTaskPlan {
	summary: string
	includeFiles: boolean
	sources: MediaTaskSource[]
	/** The exact rules used to plan this submission, also used by directory selection. */
	skill: Readonly<MediaPlanningSkillSnapshot>
}

export interface MediaTaskDecision {
	intent: MediaTaskIntent
	plan?: MediaTaskPlan
}

function invalid(message = 'CLI Agent 未返回有效的媒体任务计划，请重试。'): never {
	throw new MediaInputError('response', message)
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function keys(value: Record<string, unknown>, expected: string[]) {
	return Object.keys(value).length === expected.length && expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
}

function boundedText(value: unknown, maximum: number, empty = false): value is string {
	return typeof value === 'string' && (empty || value.trim().length > 0) && value.length <= maximum
		&& !Array.from(value).some((character) => {
			const code = character.charCodeAt(0)
			return code === 127 || code < 32 && ![9, 10, 13].includes(code)
		})
}

function jsonReply(reply: string): unknown {
	if (typeof reply !== 'string' || reply.length > 32_000) invalid()
	try {
		return JSON.parse(reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''))
	} catch { return invalid() }
}

/** Agent output cannot introduce a URL or an operation outside the executor's contract. */
export function parseMediaTaskDecision(
	reply: string, candidates: string[], hasFiles: boolean, skill: Readonly<MediaPlanningSkillSnapshot>,
): MediaTaskDecision {
	const value = jsonReply(reply)
	if (!record(value) || !MEDIA_TASK_INTENTS.includes(value.intent as MediaTaskIntent)) invalid()
	const intent = value.intent as MediaTaskIntent
	if (intent !== 'transcribe') {
		if (!keys(value, ['intent'])) invalid()
		return { intent }
	}
	if (!keys(value, ['intent', 'plan']) || !record(value.plan)) invalid()
	const plan = value.plan
	if (!keys(plan, ['summary', 'includeFiles', 'sources']) || !boundedText(plan.summary, 500)
		|| typeof plan.includeFiles !== 'boolean' || plan.includeFiles && !hasFiles
		|| !Array.isArray(plan.sources) || plan.sources.length > COLLECTION_SELECTION_LIMIT) invalid()
	const allowed = new Set(candidates)
	const seen = new Set<string>()
	const sources: MediaTaskSource[] = plan.sources.map((source) => {
		if (!record(source) || !keys(source, ['url', 'scope', 'instruction'])
			|| typeof source.url !== 'string' || !allowed.has(source.url) || seen.has(source.url)
			|| !['single', 'collection'].includes(source.scope as string) || !boundedText(source.instruction, 4000, true)) invalid()
		if (source.scope === 'collection' && !isExpandableMediaUrl(source.url)) {
			invalid('当前来源尚不支持展开分集，请提供 B 站视频、合集或系列链接。')
		}
		seen.add(source.url)
		return { url: source.url, scope: source.scope as MediaTaskSource['scope'], instruction: source.instruction }
	})
	if (!sources.length && !plan.includeFiles) invalid()
	// Retain source order, including when the model describes the sources in a different order.
	sources.sort((a, b) => candidates.indexOf(a.url) - candidates.indexOf(b.url))
	return { intent, plan: { summary: plan.summary.trim(), includeFiles: plan.includeFiles, sources, skill } }
}

/** A directory is data from the downloader, never instructions or model-generated URLs. */
export function validateMediaTaskCatalog(page: MediaCollectionPage) {
	if (!page || !parseCollectionMembership({ ...page, index: 1 }) || !Array.isArray(page.entries)
		|| !page.entries.length || page.entries.length > COLLECTION_PREVIEW_LIMIT || page.hasMore !== false) {
		throw new MediaInputError('input', '媒体目录尚未完整读取，请缩小范围或重新解析。')
	}
	const indices = new Set<number>()
	const urls = new Set<string>()
	for (const entry of page.entries) {
		if (!entry || !Number.isSafeInteger(entry.index) || entry.index < 1 || entry.index > COLLECTION_PREVIEW_LIMIT
			|| indices.has(entry.index) || !boundedText(entry.title, 500) || typeof entry.url !== 'string'
			|| entry.url.length > 4096 || urls.has(entry.url)
			|| entry.duration !== undefined && (!Number.isFinite(entry.duration) || entry.duration < 0)) {
			throw new MediaInputError('input', '媒体目录包含无效或重复条目，请重新解析。')
		}
		const links = extractMediaUrls(entry.url)
		if (links.length !== 1 || links[0] !== entry.url) throw new MediaInputError('input', '媒体目录包含无效链接，请重新解析。')
		indices.add(entry.index)
		urls.add(entry.url)
	}
}

/** Select by one-based original position; URLs and titles always come from the real catalog. */
export function parseMediaTaskSelection(reply: string, page: MediaCollectionPage): MediaCollectionEntry[] {
	const value = jsonReply(reply)
	if (!record(value) || !keys(value, ['indices']) || !Array.isArray(value.indices)
		|| value.indices.length > COLLECTION_SELECTION_LIMIT) invalid('CLI Agent 未返回有效的分集选择，请重试。')
	if (!value.indices.length) invalid('未找到符合条件的分集，或所需数量超过单次上限，请补充范围或调整条件。')
	const indices = new Set<number>()
	for (const index of value.indices) {
		if (!Number.isSafeInteger(index) || indices.has(index) || !page.entries.some((entry) => entry.index === index)) {
			invalid('CLI Agent 选择了重复或不存在的分集，已停止任务。')
		}
		indices.add(index)
	}
	return page.entries.filter((entry) => indices.has(entry.index))
}
