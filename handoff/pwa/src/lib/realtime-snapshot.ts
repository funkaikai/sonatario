export interface LiveSegment { start: number; stop: number; text: string; speaker?: number | null }
export interface LiveSnapshot { segments: LiveSegment[]; partial: string }

/** Reject malformed/unbounded payloads and replace, never append, partial text. */
export function readLiveSnapshot(value: unknown): LiveSnapshot | null {
	if (!value || typeof value !== 'object') return null
	const data = value as Record<string, unknown>
	if (!Array.isArray(data.segments) || data.segments.length > 20_000 || typeof data.partial !== 'string' || data.partial.length > 32_000) return null
	let size = data.partial.length
	const segments: LiveSegment[] = []
	for (const item of data.segments) {
		if (!item || typeof item !== 'object') return null
		const part = item as Record<string, unknown>
		if (typeof part.text !== 'string' || typeof part.start !== 'number' || typeof part.stop !== 'number' || !Number.isFinite(part.start) || !Number.isFinite(part.stop) || part.start < 0 || part.stop < part.start) return null
		size += part.text.length
		if (size > 1_000_000) return null
		segments.push({ start: part.start, stop: part.stop, text: part.text, speaker: typeof part.speaker === 'number' && Number.isFinite(part.speaker) ? part.speaker : null })
	}
	return { segments, partial: data.partial }
}
