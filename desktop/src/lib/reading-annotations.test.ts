import { describe, expect, it } from 'vitest'
import { parseReadingAnnotations, readingParagraphs, type ReadingAnnotation } from './reading-annotations'

const text = '第一段😀。\n\n第二段文字。'
const mark: ReadingAnnotation = {
	id: 'mark-1', text: '第一段', color: 'yellow',
	startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 0 },
	endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 3 },
}

describe('reading annotations', () => {
	it('uses the same trimmed paragraph split as the reading view', () => {
		expect(readingParagraphs('  第一段\r\n\r\n \r\n第二段  ')).toEqual(['第一段', '第二段'])
		expect(readingParagraphs(' \n ')).toEqual([])
	})

	it('restores explicit text anchors and allows overlapping color and bold marks', () => {
		const bold: ReadingAnnotation = { ...mark, id: 'bold', color: undefined, bold: true }
		expect(parseReadingAnnotations([mark, bold], text)).toEqual([mark, { ...bold, color: undefined }])
	})

	it('validates cross-paragraph selections and UTF-16 offsets used by DOM ranges', () => {
		const spanning: ReadingAnnotation = {
			id: 'spanning', text: '😀。第二段', bold: true,
			startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 3 },
			endMeta: { parentTagName: 'P', parentIndex: 1, textOffset: 3 },
		}
		expect(parseReadingAnnotations([spanning], text)).toEqual([spanning])
		expect(parseReadingAnnotations([{ ...spanning, text: '😀。\n\n第二段' }], text)).toEqual([])
	})

	it.each([
		{ id: '<script>' },
		{ id: 'x'.repeat(129) },
		{ text: '另一篇文章' },
		{ text: '' },
		{ color: 'orange' },
		{ color: null },
		{ bold: 'true' },
		{ color: undefined, bold: false },
		{ startMeta: { ...mark.startMeta, parentTagName: 'DIV' } },
		{ startMeta: { ...mark.startMeta, parentIndex: -1 } },
		{ startMeta: { ...mark.startMeta, parentIndex: 0.5 } },
		{ endMeta: { ...mark.endMeta, parentIndex: 2 } },
		{ endMeta: { ...mark.endMeta, textOffset: 999 } },
		{ endMeta: { ...mark.endMeta, textOffset: -1 } },
		{ endMeta: { ...mark.endMeta, textOffset: NaN } },
		{ endMeta: mark.startMeta },
		{ startMeta: mark.endMeta, endMeta: mark.startMeta },
	])('rejects malformed or stale anchor %j without affecting valid neighbors', (invalid) => {
		expect(parseReadingAnnotations([{ ...mark, ...invalid }, { ...mark, id: 'valid' }], text)).toEqual([{ ...mark, id: 'valid' }])
	})

	it('keeps only known fields and treats HTML-looking source as plain text', () => {
		const source = '<script>alert(1)</script>'
		const input = {
			...mark, text: source,
			endMeta: { ...mark.endMeta, textOffset: source.length, dangerous: '<img>' },
			className: 'unsafe', html: '<img onerror="alert(1)">',
		}
		expect(parseReadingAnnotations([input], source)).toEqual([{
			...mark, text: source, endMeta: { ...mark.endMeta, textOffset: source.length },
		}])
	})

	it('bounds data size and deduplicates identifiers', () => {
		expect(parseReadingAnnotations([mark, mark], text)).toEqual([mark])
		expect(parseReadingAnnotations(Array.from({ length: 1_001 }, () => mark), text)).toEqual([])
		expect(parseReadingAnnotations([mark], 'x'.repeat(2 * 1024 * 1024 + 1))).toEqual([])
		expect(parseReadingAnnotations(undefined, text)).toEqual([])
		expect(parseReadingAnnotations([null, 'bad', [], {}], text)).toEqual([])
	})

	it('bounds total repeated selection text even when each anchor is individually valid', () => {
		const source = 'x'.repeat(3_000)
		const entries = Array.from({ length: 1_000 }, (_, index) => ({
			...mark, id: `mark-${index}`, text: source, endMeta: { ...mark.endMeta, textOffset: source.length },
		}))
		expect(parseReadingAnnotations(entries, source)).toHaveLength(Math.floor(2 * 1024 * 1024 / source.length))
	})
})
