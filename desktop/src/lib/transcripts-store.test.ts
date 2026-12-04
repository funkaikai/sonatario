import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({
	files: new Map<string, string | Uint8Array>(),
	directories: new Set<string>(),
	failCopies: false,
	failWrites: 0,
	reads: [] as string[],
	failRemoves: new Set<string>(),
	failReadDirs: new Set<string>(),
}))

vi.mock('@tauri-apps/api/path', async () => {
	const path = await import('node:path')
	return {
		documentDir: async () => '/documents',
		join: async (...parts: string[]) => path.posix.join(...parts),
		dirname: async (value: string) => path.posix.dirname(value),
		basename: async (value: string) => path.posix.basename(value),
	}
})

vi.mock('@tauri-apps/plugin-fs', () => ({
	exists: async (path: string) => disk.files.has(path) || disk.directories.has(path),
	mkdir: async (path: string, options?: { recursive?: boolean }) => {
		if (disk.directories.has(path) && !options?.recursive) throw new Error(`exists: ${path}`)
		disk.directories.add(path)
	},
	writeTextFile: async (path: string, value: string) => {
		if (disk.failWrites > 0) {
			disk.failWrites -= 1
			throw new Error('disk full')
		}
		disk.files.set(path, value)
	},
	readTextFile: async (path: string) => {
		disk.reads.push(path)
		const value = disk.files.get(path)
		if (typeof value !== 'string') throw new Error(`not text: ${path}`)
		return value
	},
	copyFile: async (source: string, target: string) => {
		if (disk.failCopies) throw new Error('copy failed')
		const value = disk.files.get(source)
		if (value === undefined) throw new Error(`missing: ${source}`)
		disk.files.set(target, value)
	},
	rename: async (source: string, target: string) => {
		if (disk.directories.has(source)) {
			if (disk.directories.has(target)) throw new Error(`exists: ${target}`)
			disk.directories.delete(source)
			disk.directories.add(target)
			for (const directory of [...disk.directories]) {
				if (!directory.startsWith(`${source}/`)) continue
				disk.directories.delete(directory)
				disk.directories.add(`${target}${directory.slice(source.length)}`)
			}
			for (const [path, value] of [...disk.files]) {
				if (!path.startsWith(`${source}/`)) continue
				disk.files.delete(path)
				disk.files.set(`${target}${path.slice(source.length)}`, value)
			}
			return
		}
		const value = disk.files.get(source)
		if (value === undefined) throw new Error(`missing: ${source}`)
		disk.files.set(target, value)
		disk.files.delete(source)
	},
	remove: async (path: string, options?: { recursive?: boolean }) => {
		if (disk.failRemoves.has(path)) throw new Error('remove failed')
		disk.files.delete(path)
		if (options?.recursive) {
			for (const file of [...disk.files.keys()]) if (file.startsWith(`${path}/`)) disk.files.delete(file)
			for (const directory of [...disk.directories]) if (directory === path || directory.startsWith(`${path}/`)) disk.directories.delete(directory)
		}
	},
	readDir: async (path: string) => {
		if (disk.failReadDirs.has(path)) throw new Error('Permission denied (os error 13)')
		if (disk.files.has(path)) throw new Error(`not a directory: ${path}`)
		const prefix = `${path}/`
		const children = new Map<string, boolean>()
		for (const directory of disk.directories) {
			const relative = directory.startsWith(prefix) ? directory.slice(prefix.length) : ''
			if (relative && !relative.includes('/')) children.set(relative, true)
		}
		for (const file of disk.files.keys()) {
			const relative = file.startsWith(prefix) ? file.slice(prefix.length) : ''
			if (relative && !relative.includes('/')) children.set(relative, false)
		}
		return [...children].map(([name, isDirectory]) => ({ name, isDirectory }))
	},
}))

import {
	publicSourceUrl,
	listTranscripts,
	readTranscript,
	renameTranscript,
	resolveProjectAudio,
	saveTranscript,
	transcriptsFolder,
	updateTranscriptContent,
	updateTranscriptSegments,
	updateTranscriptSpeakerNames,
	deleteTranscript,
} from './transcripts-store'
import { writeTranscriptGrouping, readTranscriptGrouping } from './transcript-grouping'
import { readingSource, READING_SKILL_VERSION, type ReadingDraft } from './ai/reading-draft'
import type { ReadingAnnotation } from './reading-annotations'
import type { CollectionMembership } from './media-collection'
import type { SubtitleTranscriptionSource } from './transcription-source'
import { createNote } from './notes'

const createdAt = new Date(2026, 7, 26, 10, 20, 30)
const segments = [{ start: 0, stop: 100, text: 'Hello' }]

beforeEach(() => {
	disk.files.clear()
	disk.directories.clear()
	disk.failCopies = false
	disk.failWrites = 0
	disk.reads.length = 0
	disk.failRemoves.clear()
	disk.failReadDirs.clear()
})

describe('personal note persistence', () => {
	it('retains article identity through saving, edits and rename without claiming legacy history', async () => {
		const articleId = '11111111-1111-4111-8111-111111111111'
		const saved = await saveTranscript({ articleId, name: 'Article', sourcePath: '', segments, createdAt })
		expect((await readTranscript(saved!.recordPath))?.articleId).toBe(articleId)
		await updateTranscriptContent(saved!.recordPath, { summary: 'Summary' })
		const renamed = await renameTranscript(saved!.recordPath, 'New title')
		expect((await readTranscript(renamed!.path))?.articleId).toBe(articleId)
		expect(await updateTranscriptContent(renamed!.path, { articleId: '22222222-2222-4222-8222-222222222222' })).toBe(false)
		const legacy = { ...(await readTranscript(renamed!.path))! }
		delete legacy.articleId
		disk.files.set(renamed!.path, JSON.stringify(legacy))
		expect((await readTranscript(renamed!.path))?.articleId).toBeUndefined()
		expect(await updateTranscriptContent(renamed!.path, { articleId })).toBe(true)
		expect((await readTranscript(renamed!.path))?.articleId).toBe(articleId)
	})

	it('adds a note to an old project without changing original evidence and retains it through rename', async () => {
		const saved = await saveTranscript({ name: 'Original', sourcePath: '', createdAt, segments })
		const path = saved!.recordPath
		const original = await readTranscript(path)
		expect(original?.note).toBeUndefined()
		const note = createNote(original!, '## 自己的笔记\n\n内容。', ['学习'], createdAt)
		expect(await updateTranscriptContent(path, { note })).toBe(true)
		expect(await updateTranscriptSegments(path, [{ ...segments[0], text: '修正后的转录' }])).toBe(true)
		const renamed = await renameTranscript(path, 'New title')
		expect((await readTranscript(renamed!.path))?.note).toEqual(note)
		expect((await readTranscript(renamed!.path))?.segments[0].text).toBe('修正后的转录')
	})
	it('retains empty personal text in a saved project and rejects invalid updates without wiping it', async () => {
		const note = createNote({ segments }, '', [], createdAt)
		const saved = await saveTranscript({ name: 'Empty note', sourcePath: '', createdAt, segments, note })
		expect((await readTranscript(saved!.recordPath))?.note?.text).toBe('')
		expect(await updateTranscriptContent(saved!.recordPath, { note: { ...note, tags: ['x'.repeat(41)] } })).toBe(false)
		expect((await readTranscript(saved!.recordPath))?.note).toEqual(note)
	})
	it('ignores a corrupt optional note while preserving a usable legacy transcript', async () => {
		const folder = await transcriptsFolder()
		const path = `${folder}/Legacy-20260826-102030.vibe.json`
		disk.files.set(path, JSON.stringify({ version: 1, name: 'Legacy', sourcePath: '', segments, note: { version: 1, text: 'broken' } }))
		const record = await readTranscript(path)
		expect(record?.note).toBeUndefined()
		expect(record?.segments).toEqual(segments)
	})
})

describe('illustrated project attachments', () => {
	async function legacyNote() {
		const folder = await transcriptsFolder()
		const path = `${folder}/图文-20260826-102030.vibe.json`
		disk.files.set(path, JSON.stringify({ version: 1, name: '图文', sourcePath: '', segments }))
		const directory = `${path}.illustrated-notes`
		disk.directories.add(directory)
		disk.directories.add(`${directory}/generation`)
		disk.files.set(`${directory}/current.json`, '"generation"')
		disk.files.set(`${directory}/generation/frame-0001.jpg`, new Uint8Array([1, 2, 3]))
		return { path, directory }
	}

	it('moves legacy images with the record and removes them on explicit project deletion', async () => {
		const { path, directory } = await legacyNote()
		const renamed = await renameTranscript(path, '新的图文')
		expect(renamed).not.toBeNull()
		expect(disk.directories.has(directory)).toBe(false)
		expect(disk.files.get(`${renamed!.path}.illustrated-notes/generation/frame-0001.jpg`)).toEqual(new Uint8Array([1, 2, 3]))
		expect(await deleteTranscript(renamed!.path)).toBe(true)
		expect([...disk.files.keys()]).toEqual([])
		expect(disk.directories.has(`${renamed!.path}.illustrated-notes`)).toBe(false)
	})

	it('restores the original image directory if a legacy rename cannot remove its old record', async () => {
		const { path, directory } = await legacyNote()
		disk.failRemoves.add(path)
		expect(await renameTranscript(path, '失败的改名')).toBeNull()
		expect(disk.files.has(path)).toBe(true)
		expect(disk.files.get(`${directory}/generation/frame-0001.jpg`)).toEqual(new Uint8Array([1, 2, 3]))
		expect([...disk.files.keys()].every((item) => item === path || item.startsWith(`${directory}/`))).toBe(true)
	})
})

describe('manual grouping separate from media provenance', () => {
	const grouping = { group: { id: 'collection:bilibili:parts:BV1Apsg6vEhi', title: '目标组' }, order: 9 }
	it('lists and reopens a manually moved project while retaining its source collection and all body fields', async () => {
		const collection: CollectionMembership = { platform: 'bilibili', id: 'season:123:456', title: '原合集',
			url: 'https://space.bilibili.com/123/lists/456?type=season', index: 3 }
		const saved = await saveTranscript({ name: '视频', sourcePath: '', collection, segments, createdAt })
		await updateTranscriptContent(saved!.recordPath, { summary: '摘要', thread: [{ question: '问', answer: '答' }] })
		const original = disk.files.get(saved!.recordPath)
		await writeTranscriptGrouping(saved!.recordPath, grouping)
		expect(disk.files.get(saved!.recordPath)).toBe(original)
		disk.reads.length = 0
		expect(await listTranscripts()).toEqual([expect.objectContaining({ path: saved!.recordPath, grouping, collection })])
		expect(disk.reads).not.toContain(saved!.recordPath)
		await updateTranscriptContent(saved!.recordPath, { summary: '新摘要' })
		const renamed = await renameTranscript(saved!.recordPath, '新标题')
		expect(renamed?.grouping).toEqual(grouping)
		expect((await listTranscripts())[0].grouping).toEqual(grouping)
		expect(await readTranscript(renamed!.path)).toMatchObject({ collection, segments, summary: '新摘要', thread: [{ question: '问', answer: '答' }] })
		await deleteTranscript(renamed!.path)
		expect([...disk.files.keys()]).toEqual([])
	})

	it('retains explicit ungrouping for legacy records through rename and deletes its sidecar', async () => {
		const folder = await transcriptsFolder()
		const path = `${folder}/旧记录-20260826-102030.vibe.json`
		disk.files.set(path, JSON.stringify({ version: 1, name: '旧记录', sourcePath: '', segments, createdAt: createdAt.toISOString() }))
		await writeTranscriptGrouping(path, { group: null, order: 0 })
		expect((await listTranscripts())[0].grouping).toEqual({ group: null, order: 0 })
		const renamed = await renameTranscript(path, '改名')
		expect(renamed?.grouping).toEqual({ group: null, order: 0 })
		expect(disk.files.has(`${path}.grouping.json`)).toBe(false)
		expect((await listTranscripts())[0].path).toBe(renamed!.path)
		expect((await listTranscripts())[0].grouping).toEqual({ group: null, order: 0 })
		await deleteTranscript(renamed!.path)
		expect([...disk.files.keys()]).toEqual([])
	})

	it('rolls back a legacy rename and sidecar when the original record cannot be removed', async () => {
		const folder = await transcriptsFolder()
		const path = `${folder}/旧记录-20260826-102030.vibe.json`
		const body = JSON.stringify({ version: 1, name: '旧记录', sourcePath: '', segments })
		disk.files.set(path, body)
		await writeTranscriptGrouping(path, grouping)
		disk.failRemoves.add(path)
		expect(await renameTranscript(path, '新标题')).toBeNull()
		expect(await readTranscriptGrouping(path)).toEqual(grouping)
		expect(disk.files.get(path)).toBe(body)
		expect([...disk.files.keys()].sort()).toEqual([path, `${path}.grouping.json`].sort())
	})
})

describe('manual subtitle provenance', () => {
	it('retains text, audio and public source across saving, editing, renaming and reopening', async () => {
		const source: SubtitleTranscriptionSource = { provider: 'subtitle', model: 'platform-manual', platform: 'youtube',
			language: 'en', kind: 'manual', validation: 'structural-v1' }
		disk.files.set('/staging/captioned.m4a', new Uint8Array([1, 2, 3]))
		const saved = await saveTranscript({ name: '字幕视频', sourcePath: '/staging/captioned.m4a', moveSourceMedia: true,
			segments, createdAt, language: 'en', modelPath: null,
			transcriptionSource: { ...source, signedUrl: 'https://example.com/?ticket=private', cookie: 'private' } as SubtitleTranscriptionSource })
		expect(saved?.mediaPath).toBeTruthy()
		expect(disk.files.has('/staging/captioned.m4a')).toBe(false)
		expect(disk.files.get(saved!.mediaPath!)).toEqual(new Uint8Array([1, 2, 3]))
		expect(disk.files.get(saved!.recordPath)).not.toMatch(/signedUrl|ticket|cookie|private/)
		await updateTranscriptContent(saved!.recordPath, { summary: '人工字幕的摘要', segments: [{ ...segments[0], text: 'Edited caption' }] })
		const renamed = await renameTranscript(saved!.recordPath, '人工字幕项目')
		expect(await readTranscript(renamed!.path)).toMatchObject({ transcriptionSource: source, modelPath: null,
			language: 'en', segments: [{ ...segments[0], text: 'Edited caption' }], summary: '人工字幕的摘要' })
	})
})

describe('media planning rule provenance', () => {
	it('persists only identity across edits, renaming and reopening', async () => {
		const planningSkill = { name: 'vibe-media-planner' as const, version: '1.2.0', source: 'custom' as const, sha256: 'a'.repeat(64) }
		const saved = await saveTranscript({ name: '规划任务', sourcePath: '', segments, createdAt,
			planningSkill: { ...planningSkill, content: 'private rules', path: '/private/SKILL.md' } as typeof planningSkill })
		expect((await readTranscript(saved!.recordPath))?.planningSkill).toEqual(planningSkill)
		await updateTranscriptContent(saved!.recordPath, { summary: '摘要' })
		const renamed = await renameTranscript(saved!.recordPath, '修改标题')
		const record = await readTranscript(renamed!.path)
		expect(record?.planningSkill).toEqual(planningSkill)
		expect(JSON.stringify(record)).not.toMatch(/private rules|\/private\/SKILL/)
	})
	it('ignores invalid rule provenance without hiding the transcript', async () => {
		const saved = await saveTranscript({ name: '旧任务', sourcePath: '', segments, createdAt })
		const data = JSON.parse(disk.files.get(saved!.recordPath) as string)
		disk.files.set(saved!.recordPath, JSON.stringify({ ...data, planningSkill: { name: 'global-skill', version: '1', source: 'default', sha256: 'bad' } }))
		const record = await readTranscript(saved!.recordPath)
		expect(record?.segments).toEqual(segments)
		expect(record?.planningSkill).toBeUndefined()
	})
})

describe('collection membership persistence', () => {
	const collection: CollectionMembership = {
		platform: 'bilibili', id: 'season:123:456', title: '组织管理合集',
		url: 'https://space.bilibili.com/123/lists/456?type=season', index: 3,
	}

	it('reopens a member and lists only its lightweight metadata, retaining the original position', async () => {
		const saved = await saveTranscript({ name: '第三集', sourcePath: '', collection, segments, createdAt })
		expect((await readTranscript(saved!.recordPath))?.collection).toEqual(collection)
		disk.reads.length = 0
		expect(await listTranscripts()).toEqual([expect.objectContaining({ path: saved!.recordPath, collection })])
		expect(disk.reads).toEqual([saved!.recordPath.replace('transcript.vibe.json', 'collection.json')])
	})

	it('retains membership across unrelated edits and a project folder rename', async () => {
		const saved = await saveTranscript({ name: '第三集', sourcePath: '', collection, segments, createdAt })
		await updateTranscriptContent(saved!.recordPath, { summary: '摘要' })
		const renamed = await renameTranscript(saved!.recordPath, '新的标题')
		expect(renamed?.collection).toEqual(collection)
		expect((await readTranscript(renamed!.path))?.collection).toEqual(collection)
		expect(await listTranscripts()).toEqual([expect.objectContaining({ path: renamed!.path, name: '新的标题', collection })])
	})

	it('keeps legacy records and an unreadable sidecar visible as ordinary entries', async () => {
		const saved = await saveTranscript({ name: '普通项目', sourcePath: '', segments, createdAt })
		expect([...disk.files.keys()].some((path) => path.endsWith('/collection.json'))).toBe(false)
		const sidecar = saved!.recordPath.replace('transcript.vibe.json', 'collection.json')
		for (const raw of ['{invalid', JSON.stringify({ ...collection, index: -1 }), ' '.repeat(4097)]) {
			disk.files.set(sidecar, raw)
			const listed = await listTranscripts()
			expect(listed).toHaveLength(1)
			expect(listed[0].collection).toBeUndefined()
			expect((await readTranscript(saved!.recordPath))?.collection).toBeUndefined()
		}
	})

	it('ignores invalid membership without losing the transcript', async () => {
		const saved = await saveTranscript({ name: '无效归组', sourcePath: '', collection: { ...collection, id: 'invalid' }, segments, createdAt })
		expect(saved).not.toBeNull()
		expect((await readTranscript(saved!.recordPath))?.collection).toBeUndefined()
		expect([...disk.files.keys()].some((path) => path.endsWith('/collection.json'))).toBe(false)
	})

	it('keeps staged media if the grouping metadata cannot be saved', async () => {
		disk.files.set('/temp/member.wav', new Uint8Array([1]))
		disk.failWrites = 1
		const saved = await saveTranscript({ name: '第三集', sourcePath: '/temp/member.wav', moveSourceMedia: true, collection, segments, createdAt })
		expect(saved).toBeNull()
		expect(disk.files.has('/temp/member.wav')).toBe(true)
		expect(await listTranscripts()).toEqual([])
	})
})

describe('reading drafts', () => {
	const readingDraft: ReadingDraft = { text: 'Hello.', source: readingSource(segments), agent: 'codex', skillVersion: READING_SKILL_VERSION }

	it('saves and reads a separate reading draft without changing the original timing', async () => {
		const saved = await saveTranscript({ name: 'Draft', sourcePath: '/input.wav', segments, readingDraft, createdAt })
		const record = await readTranscript(saved!.recordPath)
		expect(record?.readingDraft).toEqual(readingDraft)
		expect(record?.segments).toEqual(segments)
	})

	it('round-trips speaker attributions as separate reading draft metadata', async () => {
		const spoken = [{ ...segments[0], speaker: 0 }]
		const attributed: ReadingDraft = { ...readingDraft, source: readingSource(spoken), speakerAttribution: {
			candidates: [], roles: [], unassignedCandidates: [], unresolvedSpeakers: [0], unattributedSegmentCount: 0, confirmedNames: { 0: 'Alice' },
		} }
		const saved = await saveTranscript({ name: 'Draft', sourcePath: '/input.wav', segments: spoken, readingDraft: attributed, createdAt })
		const record = await readTranscript(saved!.recordPath)
		expect(record?.readingDraft).toEqual(attributed)
		expect(record?.segments).toEqual(spoken)
		expect(record?.speakerNames).toBeUndefined()
	})

	it('keeps old records compatible and ignores malformed or stale draft data', async () => {
		const saved = await saveTranscript({ name: 'Draft', sourcePath: '/input.wav', segments, createdAt })
		expect((await readTranscript(saved!.recordPath))?.readingDraft).toBeUndefined()
		const record = JSON.parse(disk.files.get(saved!.recordPath) as string)
		for (const invalid of [
			{ ...readingDraft, agent: 'unknown' },
			{ ...readingDraft, text: 42 },
			{ ...readingDraft, source: 'old' },
			{ ...readingDraft, skillVersion: 42 },
		]) {
			disk.files.set(saved!.recordPath, JSON.stringify({ ...record, readingDraft: invalid }))
			expect((await readTranscript(saved!.recordPath))?.readingDraft).toBeUndefined()
		}
	})

	it('persists local marks through reopen, other edits and project rename', async () => {
		const annotation: ReadingAnnotation = {
			id: 'local-mark', text: 'Hello', color: 'green', bold: true,
			startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 0 },
			endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 5 },
		}
		const saved = await saveTranscript({ name: 'Draft', sourcePath: '/input.wav', segments, readingDraft: { ...readingDraft, annotations: [annotation] }, createdAt })
		await updateTranscriptContent(saved!.recordPath, { summary: 'Summary', thread: [{ question: 'Q', answer: 'A' }] })
		const renamed = await renameTranscript(saved!.recordPath, 'Renamed')
		const record = await readTranscript(renamed!.path)
		expect(record?.readingDraft).toEqual({ ...readingDraft, annotations: [annotation] })
		expect(record?.segments).toEqual(segments)
		expect(record?.summary).toBe('Summary')
	})

	it('drops invalid stored marks and arbitrary fields while retaining the draft', async () => {
		const saved = await saveTranscript({ name: 'Draft', sourcePath: '/input.wav', segments, readingDraft, createdAt })
		const record = JSON.parse(disk.files.get(saved!.recordPath) as string)
		const annotation = {
			id: 'valid', text: 'Hello', color: 'blue', html: '<img>',
			startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 0 },
			endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 5 },
		}
		disk.files.set(saved!.recordPath, JSON.stringify({ ...record, readingDraft: {
			...readingDraft, annotations: [annotation, { ...annotation, id: 'stale', text: 'other' }],
		} }))
		const restored = (await readTranscript(saved!.recordPath))?.readingDraft
		expect(restored).toEqual({ ...readingDraft, annotations: [{
			id: 'valid', text: 'Hello', color: 'blue', startMeta: annotation.startMeta, endMeta: annotation.endMeta,
		}] })
		await updateTranscriptContent(saved!.recordPath, { readingDraft: { ...readingDraft, annotations: [] } })
		expect((await readTranscript(saved!.recordPath))?.readingDraft).toEqual(readingDraft)
	})

	it('invalidates a stored draft on text edits and speaker renaming', async () => {
		const saved = await saveTranscript({ name: 'Draft', sourcePath: '/input.wav', segments, readingDraft, createdAt })
		await updateTranscriptSegments(saved!.recordPath, [{ ...segments[0], text: 'Changed' }])
		expect((await readTranscript(saved!.recordPath))?.readingDraft).toBeUndefined()
		const spoken = [{ ...segments[0], speaker: 0 }]
		await updateTranscriptContent(saved!.recordPath, { segments: spoken, readingDraft: { ...readingDraft, source: readingSource(spoken) } })
		expect((await readTranscript(saved!.recordPath))?.readingDraft).toBeDefined()
		await updateTranscriptSpeakerNames(saved!.recordPath, { 0: 'Alice' })
		expect((await readTranscript(saved!.recordPath))?.readingDraft).toBeUndefined()
	})
})

describe('public source links', () => {
	it('preserves platform share URLs but never CDN signatures or direct link credentials', () => {
		expect(publicSourceUrl('https://www.youtube.com/watch?v=abc')).toBe('https://www.youtube.com/watch?v=abc')
		for (const value of [
			'file:///tmp/a',
			'https://example.com/a?token=secret',
			'https://youtube.com.evil.test/a',
			'https://www.youtube.com/watch?v=a&signature=secret',
		]) {
			expect(publicSourceUrl(value)).toBeUndefined()
		}
	})

	it('round trips an optional source without changing old records', async () => {
		const saved = await saveTranscript({ name: '分享视频', sourcePath: '', sourceUrl: 'https://www.bilibili.com/video/BV123', segments, createdAt })
		expect((await readTranscript(saved!.recordPath))?.sourceUrl).toBe('https://www.bilibili.com/video/BV123')
		const older = await saveTranscript({ name: '本地文件', sourcePath: '', segments, createdAt })
		expect((await readTranscript(older!.recordPath))?.sourceUrl).toBeUndefined()
	})

	it('round trips Xiaohongshu public share tokens while excluding tokens from other platforms', async () => {
		const shareUrl = 'https://www.xiaohongshu.com/explore/share-id?xsec_token=public-share-placeholder&xsec_source=pc_share'
		expect(publicSourceUrl(shareUrl)).toBe(shareUrl)
		const saved = await saveTranscript({ name: '小红书分享', sourcePath: '', sourceUrl: shareUrl, segments, createdAt })
		expect((await readTranscript(saved!.recordPath))?.sourceUrl).toBe(shareUrl)

		const credentialUrl = 'https://www.youtube.com/watch?v=abc&xsec_token=credential-placeholder'
		expect(publicSourceUrl(credentialUrl)).toBeUndefined()
		const filtered = await saveTranscript({ name: '不可保存凭据', sourcePath: '', sourceUrl: credentialUrl, segments, createdAt })
		expect((await readTranscript(filtered!.recordPath))?.sourceUrl).toBeUndefined()
	})
})

describe('project media ownership', () => {
	it('uses the Sonatario folder for a new installation', async () => {
		expect(await transcriptsFolder()).toBe('/documents/Sonatario')
		expect(disk.directories.has('/documents/Vibe')).toBe(false)
	})

	it('continues reading and saving existing projects in the legacy default folder', async () => {
		disk.directories.add('/documents/Vibe Qwen')
		const path = '/documents/Vibe Qwen/旧访谈-20260826-102030.vibe.json'
		disk.files.set(path, JSON.stringify({ version: 1, name: '旧访谈', segments, createdAt: createdAt.toISOString(), sourcePath: '' }))
		expect((await listTranscripts())[0].path).toBe(path)
		expect((await saveTranscript({ name: '新访谈', sourcePath: '', segments, createdAt }))?.recordPath).toContain('/documents/Vibe Qwen/')
		expect(disk.files.has(path)).toBe(true)
		expect(disk.directories.has('/documents/Sonatario')).toBe(false)
	})

	it('prefers an existing Sonatario directory and honors explicitly selected directories', async () => {
		disk.directories.add('/documents/Vibe Qwen')
		disk.directories.add('/documents/Sonatario')
		expect(await transcriptsFolder()).toBe('/documents/Sonatario')
		expect(await transcriptsFolder('/custom/projects')).toBe('/custom/projects')
	})

	it('does not treat a legacy same-named file as a projects folder', async () => {
		disk.files.set('/documents/Vibe Qwen', 'unrelated')
		expect(await transcriptsFolder()).toBe('/documents/Sonatario')
	})

	it('keeps the legacy location on permission failure and recovers after access is restored', async () => {
		disk.directories.add('/documents/Vibe Qwen')
		const record = '/documents/Vibe Qwen/访谈-20260826-102030.vibe.json'
		disk.files.set(record, JSON.stringify({ version: 1, name: '访谈', segments }))
		disk.failReadDirs.add('/documents')
		const onError = vi.fn()
		expect(await listTranscripts(null, onError)).toEqual([])
		expect(onError).toHaveBeenCalledOnce()
		await expect(transcriptsFolder()).rejects.toThrow('Permission denied')
		expect(disk.directories.has('/documents/Sonatario')).toBe(false)
		disk.failReadDirs.clear()
		expect((await listTranscripts())[0].path).toBe(record)
	})

	it('persists an untranscribed recording as a playable empty project', async () => {
		disk.files.set('/temp/meeting.wav', new Uint8Array([1, 2, 3]))

		const saved = await saveTranscript({
			name: 'Record-meeting',
			sourcePath: '/temp/meeting.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments: [],
		})

		const record = await readTranscript(saved!.recordPath)
		expect(record?.segments).toEqual([])
		expect(record?.sourcePath).toBe(saved?.mediaPath)
		expect(disk.files.has(saved!.mediaPath)).toBe(true)
		expect(disk.files.has('/temp/meeting.wav')).toBe(false)
	})

	it('moves Vibe-created media into the selected projects folder', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1, 2, 3]))

		const recordPath = await saveTranscript({
			name: 'Record-capture',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})

		expect(recordPath?.recordPath).toBe('/media/projects/Record-capture-20260826-102030/transcript.vibe.json')
		expect(recordPath?.mediaPath).toBe('/media/projects/Record-capture-20260826-102030/audio.wav')
		expect(disk.files.has('/temp/capture.wav')).toBe(false)
		const record = await readTranscript(recordPath!.recordPath)
		const audioPath = record && (await resolveProjectAudio(recordPath!.recordPath, record))
		expect(audioPath).toBe('/media/projects/Record-capture-20260826-102030/audio.wav')
		expect(record?.sourcePath).toBe(audioPath)
	})

	it('copies imported media and leaves the user-owned source untouched', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([4, 5, 6]))

		const recordPath = await saveTranscript({
			name: 'File-interview',
			sourcePath: '/user/interview.m4a',
			projectsPath: '/media/projects',
			createdAt,
			segments,
		})

		expect(disk.files.has('/user/interview.m4a')).toBe(true)
		const record = await readTranscript(recordPath!.recordPath)
		expect(record?.sourcePath).toBe('/user/interview.m4a')
		expect(await resolveProjectAudio(recordPath!.recordPath, record!)).toBe('/media/projects/File-interview-20260826-102030/audio.m4a')
	})

	it('keeps staged media and removes the incomplete project when its copy fails', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		disk.failCopies = true

		const saved = await saveTranscript({
			name: 'Record-capture',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})

		expect(saved).toBeNull()
		expect(disk.files.has('/temp/capture.wav')).toBe(true)
		expect(disk.directories.has('/media/projects/Record-capture-20260826-102030')).toBe(false)
	})

	it('keeps staged media when final metadata cannot be written', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		disk.failWrites = 1

		const saved = await saveTranscript({
			name: 'Record-capture',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})

		expect(saved).toBeNull()
		expect(disk.files.has('/temp/capture.wav')).toBe(true)
	})

	it('saves imported metadata against the external source when copying fails', async () => {
		disk.files.set('/user/interview.m4a', new Uint8Array([1]))
		disk.failCopies = true

		const saved = await saveTranscript({
			name: 'File-interview',
			sourcePath: '/user/interview.m4a',
			projectsPath: '/media/projects',
			createdAt,
			segments,
		})

		expect(saved?.mediaPath).toBe('/user/interview.m4a')
		expect((await readTranscript(saved!.recordPath))?.sourcePath).toBe('/user/interview.m4a')
	})

	it('atomically reserves distinct folders for concurrent same-second saves', async () => {
		disk.files.set('/user/one.wav', new Uint8Array([1]))
		disk.files.set('/user/two.wav', new Uint8Array([2]))
		const input = { name: 'Meeting', projectsPath: '/media/projects', createdAt, segments }

		const [first, second] = await Promise.all([
			saveTranscript({ ...input, sourcePath: '/user/one.wav' }),
			saveTranscript({ ...input, sourcePath: '/user/two.wav' }),
		])

		expect(first?.recordPath).not.toBe(second?.recordPath)
		expect(new Set([first?.recordPath, second?.recordPath])).toEqual(
			new Set(['/media/projects/Meeting-20260826-102030/transcript.vibe.json', '/media/projects/Meeting-2-20260826-102030/transcript.vibe.json']),
		)
	})

	it('renames project media paths and avoids an occupied target', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		const saved = await saveTranscript({
			name: 'Original',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})
		disk.directories.add('/media/projects/Renamed-20260826-102030')

		const renamed = await renameTranscript(saved!.recordPath, 'Renamed')
		const record = await readTranscript(renamed!.path)

		expect(renamed?.path).toBe('/media/projects/Renamed-2-20260826-102030/transcript.vibe.json')
		expect(record?.sourcePath).toBe('/media/projects/Renamed-2-20260826-102030/audio.wav')
		expect(renamed?.mediaPath).toBe(record?.sourcePath)
	})

	it('rolls the project folder back when renamed metadata cannot be written', async () => {
		disk.files.set('/temp/capture.wav', new Uint8Array([1]))
		const saved = await saveTranscript({
			name: 'Original',
			sourcePath: '/temp/capture.wav',
			projectsPath: '/media/projects',
			moveSourceMedia: true,
			createdAt,
			segments,
		})
		disk.failWrites = 1

		expect(await renameTranscript(saved!.recordPath, 'Broken')).toBeNull()
		expect(await readTranscript(saved!.recordPath)).not.toBeNull()
		expect(disk.directories.has('/media/projects/Broken-20260826-102030')).toBe(false)
	})
})
