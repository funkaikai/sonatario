import { describe, expect, it } from 'vitest'
import { READING_SKILL_VERSION, readingSource } from './ai/reading-draft'
import { collectAnswer, createNote, NOTE_TEXT_LIMIT, noteText, parseNote } from './notes'

const now = new Date('2026-11-23T08:00:00.000Z')
const source = { segments: [{ start: 0, stop: 100, text: '原始转录。' }], createdAt: '2026-11-22T08:00:00.000Z' }
const note = () => createNote(source, '我的笔记', ['学习'], now)

describe('personal notes', () => {
	it('opens legacy projects without a generated reading draft or CLI', () => {
		expect(noteText(source)).toBe('原始转录。')
		expect(noteText({ ...source, segments: [] })).toBe('')
	})
	it('starts from a valid reading draft, then keeps personal text independent of source changes', () => {
		const readingDraft = { text: '整理后的正文。', source: readingSource(source.segments), agent: 'codex' as const, skillVersion: READING_SKILL_VERSION }
		expect(noteText({ ...source, readingDraft })).toBe('整理后的正文。')
		expect(noteText({ ...source, segments: [{ ...source.segments[0], text: '变更原文' }], readingDraft })).toBe('变更原文')
		expect(noteText({ ...source, note: note(), readingDraft })).toBe('我的笔记')
		expect(noteText({ ...source, note: createNote(source, '', [], now), readingDraft })).toBe('')
	})
	it('retains creation time, tags and collected identities through a later edit', () => {
		const collected = collectAnswer(note(), '核心是什么？', '核心回答。', now)
		const edited = createNote({ ...source, note: collected }, '改写后的笔记', ['学习', ' 演讲 ', '学习'], new Date('2026-11-24T08:00:00Z'))
		expect(edited).toEqual({ ...collected, text: '改写后的笔记', tags: ['学习', '演讲'], updatedAt: '2026-11-24T08:00:00.000Z' })
		expect(edited.createdAt).toBe(source.createdAt)
	})
	it('validates byte length rather than JS string length', () => {
		const within = '字'.repeat(Math.floor(NOTE_TEXT_LIMIT / 3))
		expect(parseNote({ ...note(), text: within })?.text).toBe(within)
		expect(parseNote({ ...note(), text: `${within}字` })).toBeUndefined()
	})
	it.each([
		{ version: 2 }, { tags: Array.from({ length: 21 }, (_, index) => `标签${index}`) },
		{ tags: ['字'.repeat(41)] }, { tags: ['line\nbreak'] }, { tags: [null] },
		{ text: null }, { createdAt: 'invalid' }, { updatedAt: 'invalid' },
		{ collectedAnswers: ['invalid'] }, { collectedAnswers: Array(1001).fill('a'.repeat(32)) },
	])('rejects malformed or oversized optional metadata %j', (invalid) => {
		expect(parseNote({ ...note(), ...invalid })).toBeUndefined()
	})
	it('accepts forty Unicode characters in a tag and removes duplicate labels', () => {
		expect(parseNote({ ...note(), tags: ['📝'.repeat(40), '学习', '学习'] })?.tags).toEqual(['📝'.repeat(40), '学习'])
	})
	it('collects the complete answer only once for the same normalized question', () => {
		const original = note()
		const collected = collectAnswer(original, '核心\n观点', '## 分析\n\n保留全文。', now)
		expect(collected.text).toBe('我的笔记\n\n## 核心 观点\n\n## 分析\n\n保留全文。')
		expect(collected.collectedAnswers).toHaveLength(1)
		expect(collectAnswer(collected, '核心 观点', '## 分析\n\n保留全文。', new Date())).toBe(collected)
		expect(original.text).toBe('我的笔记')
		expect(original.collectedAnswers).toEqual([])
		expect(collectAnswer(collected, '另一个问题', '## 分析\n\n保留全文。', now).collectedAnswers).toHaveLength(2)
	})
	it('rejects an over-capacity collection instead of truncating previous writing', () => {
		const full = createNote(source, 'x'.repeat(NOTE_TEXT_LIMIT), [], now)
		expect(() => collectAnswer(full, '问题', '答案', now)).toThrow()
		expect(full.text.length).toBe(NOTE_TEXT_LIMIT)
	})
})
