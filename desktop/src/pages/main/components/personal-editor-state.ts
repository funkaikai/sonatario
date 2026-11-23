import { useSyncExternalStore } from 'react'
import type { PersonalNote } from '~/lib/personal-workspace'

/** Session drafts outlive the page so opening another note never discards writing. */
export interface PersonalEditorDraft {
	title: string
	text: string
	tags: string
	baseTitle: string
	baseText: string
	baseTags: string[]
	baseUpdatedAt: string
	error: string
}

interface CaptureDraft {
	text: string
	pending: boolean
	error: string
	saved: string
}

const listeners = new Set<() => void>()
const drafts = new Map<string, PersonalEditorDraft>()
const saving = new Set<string>()
let capture: CaptureDraft = { text: '', pending: false, error: '', saved: '' }

function publish() { for (const listener of listeners) listener() }

export function subscribePersonalDrafts(listener: () => void): () => void {
	listeners.add(listener)
	return () => { listeners.delete(listener) }
}

export function personalTags(text: string): string[] {
	return [...new Set(text.split(/[,，\n]/u).map((tag) => tag.trim()).filter(Boolean))]
}

export function personalDraftDirty(draft: PersonalEditorDraft): boolean {
	return draft.title !== draft.baseTitle || draft.text !== draft.baseText
		|| JSON.stringify(personalTags(draft.tags)) !== JSON.stringify(draft.baseTags)
}

export function hasPersonalDrafts(): boolean {
	return capture.text.length > 0 || capture.pending || saving.size > 0 || [...drafts.values()].some(personalDraftDirty)
}

export function useHasPersonalDrafts(): boolean {
	return useSyncExternalStore(subscribePersonalDrafts, hasPersonalDrafts)
}

export function personalEditorDraft(id: string): PersonalEditorDraft | undefined { return drafts.get(id) }
export function setPersonalEditorDraft(id: string, draft: PersonalEditorDraft | undefined) {
	if (draft) drafts.set(id, draft)
	else drafts.delete(id)
	publish()
}

export function beginPersonalEdit(note: PersonalNote) {
	if (drafts.has(note.id)) return
	setPersonalEditorDraft(note.id, {
		title: note.title, text: note.document.text, tags: note.document.tags.join('，'),
		baseTitle: note.title, baseText: note.document.text, baseTags: note.document.tags,
		baseUpdatedAt: note.document.updatedAt, error: '',
	})
}

export function personalDraftSaving(id: string): boolean { return saving.has(id) }
export function setPersonalDraftSaving(id: string, pending: boolean) {
	if (pending) saving.add(id); else saving.delete(id)
	publish()
}

export function captureDraft(): CaptureDraft { return capture }
export function updateCaptureDraft(patch: Partial<CaptureDraft>) { capture = { ...capture, ...patch }; publish() }

export function useCaptureDraft() { return useSyncExternalStore(subscribePersonalDrafts, captureDraft) }
