import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
	emptyPersonalWorkspace, editedPersonalNote, newActionTask, newPersonalNote, organizedPersonalNote, PersonalWorkspaceError, toggledActionTask,
	type CreatePersonalNoteInput, type PersonalNote, type PersonalNoteUpdate, type TaskSource, type WorkspaceData,
} from '~/lib/personal-workspace'
import { mutatePersonalWorkspace, readPersonalWorkspace } from '~/lib/personal-workspace-store'

type PersonalWorkspaceTab = 'inbox' | 'actions'
export type PersonalWorkspaceSection = PersonalWorkspaceTab | 'note' | null
export interface PersonalWorkspaceNavigation {
	data: WorkspaceData
	loading: boolean
	error: string
	reload: () => Promise<void>
	section: PersonalWorkspaceSection
	usageOpen: boolean
	toggleUsage: () => void
	show: (section: PersonalWorkspaceTab) => void
	close: () => void
	selectedNoteId: string | null
	openNote: (id: string) => void
	createNote: (input: CreatePersonalNoteInput) => Promise<PersonalNote>
	updateNote: (id: string, input: PersonalNoteUpdate, expectedUpdatedAt: string) => Promise<PersonalNote>
	organizeNote: (id: string) => Promise<void>
	createTask: (text: string, source?: TaskSource) => Promise<void>
	toggleTask: (id: string) => Promise<void>
}
export type { CreatePersonalNoteInput, PersonalNoteUpdate } from '~/lib/personal-workspace'
const PersonalWorkspaceContext = createContext<PersonalWorkspaceNavigation | null>(null)

export function PersonalWorkspaceProvider({ children, initialSection = null }: { children: ReactNode; initialSection?: PersonalWorkspaceSection }) {
	const [data, setData] = useState<WorkspaceData>(emptyPersonalWorkspace)
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState('')
	const [section, setSection] = useState<PersonalWorkspaceSection>(initialSection)
	const [usageOpen, setUsageOpen] = useState(false)
	const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null)
	const live = useRef(true)
	const ready = useRef(false)
	const generation = useRef(0)
	const revision = useRef(0)
	const reload = useCallback(async () => {
		const request = ++generation.current
		const initialRevision = revision.current
		ready.current = false
		if (live.current) { setLoading(true); setError('') }
		try {
			const loaded = await readPersonalWorkspace()
			if (!live.current || request !== generation.current) return
			if (initialRevision === revision.current) setData(loaded)
			ready.current = true
		} catch (failure) {
			if (live.current && request === generation.current) setError(failure instanceof Error ? failure.message : '个人空间加载失败，请重新加载。')
		} finally { if (live.current && request === generation.current) setLoading(false) }
	}, [])
	useEffect(() => { live.current = true; void reload(); return () => { live.current = false; ready.current = false; generation.current += 1 } }, [reload])
	const change = useCallback(async <T,>(mutate: (current: WorkspaceData) => { data: WorkspaceData; result: T }): Promise<T> => {
		if (!ready.current) throw new PersonalWorkspaceError('not_ready', '个人空间尚未加载成功，请重新加载后再保存；本次输入仍保留。')
		try {
			const next = await mutatePersonalWorkspace(mutate)
			revision.current += 1
			if (live.current) { setData(next.data); if (ready.current) setError('') }
			return next.result
		} catch (failure) {
			if (failure instanceof PersonalWorkspaceError && failure.code === 'read') {
				ready.current = false
				if (live.current) setError(failure.message)
			}
			throw failure
		}
	}, [])
	const createNote = useCallback((input: CreatePersonalNoteInput) => change((current) => {
		const note = newPersonalNote(current, input)
		return { data: current.notes.some((item) => item.id === note.id) ? current : { ...current, notes: [...current.notes, note] }, result: note }
	}), [change])
	const updateNote = useCallback((id: string, input: PersonalNoteUpdate, expectedUpdatedAt: string) => change((current) => {
		const note = editedPersonalNote(current, id, input, expectedUpdatedAt)
		return { data: { ...current, notes: current.notes.map((item) => item.id === id ? note : item) }, result: note }
	}), [change])
	const organizeNote = useCallback((id: string) => change((current) => {
		const note = organizedPersonalNote(current, id)
		return { data: { ...current, notes: current.notes.map((item) => item.id === id ? note : item) }, result: undefined }
	}), [change])
	const createTask = useCallback((text: string, source?: TaskSource) => change((current) => ({ data: { ...current, tasks: [...current.tasks, newActionTask(current, text, source)] }, result: undefined })), [change])
	const toggleTask = useCallback((id: string) => change((current) => {
		const task = toggledActionTask(current, id)
		return { data: { ...current, tasks: current.tasks.map((item) => item.id === id ? task : item) }, result: undefined }
	}), [change])
	const navigate = useCallback((next: PersonalWorkspaceSection) => { setUsageOpen(false); setSection(next) }, [])
	const toggleUsage = useCallback(() => setUsageOpen(open => !open), [])
	const close = useCallback(() => navigate(null), [navigate])
	const openNote = useCallback((id: string) => { setSelectedNoteId(id); navigate('note') }, [navigate])
	return <PersonalWorkspaceContext.Provider value={{ data, loading, error, reload, section, usageOpen, toggleUsage, show: navigate, close, selectedNoteId, openNote,
		createNote, updateNote, organizeNote, createTask, toggleTask }}>{children}</PersonalWorkspaceContext.Provider>
}

export function usePersonalWorkspace() {
	const value = useContext(PersonalWorkspaceContext)
	if (!value) throw new Error('usePersonalWorkspace requires PersonalWorkspaceProvider')
	return value
}
export function useOptionalPersonalWorkspace() { return useContext(PersonalWorkspaceContext) }
