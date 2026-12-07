// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCloudNotesSettings, requestCloudNotesEnable, requestCloudNoteSync, requestCloudNoteCancel, setCloudNoteStatus, useCloudNoteStatus, type CloudNotesSettings } from '~/lib/cloud-notes'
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

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => { resolve = done })
	return { promise, resolve }
}

function snapshot(title: string, text: string, revision = 1): CloudSnapshot {
	return { ...document, layout, title, body: text, original, revision, hash: `server-hash-${revision}` }
}

function fixture({ enabled = false, paused = false, linked = false, createReplyLost = false, hasReading, automatic = false }: {
	enabled?: boolean; paused?: boolean; linked?: boolean; createReplyLost?: boolean; hasReading?: boolean; automatic?: boolean
} = {}) {
	let settings: CloudNotesSettings = { ...(enabled ? bound : configured), paused }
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
	let checkGate: Promise<void> | undefined
	mocks.invoke.mockImplementation(async (command: string, args?: { request: Request; contents: string; projectId: string; connectionId: string }) => {
		switch (command) {
			case 'cloud_notes_get_settings': return { ...settings }
			case 'cloud_notes_set_space': settings = bound; return { ...settings }
			case 'cloud_notes_read_state': return JSON.stringify(journal)
			case 'cloud_notes_begin_stop': {
				journal.connectionId ??= args!.connectionId
				const link = journal.links[args!.projectId] ??= { operationId: crypto.randomUUID() }
				link.stop ??= { state: 'requested' }
				return undefined
			}
			case 'cloud_notes_clear_stop': {
				expect(journal.links[args!.projectId]?.stop?.state).toBe('stopped')
				delete journal.links[args!.projectId]
				return undefined
			}
			case 'cloud_notes_write_state': {
				const next: CloudNotesJournal = JSON.parse(args!.contents)
				for (const [id, link] of Object.entries(journal.links)) {
					if (link.stop && next.links[id] && !next.links[id].stop) next.links[id].stop = link.stop
				}
				journal = next
				return undefined
			}
			case 'load_illustrated_note': return illustrated
			case 'cloud_notes_execute': {
				const request = args!.request
				requests.push(request)
				switch (request.op) {
					case 'check': await checkGate; return { ...settings }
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
					case 'deleteDoc': return { deleted: true }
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
		holdCheck(gate: Promise<void>) { checkGate = gate },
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
	it('stops an unpublished article without calling Feishu, blocks automatic re-creation across restarts and permits explicit resync', async () => {
		const value = fixture({ enabled: true, hasReading: true })
		const before = await start(value)
		await act(() => requestCloudNoteCancel(value.job))
		expect(value.requests).toEqual([])
		expect(value.journal.links[PROJECT_ID].stop?.state).toBe('stopped')
		expect(before.result.current?.message).toBe('已取消排队，未创建飞书文档。')
		before.unmount()
		setCloudNoteStatus(PROJECT_ID, undefined)
		const view = await start(value)
		await waitFor(() => expect(view.result.current?.state).toBe('stopped'))
		value.editLocal('Changed after stopping')
		view.rerender()
		await act(async () => { window.dispatchEvent(new Event('focus')) })
		expect(value.requests).toEqual([])
		await act(() => requestCloudNoteSync(value.job))
		await waitFor(() => expect(view.result.current?.state).toBe('synced'))
		expect(value.requests.map((request) => request.op)).toEqual(['create', 'seed'])
	})

	it('retains the delete task when Feishu is still processing and queries it on explicit retry', async () => {
		const value = fixture({ enabled: true, linked: true, paused: true })
		await value.link(snapshot('Workshop', body))
		const view = await start(value)
		await waitFor(() => expect(view.result.current?.state).toBe('synced'))
		const invoke = mocks.invoke.getMockImplementation()!
		let finished = false
		const deletions: Request[] = []
		mocks.invoke.mockImplementation(async (command, args) => {
			if (args?.request?.op === 'deleteDoc') {
				deletions.push(args.request)
				return finished ? { deleted: true } : { deleted: false, taskId: 'task-1' }
			}
			return invoke(command, args)
		})
		await act(async () => { await expect(requestCloudNoteCancel(value.job)).rejects.toThrow('尚未确认') })
		expect(view.result.current?.state).toBe('stopError')
		expect(value.journal.links[PROJECT_ID].stop).toEqual({ state: 'requested', taskId: 'task-1' })
		expect(deletions.map(({ taskId }) => taskId)).toEqual([undefined, 'task-1'])
		finished = true
		await act(() => requestCloudNoteCancel(value.job))
		expect(deletions[2]).toMatchObject({ ...document, operationId: 'existing-link', taskId: 'task-1' })
		expect(value.journal.links[PROJECT_ID]).toEqual({ operationId: 'existing-link', stop: { state: 'stopped' }, path: PROJECT_PATH })
		expect(view.result.current?.state).toBe('stopped')
		expect(view.result.current?.url).toBeUndefined()
		expect(view.result.current?.message).toBe('飞书文档已删除，本地文稿已保留。')
		expect(view.result.current?.lastConfirmedAt).toBeUndefined()
	})

	it('does not delete when creation is uncertain or the project identity is duplicated', async () => {
		const value = fixture({ enabled: true, linked: true, paused: true })
		await value.link(snapshot('Workshop', body))
		const link = value.journal.links[PROJECT_ID]
		delete link.document
		delete link.baseline
		const view = await start(value)
		await act(async () => { await expect(requestCloudNoteCancel(value.job)).rejects.toThrow('不明确') })
		expect(value.requests.map((request) => request.op)).toEqual(['recoverDoc'])
		expect(view.result.current?.state).toBe('stopError')
		mocks.list.mockResolvedValue([{ path: PROJECT_PATH }, { path: '/duplicate-file' }])
		mocks.read.mockResolvedValue({ cloudNoteId: PROJECT_ID })
		await act(async () => { await expect(requestCloudNoteCancel(value.job)).rejects.toThrow('多个本机项目') })
		expect(value.requests.map((request) => request.op)).toEqual(['recoverDoc'])
	})

	it('finishes capturing an in-flight create and deletes that document before it can be seeded', async () => {
		const value = fixture({ enabled: true, hasReading: true })
		const view = await start(value)
		const gate = deferred<void>()
		const invoke = mocks.invoke.getMockImplementation()!
		let creating = false
		mocks.invoke.mockImplementation(async (command, args) => {
			if (args?.request?.op === 'create') { creating = true; await gate.promise }
			return invoke(command, args)
		})
		await act(() => requestCloudNoteSync(value.job))
		await waitFor(() => expect(creating).toBe(true))
		let stopped!: Promise<void>
		await act(async () => { stopped = requestCloudNoteCancel(value.job) })
		await waitFor(() => expect(value.journal.links[PROJECT_ID].stop?.state).toBe('requested'))
		expect(view.result.current?.state).toBe('stopping')
		await act(async () => { gate.resolve(); await stopped })
		expect(value.requests.map(({ op }) => op)).toEqual(['create', 'deleteDoc'])
		expect(value.requests[1]).toMatchObject(document)
		expect(view.result.current?.state).toBe('stopped')
	})

	it('restores a paused Wiki link with its last confirmed version and picture count', async () => {
		const value = fixture({ enabled: true, paused: true, linked: true })
		await value.link({ ...snapshot('Workshop', body), images: [{ afterLine: 1, blockId: 'b', token: 't' }] })
		value.journal.links[PROJECT_ID].lastConfirmedAt = 1700000000000
		value.journal.links[PROJECT_ID].publication = { key: 'archived-illustration', kind: 'illustrated' }
		const view = await start(value)
		await waitFor(() => expect(view.result.current).toMatchObject({ state: 'synced', kind: 'illustrated', confirmedImages: 1,
			lastConfirmedAt: 1700000000000, url: expect.any(String) }))
		expect(value.requests).toEqual([])
	})

	it('schedules one fresh comparison for local edits received during an in-flight read', async () => {
		const value = fixture({ enabled: true, linked: true })
		const remote = snapshot('Workshop', body)
		await value.link(remote)
		value.setRemote(remote)
		const view = await start(value)
		await waitFor(() => expect(view.result.current?.lastConfirmedAt).toBeDefined())
		const reads = () => value.requests.filter(({ op }) => op === 'read').length
		const initialReads = reads()
		const gate = deferred<void>()
		let blocked = false
		const invoke = mocks.invoke.getMockImplementation()!
		mocks.invoke.mockImplementation(async (command, args) => {
			if (command === 'cloud_notes_execute' && args.request.op === 'read' && !blocked) {
				blocked = true
				await gate.promise
			}
			return invoke(command, args)
		})
		await act(() => requestCloudNoteSync(value.job))
		await waitFor(() => expect(blocked).toBe(true))
		value.editLocal('First edit'); view.rerender()
		value.editLocal('Second edit'); view.rerender()
		await act(async () => gate.resolve())
		await waitFor(() => expect(view.result.current).toMatchObject({ state: 'attention', localBody: 'Second edit' }))
		expect(reads()).toBe(initialReads + 2)
	})

	it('opening a restored article with existing screenshots does not request another sync', async () => {
		const value = fixture({ enabled: true, linked: true })
		value.job.hydrated = true
		const remote = snapshot('Workshop', body)
		await value.link(remote)
		value.setRemote(remote)
		const view = await start(value)
		await waitFor(() => expect(view.result.current?.lastConfirmedAt).toBeDefined())
		const lookups = value.queue.prepareCloudNote as ReturnType<typeof vi.fn>
		const before = lookups.mock.calls.length
		value.finishIllustrations()
		view.rerender()
		await act(async () => {})
		expect(lookups).toHaveBeenCalledTimes(before)
		expect(view.result.current?.state).toBe('synced')
	})

	it('keeps confirmed notes visible during polling and promotes a manual request ahead of waiting checks', async () => {
		const value = fixture({ enabled: true, linked: true, hasReading: true })
		const remote = snapshot('Workshop', reading)
		await value.link(remote)
		value.setRemote(remote)
		const ids = [PROJECT_ID, 'd0b8ba58-e5be-4814-8169-8706498bff2e', 'e0b8ba58-e5be-4814-8169-8706498bff2e']
		const jobs = ids.map((cloudNoteId, index) => ({ ...value.job, id: `job-${index}`, cloudNoteId, savedPath: `/projects/${index}` }))
		for (const job of jobs) {
			setCloudNoteStatus(job.cloudNoteId, undefined)
			value.journal.links[job.cloudNoteId] = { ...value.journal.links[PROJECT_ID], path: job.savedPath,
				document: { ...document, docToken: job.cloudNoteId } }
		}
		const queue: TranscribeQueue = { ...value.queue, jobs, getCloudProject: (id) => jobs.find((job) => job.id === id),
			prepareCloudNote: async (id) => jobs.find((job) => job.id === id)!.cloudNoteId }
		mocks.read.mockImplementation(async (path: string) => jobs.find((job) => job.savedPath === path))
		const first = deferred<void>()
		const last = deferred<void>()
		const reads: string[] = []
		const invoke = mocks.invoke.getMockImplementation()!
		mocks.invoke.mockImplementation(async (command, args) => {
			if (command === 'cloud_notes_execute' && args.request.op === 'read') {
				const id = args.request.docToken
				reads.push(id)
				if (id === ids[0]) await first.promise
				if (id === ids[2]) await last.promise
			}
			return invoke(command, args)
		})
		await getCloudNotesSettings()
		const view = renderHook(() => {
			useCloudNoteSync(queue, '/projects')
			return [useCloudNoteStatus(jobs[0]), useCloudNoteStatus(jobs[1]), useCloudNoteStatus(jobs[2])]
		})
		await waitFor(() => expect(reads).toEqual([ids[0]]))
		expect(view.result.current.map((status) => status?.state)).toEqual(['synced', 'synced', 'synced'])
		expect(view.result.current[0]?.lastConfirmedAt).toBeUndefined()
		await act(() => requestCloudNoteSync(jobs[2]))
		expect(view.result.current[2]).toMatchObject({ state: 'queued', ahead: 1, url: expect.any(String) })
		await act(async () => first.resolve())
		await waitFor(() => expect(reads).toEqual([ids[0], ids[2]]))
		expect(view.result.current[2]).toMatchObject({ state: 'syncing', phase: 'compare' })
		await act(() => requestCloudNoteSync(jobs[2]))
		act(() => window.dispatchEvent(new Event('focus')))
		await act(async () => last.resolve())
		await waitFor(() => expect(view.result.current.every((status) => status?.lastConfirmedAt)).toBe(true))
		expect(reads).toEqual([ids[0], ids[2], ids[1]])
	})

	it('reports a manual request as queued immediately and syncing when its turn starts', async () => {
		const value = fixture({ enabled: true, linked: true, hasReading: true })
		const checked = snapshot('Workshop', reading)
		await value.link(checked)
		value.setRemote(checked)
		const view = await start(value)
		await waitFor(() => expect(view.result.current).toMatchObject({ state: 'synced', message: '飞书内容已是最新。' }))
		const check = deferred<void>()
		value.holdCheck(check.promise)
		let checking!: Promise<void>
		act(() => { checking = requestCloudNotesEnable('Workshop Wiki') })
		await waitFor(() => expect(value.requests.some(({ op }) => op === 'check')).toBe(true))
		const lookup = deferred<TranscriptRecord | null>()
		mocks.read.mockReturnValueOnce(lookup.promise)
		await act(() => requestCloudNoteSync(value.job))
		expect(view.result.current).toMatchObject({ state: 'queued', url: expect.any(String) })
		await act(async () => { check.resolve(); await checking })
		await waitFor(() => expect(view.result.current).toMatchObject({ state: 'syncing', url: expect.any(String) }))
		lookup.resolve({ version: 1, name: value.job.name, sourcePath: value.job.path,
			createdAt: new Date(0).toISOString(), segments: value.job.segments,
			note: value.job.note, cloudNoteId: value.job.cloudNoteId, readingDraft: value.job.readingDraft })
		await waitFor(() => expect(view.result.current).toMatchObject({ state: 'synced', message: '飞书内容已是最新。' }))
	})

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
		await waitFor(() => expect(first.result.current).toMatchObject({ state: 'attention', message: expect.stringContaining('待核对') }))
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
