import { describe, expect, it } from 'vitest'
import { beginPersonalEdit, captureDraft, hasPersonalDrafts, personalDraftDirty, personalEditorDraft, personalTags, setPersonalDraftSaving, setPersonalEditorDraft, subscribePersonalDrafts, updateCaptureDraft } from './personal-editor-state'
import type { PersonalNote } from '~/lib/personal-workspace'

const note: PersonalNote = { id: 'state-test', title: '想法', state: 'inbox', origin: 'text', document: { version: 1, text: '原文', tags: ['思考'], collectedAnswers: [], createdAt: '2026-11-23T00:00:00Z', updatedAt: '2026-11-23T00:00:00Z' } }

describe('personal writing session state', () => {
	it('retains dirty edits when another entry or capture page is opened', () => {
		beginPersonalEdit(note)
		const draft = personalEditorDraft(note.id)!
		expect(personalDraftDirty(draft)).toBe(false)
		setPersonalEditorDraft(note.id, { ...draft, text: '新的思考' })
		beginPersonalEdit({ ...note, document: { ...note.document, text: '外部更新' } })
		expect(personalEditorDraft(note.id)?.text).toBe('新的思考')
		expect(hasPersonalDrafts()).toBe(true)
		setPersonalEditorDraft(note.id, undefined)
		expect(hasPersonalDrafts()).toBe(false)
	})
	it('protects both quick capture and pending writes from app exit', () => {
		updateCaptureDraft({ text: '还没保存的念头' })
		expect(captureDraft().text).toBe('还没保存的念头')
		expect(hasPersonalDrafts()).toBe(true)
		updateCaptureDraft({ text: '', pending: true })
		expect(hasPersonalDrafts()).toBe(true)
		updateCaptureDraft({ pending: false })
		setPersonalDraftSaving(note.id, true)
		expect(hasPersonalDrafts()).toBe(true)
		setPersonalDraftSaving(note.id, false)
		expect(hasPersonalDrafts()).toBe(false)
	})
	it('deduplicates comma-separated tags and notifies mounted consumers', () => {
		let events = 0
		const stop = subscribePersonalDrafts(() => { events += 1 })
		expect(personalTags(' 思考，学习,思考\n个人 ')).toEqual(['思考', '学习', '个人'])
		updateCaptureDraft({ text: 'a' })
		stop()
		updateCaptureDraft({ text: '' })
		expect(events).toBe(1)
	})
})
