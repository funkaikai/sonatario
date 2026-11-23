import { describe, expect, it } from 'vitest'
import { filterNotebook, notebookItem, type NotebookFilter } from './notebook-library'
import type { NoteDocument } from '~/lib/notes'
import type { TranscriptEntry, TranscriptRecord } from '~/lib/transcripts-store'

const base = { query: '', group: 'all', tag: 'all', sort: 'updated' } as NotebookFilter
const entry: TranscriptEntry = { path: '/notes/test/transcript.vibe.json', name: 'Url-演讲笔记', createdAt: new Date('2026-11-01T00:00:00Z') }
const record: TranscriptRecord = { version: 1, name: entry.name, sourcePath: '/a.mp3', createdAt: '2026-11-01T00:00:00Z', segments: [{ start: 0, stop: 10, text: '原始语音' }] }
function note(text = '个人整理'): NoteDocument { return { version: 1, text, tags: ['学习'], createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-21T00:00:00Z', collectedAnswers: [] } }

describe('local notebook listing', () => {
	it('includes old transcripts without migration and respects an intentionally empty saved note', () => {
		expect(notebookItem(entry, record)).toMatchObject({ title: '演讲笔记', text: '原始语音', tags: [] })
		expect(notebookItem(entry, { ...record, note: note('') }).text).toBe('')
	})
	it('keeps explicit manual grouping above source collection and searches full note text and labels', () => {
		const item = notebookItem({ ...entry, grouping: { group: { id: 'manual', title: '我的课程' }, order: 1 } }, { ...record, note: note(`${'字'.repeat(300)} 重点结论`) })
		expect(item.group?.id).toBe('manual')
		expect(item.excerpt).not.toContain('重点结论')
		expect(filterNotebook([item], { ...base, query: '重点结论' })).toEqual([item])
		expect(filterNotebook([item], { ...base, query: '学习' })).toEqual([item])
		expect(filterNotebook([item], { ...base, group: 'ungrouped' })).toEqual([])
		expect(filterNotebook([item], { ...base, group: 'manual', tag: '学习' })).toEqual([item])
	})
	it('sorts by edit date independently of creation and does not mutate library items', () => {
		const oldEdited = notebookItem(entry, { ...record, note: note() })
		const newer = notebookItem({ ...entry, path: '/notes/new/transcript.vibe.json' }, { ...record, createdAt: '2026-11-10T00:00:00Z' })
		const all = [newer, oldEdited]
		expect(filterNotebook(all, base)).toEqual([oldEdited, newer])
		expect(filterNotebook(all, { ...base, sort: 'created' })).toEqual([newer, oldEdited])
		expect(all).toEqual([newer, oldEdited])
	})
})
