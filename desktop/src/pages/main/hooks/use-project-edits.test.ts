import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readingSource, READING_SKILL_VERSION, type ReadingDraft } from '~/lib/ai/reading-draft'
import type { Preference } from '~/providers/preference'
import type { TranscriptContent, TranscriptRecord } from '~/lib/transcripts-store'
import type { Job } from './transcribe-queue-types'
import { createProjectEdits } from './use-project-edits'
import type { ReadingAnnotation } from '~/lib/reading-annotations'
import { collectAnswer, createNote } from '~/lib/notes'

const store = vi.hoisted(() => ({
	records: new Map<string, TranscriptRecord>(),
	save: vi.fn(),
	rename: vi.fn(),
	write: vi.fn(),
	changed: vi.fn(),
}))

vi.mock('~/lib/transcripts-store', () => ({
	notifyTranscriptsChanged: () => store.changed(),
	saveTranscript: (...args: unknown[]) => store.save(...args),
	renameTranscript: (...args: unknown[]) => store.rename(...args),
	updateTranscriptContent: (...args: unknown[]) => store.write(...args),
}))

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => {
		resolve = done
	})
	return { promise, resolve }
}

const initialPath = '/projects/Original/transcript.vibe.json'
const segments = [{ start: 100, stop: 1200, text: '原来的内容。', speaker: 0 }]

function draft(job: Job): ReadingDraft {
	return { text: '整理后的阅读稿。', source: readingSource(job.segments, job.speakerNames), agent: 'codex', skillVersion: READING_SKILL_VERSION }
}

const annotation: ReadingAnnotation = {
	id: 'mark', text: '整理', color: 'yellow',
	startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 0 },
	endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 2 },
}

function setup(saved = true) {
	const jobsRef = {
		current: [
			{ id: 'job', name: 'Original', path: '/input.wav', status: 'done', progress: 100, segments, ...(saved ? { savedPath: initialPath } : {}) },
		] as Job[],
	}
	const preferenceRef = { current: { saveTranscripts: true, modelOptions: { lang: 'zh' }, modelPath: '/model' } as Preference }
	const patch = (id: string, changes: Partial<Job>) => {
		jobsRef.current = jobsRef.current.map((job) => (job.id === id ? { ...job, ...changes } : job))
	}
	const edits = createProjectEdits({ jobsRef, preferenceRef, patch })
	const flush = () => edits.serializeProjectOperation('job', async () => undefined)
	return { jobsRef, preferenceRef, edits, flush }
}

beforeEach(() => {
	store.records.clear()
	store.records.set(initialPath, { version: 1, name: 'Original', sourcePath: '/input.wav', createdAt: new Date(0).toISOString(), segments })
	store.save.mockReset()
	store.rename.mockReset()
	store.changed.mockReset()
	store.write.mockReset().mockImplementation(async (path: string, content: TranscriptContent) => {
		const previous = store.records.get(path)
		if (!previous) return false
		// Deliberately leave an asynchronous read/modify/write gap, as real filesystem I/O does.
		await Promise.resolve()
		store.records.set(path, { ...previous, ...content })
		return true
	})
})

describe('project edit persistence', () => {
	it('serializes first article identity before AI work and reuses it for concurrent tasks', async () => {
		const { edits, jobsRef } = setup()
		const [first, second] = await Promise.all([edits.prepareArticleUsage('job'), edits.prepareArticleUsage('job')])
		expect(first).toMatch(/^[0-9a-f-]{36}$/u)
		expect(second).toBe(first)
		expect(jobsRef.current[0].articleId).toBe(first)
		expect(store.records.get(initialPath)?.articleId).toBe(first)
		expect(store.write).toHaveBeenCalledOnce()
	})

	it('does not publish persistent article attribution if a legacy project write fails', async () => {
		const { edits, jobsRef } = setup()
		store.write.mockResolvedValueOnce(false)
		expect(await edits.prepareArticleUsage('job')).toBeUndefined()
		expect(jobsRef.current[0].articleId).toBeUndefined()
		expect(store.records.get(initialPath)?.articleId).toBeUndefined()
	})

	it('derives consecutive collected answers from the newest note inside the serialized lane', async () => {
		const { edits, jobsRef } = setup()
		const original = createNote(jobsRef.current[0], '我的笔记', [])
		await edits.setJobNote('job', original)
		const first = edits.setJobNote('job', (job) => collectAnswer(job.note!, '第一问', '第一答'))
		const second = edits.setJobNote('job', (job) => collectAnswer(job.note!, '第二问', '第二答'))
		const repeated = edits.setJobNote('job', (job) => collectAnswer(job.note!, '第一问', '第一答'))
		expect(await Promise.all([first, second, repeated])).toEqual([true, true, true])
		expect(jobsRef.current[0].note?.collectedAnswers).toHaveLength(2)
		expect(store.records.get(initialPath)?.note?.text).toBe('我的笔记\n\n## 第一问\n\n第一答\n\n## 第二问\n\n第二答')
	})

	it('keeps personal writing across source edits and regenerated drafts without modifying the source on note save', async () => {
		const { edits, jobsRef, flush } = setup()
		const original = [...jobsRef.current[0].segments]
		const note = createNote(jobsRef.current[0], '## 个人理解\n\n我的写作', ['学习'])
		expect(await edits.setJobNote('job', note)).toBe(true)
		expect(jobsRef.current[0].segments).toEqual(original)
		edits.updateSegmentText('job', 0, '修正来源')
		edits.setJobReadingDraft('job', draft(jobsRef.current[0]))
		await flush()
		expect(store.records.get(initialPath)?.note).toEqual(note)
		expect(jobsRef.current[0].note).toEqual(note)
	})

	it('retains a failed save in memory and reports false so the editor can retry', async () => {
		const { edits, jobsRef } = setup()
		const note = createNote(jobsRef.current[0], '不能丢失的编辑', [])
		store.write.mockResolvedValueOnce(false)
		expect(await edits.setJobNote('job', note)).toBe(false)
		expect(jobsRef.current[0].note).toEqual(note)
		expect(jobsRef.current[0].noteUnsaved).toBe(true)
		expect(store.records.get(initialPath)?.note).toBeUndefined()
		expect(await edits.setJobNote('job', note)).toBe(true)
		expect(jobsRef.current[0].noteUnsaved).toBe(false)
		expect(store.records.get(initialPath)?.note).toEqual(note)
		store.write.mockRejectedValueOnce(new Error('disk unavailable'))
		expect(await edits.setJobNote('job', { ...note, text: '再修改' })).toBe(false)
		expect(jobsRef.current[0].note?.text).toBe('再修改')
		expect(jobsRef.current[0].noteUnsaved).toBe(true)
	})

	it('does not clear a newer unsaved edit when an earlier note write finishes', async () => {
		const { edits, jobsRef } = setup()
		const ready = deferred<void>()
		const write = store.write.getMockImplementation()!
		store.write.mockImplementationOnce(async (...args: unknown[]) => {
			await ready.promise
			return write(...args)
		})
		const first = edits.setJobNote('job', createNote(jobsRef.current[0], '第一版', []))
		await vi.waitFor(() => expect(store.write).toHaveBeenCalledOnce())
		const latest = edits.setJobNote('job', createNote(jobsRef.current[0], '第二版', []))
		store.write.mockResolvedValueOnce(false)
		ready.resolve()
		expect(await first).toBe(true)
		expect(await latest).toBe(false)
		expect(jobsRef.current[0].note?.text).toBe('第二版')
		expect(jobsRef.current[0].noteUnsaved).toBe(true)
		expect(store.records.get(initialPath)?.note?.text).toBe('第一版')
	})

	it('reports an unsaved project as not durable and never replaces a valid note with invalid metadata', async () => {
		const { edits, jobsRef } = setup(false)
		const note = createNote(jobsRef.current[0], '暂未保存到磁盘', [])
		expect(await edits.setJobNote('job', note)).toBe(false)
		expect(jobsRef.current[0].note).toEqual(note)
		expect(await edits.setJobNote('job', { ...note, tags: ['x'.repeat(41)] })).toBe(false)
		expect(jobsRef.current[0].note).toEqual(note)
		expect(store.write).not.toHaveBeenCalled()
	})

	it('explicitly saves a note with automatic saving disabled and copies rather than removes staging media', async () => {
		const { edits, jobsRef, preferenceRef } = setup(false)
		preferenceRef.current = { ...preferenceRef.current, saveTranscripts: false }
		jobsRef.current[0].source = 'url'
		store.save.mockResolvedValueOnce({ recordPath: initialPath, mediaPath: '/projects/Original/audio.wav' })
		const note = createNote(jobsRef.current[0], '主动保存', ['学习'])
		expect(await edits.setJobNote('job', note)).toBe(true)
		expect(store.save).toHaveBeenCalledWith(expect.objectContaining({ moveSourceMedia: false, note, segments }))
		expect(jobsRef.current[0]).toMatchObject({ savedPath: initialPath, path: '/projects/Original/audio.wav', note, noteUnsaved: false })
		expect(store.records.get(initialPath)?.note).toEqual(note)
	})

	it('can retry an unsuccessful initial project save from the explicit note save action', async () => {
		const { edits, jobsRef } = setup(false)
		store.save.mockResolvedValueOnce(null)
		expect(await edits.persist(jobsRef.current[0], segments)).toBe(false)
		const note = createNote(jobsRef.current[0], '首次存盘失败后重试', [])
		store.save.mockResolvedValueOnce({ recordPath: initialPath, mediaPath: '/projects/Original/audio.wav' })
		expect(await edits.setJobNote('job', note)).toBe(true)
		expect(jobsRef.current[0].savedPath).toBe(initialPath)
		expect(store.records.get(initialPath)?.note).toEqual(note)
	})

	it('joins the initial save lane and retains the newest note even while media is copying', async () => {
		const { edits, jobsRef } = setup(false)
		const saved = deferred<{ recordPath: string; mediaPath: string }>()
		store.save.mockReturnValueOnce(saved.promise)
		const initial = edits.persist(jobsRef.current[0], segments)
		await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce())
		const first = createNote(jobsRef.current[0], '第一版', [])
		const saving = edits.setJobNote('job', first)
		const latest = createNote(jobsRef.current[0], '最新的第二版', ['编辑'])
		const next = edits.setJobNote('job', latest)
		saved.resolve({ recordPath: initialPath, mediaPath: '/projects/Original/audio.wav' })
		expect(await initial).toBe(true)
		expect(await Promise.all([saving, next])).toEqual([true, true])
		expect(store.records.get(initialPath)?.note).toEqual(latest)
	})

	it('writes personal notes at the newest path after a slow rename and preserves a simultaneous AI reply', async () => {
		const { edits, jobsRef, flush } = setup()
		const ready = deferred<void>()
		const renamedPath = '/projects/Final/transcript.vibe.json'
		store.rename.mockImplementation(async (path: string, name: string) => {
			await ready.promise
			store.records.set(renamedPath, { ...store.records.get(path)!, name })
			store.records.delete(path)
			return { path: renamedPath, name, createdAt: new Date(0) }
		})
		const renamed = edits.renameJob('job', 'Final')
		await vi.waitFor(() => expect(store.rename).toHaveBeenCalledOnce())
		const note = createNote(jobsRef.current[0], '我的笔记', [])
		const saved = edits.setJobNote('job', note)
		edits.setJobThread('job', [{ question: '问题', answer: '最新回答' }])
		ready.resolve()
		await renamed
		expect(await saved).toBe(true)
		await flush()
		expect(store.records.get(renamedPath)).toMatchObject({ note, thread: [{ question: '问题', answer: '最新回答' }] })
		expect(store.write.mock.calls.every(([path]) => path === renamedPath)).toBe(true)
	})

	it('includes collection identity in the initial durable project save', async () => {
		store.save.mockResolvedValue(null)
		const { edits, jobsRef } = setup(false)
		const collection = { platform: 'bilibili' as const, id: 'season:123:456', title: '合集标题', url: 'https://space.bilibili.com/123/lists/456?type=season', index: 2 }
		jobsRef.current[0].collection = collection
		await edits.persist(jobsRef.current[0], segments)
		expect(store.save).toHaveBeenCalledWith(expect.objectContaining({ collection }))
	})

	it.each([undefined, 'invalid date', '2026-11-07T08:00:00.000Z'])('saves a valid project creation time and tolerates legacy value %s', async (createdAt) => {
		store.save.mockResolvedValue(null)
		const { edits, jobsRef } = setup(false)
		jobsRef.current[0].createdAt = createdAt
		await edits.persist(jobsRef.current[0], segments)
		expect(store.save).toHaveBeenCalledWith(expect.objectContaining({
			createdAt: createdAt && createdAt !== 'invalid date' ? new Date(createdAt) : undefined,
		}))
	})

	it('supplements a slow initial save with an already completed draft, summary and thread', async () => {
		const saved = deferred<{ recordPath: string; mediaPath: string }>()
		store.save.mockReturnValue(saved.promise)
		const { edits, jobsRef, flush } = setup(false)
		edits.persist(jobsRef.current[0], segments)
		await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce())
		edits.updateSegmentText('job', 0, '手工修正的内容。')
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		edits.setJobSummary('job', '摘要')
		edits.setJobThread('job', [{ question: '问题', answer: '回答' }])
		saved.resolve({ recordPath: initialPath, mediaPath: '/projects/Original/audio.wav' })
		await flush()
		expect(store.records.get(initialPath)).toMatchObject({
			readingDraft,
			summary: '摘要',
			thread: [{ question: '问题', answer: '回答' }],
			segments: [{ ...segments[0], text: '手工修正的内容。' }],
		})
		expect(jobsRef.current[0].savedPath).toBe(initialPath)
	})

	it('serializes a slow rename with text, speaker and CLI result writes at the new path', async () => {
		const renameReady = deferred<void>()
		const renamedPath = '/projects/Final/transcript.vibe.json'
		store.rename.mockImplementation(async (path: string, name: string) => {
			await renameReady.promise
			store.records.set(renamedPath, { ...store.records.get(path)!, name })
			store.records.delete(path)
			return { path: renamedPath, name, mediaPath: '/projects/Final/audio.wav', createdAt: new Date(0) }
		})
		const { edits, jobsRef, flush } = setup()
		const rename = edits.renameJob('job', 'Final')
		await vi.waitFor(() => expect(store.rename).toHaveBeenCalledOnce())
		edits.updateSegmentText('job', 0, '校正后的内容。')
		edits.setSpeakerName('job', 0, '小王')
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		edits.setJobSummary('job', '摘要')
		edits.setJobThread('job', [{ question: '问题', answer: '回答' }])
		renameReady.resolve()
		expect(await rename).toBe(true)
		await flush()
		expect(store.records.has(initialPath)).toBe(false)
		expect(store.write.mock.calls.every(([path]) => path === renamedPath)).toBe(true)
		expect(store.records.get(renamedPath)).toMatchObject({
			name: 'Final',
			readingDraft,
			summary: '摘要',
			thread: [{ question: '问题', answer: '回答' }],
			speakerNames: { 0: '小王' },
			segments: [{ start: 100, stop: 1200, speaker: 0, text: '校正后的内容。' }],
		})
	})

	it.each(['text', 'speaker', 'name'] as const)('invalidates the draft when the source %s changes and rejects a late old result', async (field) => {
		const { edits, jobsRef, flush } = setup()
		const oldDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', oldDraft)
		await flush()
		if (field === 'text') edits.updateSegmentText('job', 0, '新的内容。')
		if (field === 'speaker') edits.setSegmentSpeaker('job', 0, 1)
		if (field === 'name') edits.setSpeakerName('job', 0, '新名字')
		edits.setJobReadingDraft('job', oldDraft)
		await flush()
		expect(jobsRef.current[0].readingDraft).toBeUndefined()
		expect(store.records.get(initialPath)?.readingDraft).toBeUndefined()
	})

	it('writes marks at the latest renamed path and retains draft and concurrent field edits', async () => {
		const { edits, jobsRef, flush } = setup()
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		await flush()
		const renameReady = deferred<void>()
		const renamedPath = '/projects/Marked/transcript.vibe.json'
		store.rename.mockImplementation(async (path: string, name: string) => {
			await renameReady.promise
			store.records.set(renamedPath, { ...store.records.get(path)!, name })
			store.records.delete(path)
			return { path: renamedPath, name, createdAt: new Date(0) }
		})
		const rename = edits.renameJob('job', 'Marked')
		await vi.waitFor(() => expect(store.rename).toHaveBeenCalledOnce())
		const marking = edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])
		edits.setJobSummary('job', '最新摘要')
		edits.setJobThread('job', [{ question: '问题', answer: '回答' }])
		renameReady.resolve()
		await rename
		expect(await marking).toBe(true)
		await flush()
		expect(store.records.get(renamedPath)).toMatchObject({
			readingDraft: { ...readingDraft, annotations: [annotation] },
			summary: '最新摘要', thread: [{ question: '问题', answer: '回答' }], segments,
		})
		expect(jobsRef.current[0].readingDraft?.text).toBe(readingDraft.text)
		expect(await edits.setJobReadingAnnotations('job', readingDraft.text, [])).toBe(true)
		expect(store.records.get(renamedPath)?.readingDraft?.annotations).toBeUndefined()
	})

	it('applies speaker attribution to a previewed draft and keeps newly added marks', async () => {
		const { edits, jobsRef, flush } = setup()
		const previewed = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', previewed)
		await flush()
		const marking = edits.setJobReadingAnnotations('job', previewed.text, [annotation])
		const attribution = { candidates: [], roles: [], unassignedCandidates: [], unresolvedSpeakers: [], unattributedSegmentCount: 0, confirmedNames: { 0: 'Alice' } }
		expect(edits.setJobReadingSpeakerAttribution('job', previewed, attribution)).toBe(true)
		expect(await marking).toBe(true)
		await flush()
		expect(store.records.get(initialPath)?.readingDraft).toEqual({ ...previewed, annotations: [annotation], speakerAttribution: attribution })
		expect(edits.setJobReadingSpeakerAttribution('job', previewed, attribution)).toBe(false)
	})

	it('rejects an old queued selection after the draft is regenerated', async () => {
		const { edits, jobsRef, flush } = setup()
		const oldDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', oldDraft)
		await flush()
		const ready = deferred<void>()
		const blocking = edits.serializeProjectOperation('job', () => ready.promise)
		const marking = edits.setJobReadingAnnotations('job', oldDraft.text, [annotation])
		const nextDraft: ReadingDraft = { ...oldDraft, text: '重新生成的文稿。', agent: 'claude' }
		edits.setJobReadingDraft('job', nextDraft)
		ready.resolve()
		await blocking
		expect(await marking).toBe(false)
		await flush()
		expect(jobsRef.current[0].readingDraft).toEqual(nextDraft)
		expect(store.records.get(initialPath)?.readingDraft).toEqual(nextDraft)
	})

	it('rejects invalid anchors and outdated source without changing original text or metadata', async () => {
		const { edits, jobsRef, flush } = setup()
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		await flush()
		expect(await edits.setJobReadingAnnotations('job', readingDraft.text, [{ ...annotation, text: '不匹配' }])).toBe(false)
		expect(jobsRef.current[0].readingDraft).toEqual(readingDraft)
		jobsRef.current[0] = { ...jobsRef.current[0], segments: [{ ...segments[0], text: '新原文。' }] }
		expect(await edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])).toBe(false)
		expect(store.records.get(initialPath)?.readingDraft).toEqual(readingDraft)
		expect(await edits.setJobReadingAnnotations('missing', readingDraft.text, [annotation])).toBe(false)
	})

	it('merges marks into the latest matching draft metadata after a queued operation', async () => {
		const { edits, jobsRef, flush } = setup()
		const initial = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', initial)
		await flush()
		const ready = deferred<void>()
		const blocking = edits.serializeProjectOperation('job', () => ready.promise)
		const marking = edits.setJobReadingAnnotations('job', initial.text, [annotation])
		const latest: ReadingDraft = { ...initial, agent: 'gemini' }
		edits.setJobReadingDraft('job', latest)
		ready.resolve()
		await blocking
		expect(await marking).toBe(true)
		await flush()
		expect(store.records.get(initialPath)?.readingDraft).toEqual({ ...latest, annotations: [annotation] })
	})

	it('retains an in-memory mark but reports a failed disk write for retry', async () => {
		const { edits, jobsRef, flush } = setup()
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		await flush()
		store.write.mockResolvedValueOnce(false)
		expect(await edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])).toBe(false)
		expect(jobsRef.current[0].readingDraft?.annotations).toEqual([annotation])
		expect(store.records.get(initialPath)?.readingDraft?.annotations).toBeUndefined()
		expect(await edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])).toBe(true)
		expect(store.records.get(initialPath)?.readingDraft?.annotations).toEqual([annotation])
	})

	it('updates marks immediately and merges queued snapshots without refreshing recents', async () => {
		const { edits, jobsRef, flush } = setup()
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		await flush()
		store.write.mockClear()
		store.changed.mockClear()
		const ready = deferred<void>()
		const blocking = edits.serializeProjectOperation('job', () => ready.promise)
		const first = edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])
		expect(jobsRef.current[0].readingDraft?.annotations).toEqual([annotation])
		const second = edits.setJobReadingAnnotations('job', readingDraft.text, [{ ...annotation, color: 'red' }])
		const cleared = edits.setJobReadingAnnotations('job', readingDraft.text, [])
		expect(second).toBe(first)
		expect(cleared).toBe(first)
		expect(jobsRef.current[0].readingDraft?.annotations).toBeUndefined()
		expect(store.write).not.toHaveBeenCalled()
		ready.resolve()
		await blocking
		expect(await Promise.all([first, second, cleared])).toEqual([true, true, true])
		expect(store.write).toHaveBeenCalledOnce()
		expect(store.records.get(initialPath)?.readingDraft?.annotations).toBeUndefined()
		expect(store.changed).not.toHaveBeenCalled()
	})

	it('coalesces subsequent marks while an earlier disk write is already running', async () => {
		const { edits, jobsRef, flush } = setup()
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		await flush()
		const ready = deferred<void>()
		const write = store.write.getMockImplementation()!
		store.write.mockClear().mockImplementationOnce(async (...args: unknown[]) => {
			await ready.promise
			return write(...args)
		})
		const first = edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])
		await vi.waitFor(() => expect(store.write).toHaveBeenCalledOnce())
		const next = edits.setJobReadingAnnotations('job', readingDraft.text, [{ ...annotation, color: 'red' }])
		const latest = edits.setJobReadingAnnotations('job', readingDraft.text, [{ ...annotation, color: 'blue', bold: true }])
		expect(next).not.toBe(first)
		expect(next).toBe(latest)
		expect(jobsRef.current[0].readingDraft?.annotations).toEqual([{ ...annotation, color: 'blue', bold: true }])
		ready.resolve()
		expect(await Promise.all([first, next, latest])).toEqual([true, true, true])
		expect(store.write).toHaveBeenCalledTimes(2)
		expect(store.records.get(initialPath)?.readingDraft?.annotations).toEqual([{ ...annotation, color: 'blue', bold: true }])
	})

	it('reports rejected writes as false and allows the next mark to be saved', async () => {
		const { edits, jobsRef, flush } = setup()
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		await flush()
		store.write.mockRejectedValueOnce(new Error('disk unavailable'))
		expect(await edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])).toBe(false)
		expect(jobsRef.current[0].readingDraft?.annotations).toEqual([annotation])
		expect(await edits.setJobReadingAnnotations('job', readingDraft.text, [{ ...annotation, bold: true }])).toBe(true)
		expect(store.records.get(initialPath)?.readingDraft?.annotations).toEqual([{ ...annotation, bold: true }])
	})

	it('keeps queued marks through the first project save without requiring a component flush', async () => {
		const { edits, jobsRef, flush } = setup(false)
		const saved = deferred<{ recordPath: string; mediaPath: string }>()
		store.save.mockReturnValueOnce(saved.promise)
		const initialSave = edits.persist(jobsRef.current[0], segments)
		await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce())
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		const marked = edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])
		const changed = edits.setJobReadingAnnotations('job', readingDraft.text, [{ ...annotation, color: 'red' }])
		expect(jobsRef.current[0].readingDraft?.annotations).toEqual([{ ...annotation, color: 'red' }])
		saved.resolve({ recordPath: initialPath, mediaPath: '/projects/Original/audio.wav' })
		expect(await initialSave).toBe(true)
		expect(await Promise.all([marked, changed])).toEqual([true, true])
		await flush()
		expect(store.records.get(initialPath)?.readingDraft?.annotations).toEqual([{ ...annotation, color: 'red' }])
	})

	it('supersedes an old pending batch with marks for a regenerated draft', async () => {
		const { edits, jobsRef, flush } = setup()
		const readingDraft = draft(jobsRef.current[0])
		edits.setJobReadingDraft('job', readingDraft)
		await flush()
		store.write.mockClear()
		const ready = deferred<void>()
		const blocking = edits.serializeProjectOperation('job', () => ready.promise)
		const stale = edits.setJobReadingAnnotations('job', readingDraft.text, [annotation])
		const nextDraft = { ...readingDraft, text: '重写后的阅读稿。' }
		edits.setJobReadingDraft('job', nextDraft)
		const nextAnnotation = { ...annotation, text: '重写' }
		const current = edits.setJobReadingAnnotations('job', nextDraft.text, [nextAnnotation])
		ready.resolve()
		await blocking
		expect(await stale).toBe(false)
		expect(await current).toBe(true)
		await flush()
		expect(store.records.get(initialPath)?.readingDraft).toEqual({ ...nextDraft, annotations: [nextAnnotation] })
		expect(store.write.mock.calls.every(([, content]) => content.readingDraft.text === nextDraft.text)).toBe(true)
	})
})
