/** Unsaved editor drafts live outside the reader so switching tabs never discards them. */
export interface NoteEditorDraft {
	text: string
	tags: string
	baseText: string
	baseTags: string[]
	baseNote?: string
}

const drafts = new Map<string, NoteEditorDraft>()
const listeners = new Set<() => void>()
const saving = new Set<string>()
export const NOTE_DRAFT_CHANGED_EVENT = 'sonatario:note-dirty-changed'

export function noteDraftDirty(draft: NoteEditorDraft): boolean {
	return draft.text !== draft.baseText || JSON.stringify(splitNoteTags(draft.tags)) !== JSON.stringify(draft.baseTags)
}

export function splitNoteTags(text: string): string[] {
	return [...new Set(text.split(/[,，\n]/u).map((tag) => tag.trim()).filter(Boolean))]
}

export function noteDraftSaving(id: string): boolean { return saving.has(id) }
export function setNoteDraftSaving(id: string, pending: boolean) {
	if (pending) saving.add(id); else saving.delete(id)
	for (const listener of listeners) listener()
}

export function noteEditorDraft(id: string): NoteEditorDraft | undefined { return drafts.get(id) }
export function hasUnsavedNoteDrafts(): boolean { return [...drafts.values()].some(noteDraftDirty) }
export function noteHasUnsavedDraft(id: string): boolean {
	const draft = drafts.get(id)
	return Boolean(draft && noteDraftDirty(draft))
}
export function subscribeNoteDrafts(listener: () => void): () => void {
	listeners.add(listener)
	return () => { listeners.delete(listener) }
}

export function setNoteEditorDraft(id: string, draft: NoteEditorDraft | undefined) {
	if (draft) drafts.set(id, draft)
	else drafts.delete(id)
	for (const listener of listeners) listener()
	window.dispatchEvent(new CustomEvent(NOTE_DRAFT_CHANGED_EVENT, { detail: { dirty: hasUnsavedNoteDrafts() } }))
}
