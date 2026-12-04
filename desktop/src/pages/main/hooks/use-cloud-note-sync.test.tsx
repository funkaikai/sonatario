// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCloudNotesSettings, requestCloudNotesEnable, requestCloudNoteSync, setCloudNoteStatus, useCloudNoteStatus, type CloudNotesSettings } from '~/lib/cloud-notes'
import { snapshotBaseline, type CloudNotesJournal, type CloudSnapshot } from '~/lib/cloud-notes-state'
import { createNote } from '~/lib/notes'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import type { IllustratedNote } from '~/lib/illustrated-notes'
import type { TranscriptRecord } from '~/lib/transcripts-store'
import type { Job, TranscribeQueue } from './transcribe-queue-types'
import { useCloudNoteSync } from './use-cloud-note-sync'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), list: vi.fn(), read: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('~/lib/transcripts-store', () => ({ TRANSCRIPTS_CHANGED_EVENT: 'test:transcripts-changed', listTranscripts: mocks.list, readTranscript: mocks.read }))

const PROJECT_ID = '42da2d76-bf38-4dc5-960e-d89d3af2864e'
const PROJECT_PATH = '/projects/workshop/transcript.vibe.json'
const original = 'Original transcript with emoji 🔖'
const body = 'Saved note\n\nAnother paragraph'
const reading = 'Polished reading draft.\n\nAnother paragraph.'
const document = { spaceId: 'space-1', nodeToken: 'node-1', docToken: 'doc-1' }
const layout = { bodyHeadingId: 'body-heading', originalHeadingId: 'original-heading' }
const configured: CloudNotesSettings = { kind: 'larkCli', cliAvailable: true, configured: true, enabled: false, paused: false, connectionId: 'connection-1', accountId: 'account-1' }
const bound = { ...configured, enabled: true, spaceId: document.spaceId, spaceName: 'Workshop Wiki' }

type Request = Record<string, unknown> & { op: string }

function snapshot(title: string, text: string, revision = 1): CloudSnapshot {
	return { ...document, layout, title, body: text, original, revision, hash: `server-hash-${revision}` }
}

function fixture({ enabled = false, linked = false, createReplyLost = false, hasReading, automatic = false }: {
	enabled?: boolean; linked?: boolean; createReplyLost?: boolean; hasReading?: boolean; automatic?: boolean
} = {}) {
	let settings: CloudNotesSettings = enabled ? bound : configured
	let journal: CloudNotesJournal = { version: 1, links: {} }
	let job: Job = { id: 'selected', name: 'Workshop', path: '/workshop.wav', savedPath: PROJECT_PATH, status: 'done', progress: 100,
		segments: [{ text: original, start: 0, stop: 1 }], cloudNoteId: linked ? PROJECT_ID : undefined, cloudArchiveReady: automatic }
	job.note = createNote(job, body, [])
	let illustrated: IllustratedNote | null = null
	const illustrations: { notes: Record<string, IllustratedNote>; pending: Record<string, boolean> } = { notes: {}, pending: {} }
	let record: TranscriptRecord
	function saveToDisk() {
		record = { version: 1, name: job.name, sourcePath: job.path, createdAt: new Date(0).toISOString(),
			segments: job.segments, note: job.note, cloudNoteId: job.cloudNoteId, readingDraft: job.readingDraft }
	}
	function finishReading() {
		job = { ...job, readingDraft: { text: reading, source: readingSource(job.segments), agent: 'dsh', skillVersion: READING_SKILL_VERSION } }
		saveToDisk()
	}
	if (hasReading ?? !linked) finishReading()
	saveToDisk()
	const prepareCloudNote = vi.fn(async () => { job.cloudNoteId = PROJECT_ID; saveToDisk(); return PROJECT_ID })
	const applyCloudNote = vi.fn(async (_id: string, _expected: { title: string; body: string }, next: { title: string; body: string }) => {
		job = { ...job, name: next.title, note: createNote(job, next.body, job.note?.tags ?? []) }
		saveToDisk()
		return true
	})
	const queue = {
		get jobs() { return [job] },
		get selectedJob() { return job },
		getCloudProject: (id: string) => id === job.id ? job : undefined,
		prepareCloudNote,
		applyCloudNote,
	} as unknown as TranscribeQueue
	mocks.list.mockResolvedValue([{ path: PROJECT_PATH }])
	mocks.read.mockImplementation(async (path: string) => path === PROJECT_PATH ? structuredClone(record) : null)
	const requests: Request[] = []
	let remote: CloudSnapshot | undefined
	let createdWith: unknown
	mocks.invoke.mockImplementation(async (command: string, args?: { request: Request; contents: string }) => {
		switch (command) {
			case 'cloud_notes_get_settings': return { ...settings }
			case 'cloud_notes_set_space': settings = bound; return { ...settings }
			case 'cloud_notes_read_state': return JSON.stringify(journal)
			case 'cloud_notes_write_state': journal = JSON.parse(args!.contents); return undefined
			case 'load_illustrated_note': return illustrated
			case 'cloud_notes_execute': {
				const request = args!.request
				requests.push(request)
				switch (request.op) {
					case 'check': return { ...settings }
					case 'init': return { spaceId: document.spaceId, name: request.name, visibility: 'private' }
					case 'create': {
						if (createdWith !== undefined) throw new Error('Unexpected duplicate create')
						createdWith = request.operationId
						if (createReplyLost) throw { code: 'cloud_notes_result_unknown' }
						return document
					}
					case 'recoverDoc': return createdWith === request.operationId ? document : null
					case 'seed': {
						if (request.docToken !== document.docToken) throw new Error('Wrong document')
						const placements = request.illustrations as { afterLine: number }[] | undefined
						remote = { ...snapshot(String(request.title), String(request.body)), original: String(request.original),
							...(placements ? { images: placements.map(({ afterLine }, index) => ({ afterLine, blockId: `block-${index}`, token: `image-${index}` })), imageHash: 'images' } : {}) }
						return remote
					}
					case 'read': return remote
					case 'write': {
						remote = { ...remote!, title: String(request.title), body: String(request.body), revision: remote!.revision + 1 }
						return remote
					}
					default: throw new Error(`Unexpected operation ${request.op}`)
				}
			}
			default: throw new Error(`Unexpected command ${command}`)
		}
	})
	return {
		queue, requests, applyCloudNote, illustrations, finishReading,
		finishIllustrations() {
			illustrated = { version: 1, directory: '/projects/workshop/assets/gen-1', duration: 210, frames: [{ time: 20, image: 'frame-0001.jpg' }], limited: false }
			illustrations.notes = { selected: illustrated }
		},
		get job() { return job },
		get journal() { return journal },
		setRemote(next: CloudSnapshot) { remote = next },
		editLocal(body: string) { job = { ...job, note: createNote(job, body, []) }; saveToDisk() },
		async link(remote: CloudSnapshot) {
			journal.connectionId = configured.connectionId
			journal.links[PROJECT_ID] = { operationId: 'existing-link', path: PROJECT_PATH, attempted: true, document, baseline: await snapshotBaseline(remote) }
		},
	}
}

async function start(value: ReturnType<typeof fixture>) {
	await getCloudNotesSettings()
	return renderHook(() => {
		useCloudNoteSync(value.queue, '/projects', value.illustrations)
		return useCloudNoteStatus(value.job)
	})
}

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubGlobal('crypto', webcrypto)
	setCloudNoteStatus(PROJECT_ID, undefined)
	setCloudNoteStatus('selected', undefined)
})

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('cloud note synchronization', () => {
	it('archives the selected reading draft when a new private Wiki is enabled', async () => {
		const value = fixture()
		const view = await start(value)
		await act(() => requestCloudNotesEnable('Workshop Wiki'))
		await waitFor(() => expect(view.result.current?.state).toBe('synced'))
		expect(value.requests.filter(({ op }) => op === 'init')).toEqual([expect.objectContaining({ name: 'Workshop Wiki' })])
		expect(value.requests.filter(({ op }) => op === 'seed')).toEqual([expect.objectContaining({
			...document, title: 'Workshop', body: reading, original: '',
		})])
		expect(value.journal.initializing).toBeUndefined()
		expect(value.journal.links[PROJECT_ID].document).toEqual(document)
	})

	it('waits for generated material and prefers saved illustrations', async () => {
		const value = fixture({ enabled: true, hasReading: false, automatic: true })
		const view = await start(value)
		await waitFor(() => expect(view.result.current?.message).toContain('等待图文笔记或阅读稿'))
		expect(value.requests).toEqual([])
		value.finishReading()
		value.finishIllustrations()
		view.rerender()
		await waitFor(() => expect(view.result.current?.state).toBe('synced'))
		expect(value.requests.find(({ op }) => op === 'seed')).toMatchObject({ original: '', illustrations: [{ afterLine: 0, image: 'frame-0001.jpg' }] })
		expect(value.requests.find(({ op }) => op === 'seed')?.body).not.toBe(reading)
	})

	it('upgrades an unchanged legacy raw body in the existing Wiki document', async () => {
		const value = fixture({ enabled: true, linked: true, hasReading: true })
		const old = snapshot('Workshop', original)
		value.editLocal(original)
		value.setRemote(old)
		await value.link(old)
		const view = await start(value)
		await waitFor(() => expect(view.result.current?.state).toBe('synced'))
		expect(value.requests.find(({ op }) => op === 'write')).toMatchObject({ docToken: document.docToken, body: reading })
		expect(value.requests.some(({ op }) => op === 'create')).toBe(false)
	})

	it('recovers the original document after restart when the create response was lost', async () => {
		const value = fixture({ enabled: true, linked: true, createReplyLost: true, hasReading: true })
		const first = await start(value)
		await act(() => requestCloudNoteSync(value.job))
		await waitFor(() => expect(first.result.current?.state).toBe('error'))
		first.unmount()
		const reopened = await start(value)
		await waitFor(() => expect(reopened.result.current?.state).toBe('synced'))
		const creates = value.requests.filter(({ op }) => op === 'create')
		expect(creates).toHaveLength(1)
		expect(value.requests.find(({ op }) => op === 'recoverDoc')?.operationId).toBe(creates[0].operationId)
		expect(value.journal.links[PROJECT_ID].document).toEqual(document)
	})

	it('preserves divergent edits and requires confirmation of the new pair after a remote edit', async () => {
		const value = fixture({ enabled: true, linked: true })
		await value.link(snapshot('Workshop', body))
		value.editLocal('Local change')
		value.setRemote(snapshot('Workshop', 'Remote change', 2))
		const view = await start(value)
		await waitFor(() => expect(view.result.current).toMatchObject({ state: 'attention', localBody: 'Local change', remoteBody: 'Remote change' }))
		const beforeEdit = { localTitle: 'Workshop', localBody: 'Local change', remoteTitle: 'Workshop', remoteBody: 'Remote change' }
		expect(value.applyCloudNote).not.toHaveBeenCalled()
		value.setRemote(snapshot('Workshop', 'Remote changed again', 3))
		await act(() => requestCloudNoteSync(value.job, 'pull', beforeEdit))
		await waitFor(() => expect(view.result.current).toMatchObject({ state: 'attention', remoteBody: 'Remote changed again' }))
		expect(value.applyCloudNote).not.toHaveBeenCalled()
		await act(() => requestCloudNoteSync(value.job, 'pull', { ...beforeEdit, remoteBody: 'Remote changed again' }))
		await waitFor(() => expect(view.result.current?.state).toBe('synced'))
		expect(value.job.note?.text).toBe('Remote changed again')
		expect(value.job.segments[0].text).toBe(original)
		expect(value.requests.some(({ op }) => op === 'write')).toBe(false)
	})
})
