import { invoke } from '@tauri-apps/api/core'
import type { Segment } from './transcript'
import { parseTranscriptionSource, type SubtitleTranscriptionSource } from './transcription-source'

export interface SubtitlePayload {
	segments: Segment[]
	source: SubtitleTranscriptionSource
}
export type SubtitleReadResult = ({ state: 'accepted'; reason: string } & SubtitlePayload)
	| { state: 'fallback'; reason: string }

const unavailable = '未取得可用的人工原语言字幕，已改用语音识别。'

function containsControlCharacter(value: string, multiline = false): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index)
		if (code === 127 || (code < 32 && !(multiline && [9, 10, 13].includes(code)))) return true
	}
	return false
}

/** Validate the IPC payload and copy its public fields; never retain signed subtitle URLs. */
export function parseSubtitlePayload(value: unknown): SubtitlePayload | undefined {
	if (!value || typeof value !== 'object' || !('source' in value) || !('segments' in value)) return undefined
	const source = parseTranscriptionSource(value.source)
	if (source?.provider !== 'subtitle' || !Array.isArray(value.segments) || !value.segments.length || value.segments.length > 50_000) return undefined
	let previousStart = -1
	let textLength = 0
	const segments: Segment[] = []
	for (const row of value.segments) {
		if (!row || typeof row !== 'object' || !Number.isFinite(row.start) || !Number.isFinite(row.stop)
			|| row.start < 0 || row.start < previousStart || row.stop <= row.start || row.stop > 1_440_000
			|| typeof row.text !== 'string' || !row.text.trim() || containsControlCharacter(row.text, true) || row.text.includes('\uFFFD')) return undefined
		textLength += row.text.length
		if (textLength > 2_000_000) return undefined
		segments.push({ start: row.start, stop: row.stop, text: row.text })
		previousStart = row.start
	}
	return { source, segments }
}

function publicReason(value: unknown, fallback = unavailable): string {
	return typeof value === 'string' && value.length > 0 && value.length <= 200
		&& !containsControlCharacter(value) && !/https?:|cookie|sessdata|token|ticket|secret|signature/iu.test(value) ? value : fallback
}

export async function readMediaSubtitles(url: string, requestId: string): Promise<SubtitleReadResult> {
	const result = await invoke<unknown>('read_media_subtitles', { url, requestId })
	if (result && typeof result === 'object' && 'state' in result && 'reason' in result) {
		if (result.state === 'accepted') {
			const payload = parseSubtitlePayload(result)
			if (payload) return { state: 'accepted', reason: publicReason(result.reason, '已采用人工原语言字幕；仅通过结构检查，未与音频逐字核对。'), ...payload }
		} else if (result.state === 'fallback') return { state: 'fallback', reason: publicReason(result.reason) }
	}
	return { state: 'fallback', reason: unavailable }
}
