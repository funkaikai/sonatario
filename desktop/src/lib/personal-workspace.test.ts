import { describe, expect, it } from 'vitest'
import { ACTION_TEXT_LIMIT, editedPersonalNote, emptyPersonalWorkspace, newActionTask, newPersonalNote, organizedPersonalNote,
	parsePersonalWorkspace, parseTaskSource, toggledActionTask, validWorkspaceTranscriptPath, type WorkspaceData } from './personal-workspace'
import { NOTE_TEXT_LIMIT } from './notes'

function fixture(): WorkspaceData {
	const data = emptyPersonalWorkspace()
	data.notes.push(newPersonalNote(data, { text: '值得记录的想法\n详细解释', tags: ['思考'] }))
	data.tasks.push(newActionTask(data, '明天继续读', { kind: 'note', id: data.notes[0].id }))
	return data
}

describe('personal workspace data', () => {
	it('captures a title from the first nonblank line and allows an explicit blank organized note', () => {
		const data = emptyPersonalWorkspace()
		expect(newPersonalNote(data, { text: '\n第一行\n第二行' }).title).toBe('第一行')
		expect(newPersonalNote(data, { title: '新笔记', text: '', state: 'organized' }).document.text).toBe('')
		expect(() => newPersonalNote(data, { text: ' \n ' })).toThrow('请先写下一点内容')
		expect(newPersonalNote(data, { text: '🙂'.repeat(250) }).title).toBe('🙂'.repeat(200))
	})
	it('roundtrips local notes and linked tasks, ignoring extraneous fields without dropping broken items', () => {
		const data = fixture()
		expect(parsePersonalWorkspace({ ...data, apiKey: 'ignored' })).toEqual(data)
		expect(parsePersonalWorkspace({ ...data, notes: [...data.notes, { ...data.notes[0], id: 'broken', document: {} }] })).toBeUndefined()
		expect(parsePersonalWorkspace({ ...data, notes: [...data.notes, data.notes[0]] })).toBeUndefined()
		expect(parsePersonalWorkspace({ ...data, tasks: [...data.tasks, data.tasks[0]] })).toBeUndefined()
		expect(parsePersonalWorkspace({ ...data, version: 2 })).toBeUndefined()
	})
	it('retains the source and permits deliberately clearing note text, with a monotonic conflict guard', () => {
		const data = fixture()
		const original = data.notes[0]
		const note = editedPersonalNote(data, original.id, { title: '修改标题', text: '', tags: [] }, original.document.updatedAt)
		expect(note.document.text).toBe('')
		expect(Date.parse(note.document.updatedAt)).toBeGreaterThan(Date.parse(original.document.updatedAt))
		expect(note.document.createdAt).toBe(original.document.createdAt)
		data.notes = [note]
		expect(() => editedPersonalNote(data, note.id, { title: '新修改', text: 'stale', tags: [] }, original.document.updatedAt)).toThrow('其他操作中更新')
		expect(() => editedPersonalNote(data, note.id, { title: '', text: 'text', tags: [] }, note.document.updatedAt)).toThrow('标题不能为空')
	})
	it('organizes in place and deduplicates a recording source without overwriting personal edits', () => {
		const data = emptyPersonalWorkspace()
		const note = newPersonalNote(data, { text: '语音想法', origin: 'recording', transcriptPath: '/projects/record/transcript.vibe.json' })
		data.notes.push(note)
		expect(newPersonalNote(data, { text: 'new transcription', origin: 'recording', transcriptPath: note.transcriptPath })).toBe(note)
		const organized = organizedPersonalNote(data, note.id)
		expect(organized).toMatchObject({ id: note.id, state: 'organized', transcriptPath: note.transcriptPath })
		expect(organized.document.text).toBe(note.document.text)
		expect(Date.parse(organized.document.updatedAt)).toBeGreaterThan(Date.parse(note.document.updatedAt))
	})
	it('validates source references without requiring existing references to stay present forever', () => {
		for (const path of ['relative.vibe.json', '/a/../b.vibe.json', '/a/./b.vibe.json', '/a\u0000.vibe.json', 'C:\\a\\..\\b.vibe.json', '//host/a.vibe.json', '/a.json']) {
			expect(validWorkspaceTranscriptPath(path)).toBe(false)
			expect(parseTaskSource({ kind: 'transcript', path, title: 'source' })).toBeUndefined()
		}
		expect(validWorkspaceTranscriptPath('C:\\projects\\note.vibe.json')).toBe(true)
		expect(parseTaskSource({ kind: 'transcript', path: '/a.vibe.json', title: '资料', secret: 'ignored' })).toEqual({ kind: 'transcript', path: '/a.vibe.json', title: '资料' })
		expect(() => newActionTask(emptyPersonalWorkspace(), 'todo', { kind: 'note', id: 'missing' })).toThrow('来源无效')
		const data = fixture()
		data.notes = []
		expect(parsePersonalWorkspace(data)).toEqual(data)
	})
	it('completes and reopens the same action with completion metadata updated only on completion', () => {
		const data = fixture()
		const original = data.tasks[0]
		const done = toggledActionTask(data, original.id)
		expect(done).toMatchObject({ id: original.id, status: 'done', source: original.source, completedAt: done.updatedAt })
		data.tasks = [done]
		const reopened = toggledActionTask(data, done.id)
		expect(reopened.status).toBe('open')
		expect(reopened.completedAt).toBeUndefined()
		expect(Date.parse(reopened.updatedAt)).toBeGreaterThan(Date.parse(done.updatedAt))
		expect(() => toggledActionTask(data, 'missing')).toThrow('已不存在')
	})
	it('rejects invalid ordering and bounded input rather than truncating user writing', () => {
		const data = fixture()
		expect(() => newPersonalNote(data, { text: 'a'.repeat(NOTE_TEXT_LIMIT + 1) })).toThrow('超出限制')
		expect(() => newPersonalNote(data, { title: 'x'.repeat(201), text: 'text' })).toThrow('标题或来源无效')
		expect(() => newPersonalNote(data, { text: 'text', tags: Array.from({ length: 21 }, (_, i) => `tag${i}`) })).toThrow('超出限制')
		expect(() => newActionTask(data, 'a'.repeat(ACTION_TEXT_LIMIT + 1))).toThrow('2000 字')
		expect(() => newActionTask(data, '  ')).toThrow('2000 字')
		const note = data.notes[0]
		expect(parsePersonalWorkspace({ ...data, notes: [{ ...note, document: { ...note.document, updatedAt: '2000-01-01T00:00:00Z' } }] })).toBeUndefined()
		expect(parsePersonalWorkspace({ ...data, tasks: [{ ...data.tasks[0], status: 'done' }] })).toBeUndefined()
	})
})
