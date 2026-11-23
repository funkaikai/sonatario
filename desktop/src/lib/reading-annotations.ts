export type ReadingAnnotationColor = 'red' | 'yellow' | 'green' | 'blue' | 'pink'

interface ReadingAnnotationMeta {
	parentTagName: string
	parentIndex: number
	textOffset: number
}

/** Plain text anchors from web-highlighter; never persist generated HTML or CSS. */
export interface ReadingAnnotation {
	id: string
	text: string
	startMeta: ReadingAnnotationMeta
	endMeta: ReadingAnnotationMeta
	color?: ReadingAnnotationColor
	bold?: boolean
}

const MAX_ANNOTATIONS = 1_000
const MAX_TEXT_LENGTH = 2 * 1024 * 1024
const colors: readonly unknown[] = ['red', 'yellow', 'green', 'blue', 'pink']

export function readingParagraphs(text: string): string[] {
	return text.trim().split(/\r?\n\s*\r?\n/).filter(Boolean)
}

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function parseMeta(value: unknown, paragraphs: string[]): ReadingAnnotationMeta | undefined {
	const meta = record(value)
	if (!meta || meta.parentTagName !== 'P' || typeof meta.parentIndex !== 'number' || typeof meta.textOffset !== 'number') return undefined
	const { parentIndex, textOffset } = meta
	if (!Number.isSafeInteger(parentIndex) || parentIndex < 0 || parentIndex >= paragraphs.length) return undefined
	if (!Number.isSafeInteger(textOffset) || textOffset < 0 || textOffset > paragraphs[parentIndex].length) return undefined
	return { parentTagName: 'P', parentIndex, textOffset }
}

/** Restore only bounded, exact text anchors into the current paragraph-only reading view. */
export function parseReadingAnnotations(value: unknown, text: string): ReadingAnnotation[] {
	return createReadingAnnotationParser(text)(value)
}

/** Reuse literal paragraph offsets while applying multiple marks to the same draft. */
export function createReadingAnnotationParser(text: string): (value: unknown) => ReadingAnnotation[] {
	if (text.length > MAX_TEXT_LENGTH) return () => []
	const paragraphs = readingParagraphs(text)
	const offsets: number[] = []
	let offset = 0
	for (const paragraph of paragraphs) {
		offsets.push(offset)
		offset += paragraph.length
	}
	// Range.toString() joins paragraph text nodes without inserting paragraph separators.
	const content = paragraphs.join('')
	return (value: unknown) => {
		if (!Array.isArray(value) || value.length > MAX_ANNOTATIONS) return []
		const ids = new Set<string>()
		const annotations: ReadingAnnotation[] = []
		let totalTextLength = 0
		for (const valueEntry of value) {
			const entry = record(valueEntry)
			if (!entry || typeof entry.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(entry.id) || ids.has(entry.id)) continue
			if (typeof entry.text !== 'string' || !entry.text.length || entry.text.length > MAX_TEXT_LENGTH) continue
			if (totalTextLength + entry.text.length > MAX_TEXT_LENGTH) continue
			if (entry.color !== undefined && !colors.includes(entry.color)) continue
			if (entry.bold !== undefined && typeof entry.bold !== 'boolean') continue
			if (entry.color === undefined && entry.bold !== true) continue
			const startMeta = parseMeta(entry.startMeta, paragraphs)
			const endMeta = parseMeta(entry.endMeta, paragraphs)
			if (!startMeta || !endMeta) continue
			const start = offsets[startMeta.parentIndex] + startMeta.textOffset
			const end = offsets[endMeta.parentIndex] + endMeta.textOffset
			if (end <= start || content.slice(start, end) !== entry.text) continue
			totalTextLength += entry.text.length
			ids.add(entry.id)
			annotations.push({
				id: entry.id,
				text: entry.text,
				startMeta,
				endMeta,
				...(entry.color === undefined ? {} : { color: entry.color as ReadingAnnotationColor }),
				...(entry.bold === true ? { bold: true } : {}),
			})
		}
		return annotations
	}
}
