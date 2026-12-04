import { invoke } from '@tauri-apps/api/core'
import type { Segment, SpeakerNames } from '../transcript'
import { inferSpeakerAttributions, type SpeakerAttributionResult } from './speaker-attribution'

export type ReadingSpeakerAttribution = SpeakerAttributionResult & { confirmedNames?: SpeakerNames }

type AttributionEvidence = SpeakerAttributionResult['candidates'][number]['evidence'][number]
type PublicMetadata = NonNullable<Parameters<typeof inferSpeakerAttributions>[0]['metadata']>

interface PublicMediaMetadata extends PublicMetadata {
	sourceUrl: string
	public: boolean
}

interface PublicSearchEvidence {
	sources: { url: string; title?: string; snippet?: string }[]
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function limitedText(value: unknown, length: number): string | undefined {
	if (typeof value !== 'string' || !value.trim() || value.length > length) return undefined
	return Array.from(value).some((character) => {
		const code = character.charCodeAt(0)
		return (code < 32 && code !== 9 && code !== 10) || code === 127
	}) ? undefined : value
}

function speakerName(value: unknown): string | undefined {
	const name = limitedText(value, 80)?.trim()
	return name && !/[[\]\n\r]/u.test(name) ? name : undefined
}

function speakerIndex(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function evidence(value: unknown): AttributionEvidence[] {
	if (!Array.isArray(value)) return []
	return value.slice(0, 12).flatMap((item) => {
		const row = record(item)
		const quote = limitedText(row?.quote, 2_000)
		if (!row || !quote || (row.kind !== 'self_introduction' && row.kind !== 'public_metadata' && row.kind !== 'role')) return []
		const start = speakerIndex(row.start) ? row.start : undefined
		const stop = speakerIndex(row.stop) ? row.stop : undefined
		const segmentIndex = speakerIndex(row.segmentIndex) ? row.segmentIndex : undefined
		const segmentEndIndex = speakerIndex(row.segmentEndIndex) ? row.segmentEndIndex : undefined
		const source = limitedText(row.source, 2_048)
		const url = limitedText(row.url, 2_048)
		if (row.kind !== 'public_metadata' && (start === undefined || stop === undefined || stop < start || segmentIndex === undefined)) return []
		return [{ kind: row.kind, quote, start, stop, source, segmentIndex, segmentEndIndex, url } as AttributionEvidence]
	})
}

export function parseReadingSpeakerAttribution(value: unknown): ReadingSpeakerAttribution | undefined {
	const row = record(value)
	if (!row || !Array.isArray(row.candidates) || !Array.isArray(row.roles) || !Array.isArray(row.unassignedCandidates) || !Array.isArray(row.unresolvedSpeakers)) return undefined
	const candidates = row.candidates.slice(0, 64).flatMap((input) => {
		const candidate = record(input)
		const name = speakerName(candidate?.name)
		if (!candidate || !name || !speakerIndex(candidate.speaker) || (candidate.confidence !== 'high' && candidate.confidence !== 'ambiguous')) return []
		const sources = evidence(candidate.evidence)
		if (!sources.length || (candidate.confidence === 'high' && !sources.some(({ kind }) => kind === 'self_introduction'))) return []
		return [{ speaker: candidate.speaker, name, confidence: candidate.confidence, evidence: sources, reason: limitedText(candidate.reason, 200) }]
	}) as SpeakerAttributionResult['candidates']
	const roles = row.roles.slice(0, 64).flatMap((input) => {
		const role = record(input)
		const label = speakerName(role?.role)
		const sources = evidence(role?.evidence).filter(({ kind }) => kind === 'role')
		if (!role || !speakerIndex(role.speaker) || !label || !sources.length || (role.confidence !== 'high' && role.confidence !== 'ambiguous')) return []
		return [{ speaker: role.speaker, role: label, confidence: role.confidence, evidence: sources }]
	}) as SpeakerAttributionResult['roles']
	const unassignedCandidates = row.unassignedCandidates.slice(0, 64).flatMap((input) => {
		const candidate = record(input)
		const name = speakerName(candidate?.name)
		const sources = evidence(candidate?.evidence).filter(({ kind }) => kind === 'public_metadata')
		return name && sources.length ? [{ name, evidence: sources }] : []
	}) as SpeakerAttributionResult['unassignedCandidates']
	const unresolvedSpeakers = [...new Set(row.unresolvedSpeakers.slice(0, 64).filter(speakerIndex))]
	const confirmedNames: SpeakerNames = {}
	for (const [key, value] of Object.entries(record(row.confirmedNames) ?? {}).slice(0, 64)) {
		const index = Number(key)
		const name = speakerName(value)
		if (speakerIndex(index) && String(index) === key && name) confirmedNames[index] = name
	}
	return { candidates, roles, unassignedCandidates, unresolvedSpeakers,
		unattributedSegmentCount: speakerIndex(row.unattributedSegmentCount) ? row.unattributedSegmentCount : 0,
		...(Object.keys(confirmedNames).length ? { confirmedNames } : {}) }
}

export function isSpeakerAttributionSource(sourceUrl?: string): sourceUrl is string {
	if (!sourceUrl || sourceUrl.length > 2_048) return false
	try {
		const url = new URL(sourceUrl)
		if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
		if (['www.bilibili.com', 'bilibili.com'].includes(url.hostname)) return /^\/video\/BV[\dA-Za-z]{10}\/?$/u.test(url.pathname)
		if (url.hostname === 'youtu.be') return /^\/[\w-]{11}\/?$/u.test(url.pathname)
		if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) return false
		return /^\/(?:shorts|live|embed)\/[\w-]{11}\/?$/u.test(url.pathname)
			|| (url.pathname === '/watch' && url.searchParams.getAll('v').length === 1 && /^[\w-]{11}$/u.test(url.searchParams.get('v') ?? ''))
	} catch {
		return false
	}
}

export function hasUnnamedSpeakers(segments: Segment[], names?: SpeakerNames) {
	return segments.some(({ speaker, text }) => speakerIndex(speaker) && text.trim() && !names?.[speaker]?.trim())
}

export async function identifyReadingSpeakers(
	segments: Segment[], speakerNames: SpeakerNames | undefined, sourceUrl: string | undefined,
	useWebSearch: boolean, signal: AbortSignal, articleId?: string,
): Promise<ReadingSpeakerAttribution | undefined> {
	if (!isSpeakerAttributionSource(sourceUrl) || !hasUnnamedSpeakers(segments, speakerNames)) return undefined
	const needsEvidence = (result: SpeakerAttributionResult) => result.unresolvedSpeakers.some((speaker) => !speakerNames?.[speaker]?.trim())
	let result = inferSpeakerAttributions({ segments })
	if (!needsEvidence(result) || signal.aborted) return result
	const metadata = await invoke<PublicMediaMetadata>('get_public_media_metadata', { request: { sourceUrl } }).catch(() => undefined)
	if (!metadata || signal.aborted) return result
	result = inferSpeakerAttributions({ segments, metadata })
	if (!useWebSearch || !metadata.public || !needsEvidence(result) || signal.aborted) return result
	const web = await invoke<PublicSearchEvidence>('lookup_public_speaker_evidence', { request: { sourceUrl: metadata.sourceUrl, ...(articleId ? { articleId } : {}) } }).catch(() => undefined)
	if (!web?.sources.length || signal.aborted) return result
	const webSources = web.sources.map(({ url, title, snippet }) => ({ url, title, snippet }))
	return inferSpeakerAttributions({ segments, metadata: { ...metadata, webSources } })
}
