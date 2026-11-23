import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({ files: new Map<string, string>(), rejectReplacement: false, failPublish: false,
	reads: [] as string[], writes: [] as string[] }))
vi.mock('@tauri-apps/api/path', async () => {
	const path = await import('node:path')
	return { dirname: async (value: string) => path.posix.dirname(value), join: async (...parts: string[]) => path.posix.join(...parts) }
})
vi.mock('@tauri-apps/plugin-fs', () => ({
	exists: async (path: string) => disk.files.has(path),
	readTextFile: async (path: string) => {
		disk.reads.push(path)
		const content = disk.files.get(path)
		if (content === undefined) throw new Error('Missing file')
		return content
	},
	writeTextFile: async (path: string, content: string) => { disk.writes.push(path); disk.files.set(path, content) },
	rename: async (source: string, target: string) => {
		if (disk.rejectReplacement && disk.files.has(target) || disk.failPublish && source.includes('.tmp-')) throw new Error('Rename failed')
		const content = disk.files.get(source)
		if (content === undefined) throw new Error('Missing file')
		disk.files.set(target, content)
		disk.files.delete(source)
	},
	remove: async (path: string) => { disk.files.delete(path) },
}))

import { parseTranscriptGrouping, readTranscriptGrouping, removeTranscriptGrouping, renameTranscriptGrouping,
	writeTranscriptGrouping, type TranscriptGrouping } from './transcript-grouping'

const record = '/projects/video/transcript.vibe.json'
const target = '/projects/video/grouping.json'
const grouping: TranscriptGrouping = { group: { id: 'collection:bilibili:parts:BV1Apsg6vEhi', title: '课程' }, order: 7 }
beforeEach(() => {
	disk.files.clear(); disk.files.set(record, 'original transcript with collection, reading draft and chat')
	disk.rejectReplacement = false; disk.failPublish = false; disk.reads = []; disk.writes = []
})

describe('manual grouping metadata', () => {
	it('keeps manual grouping separate and distinguishes ungrouped from automatic membership', async () => {
		expect(await readTranscriptGrouping(record)).toBeUndefined()
		await writeTranscriptGrouping(record, grouping)
		expect(await readTranscriptGrouping(record)).toEqual(grouping)
		expect(disk.files.get(record)).toBe('original transcript with collection, reading draft and chat')
		expect(disk.reads).toEqual([target])
		await writeTranscriptGrouping(record, { group: null, order: 0 })
		expect(await readTranscriptGrouping(record)).toEqual({ group: null, order: 0 })
		await removeTranscriptGrouping(record)
		expect(await readTranscriptGrouping(record)).toBeUndefined()
	})

	it('cleans titles and strips unrelated data rather than treating group IDs as paths', () => {
		expect(parseTranscriptGrouping({ ...grouping, extra: 'ignored', group: { ...grouping.group, title: ' \n课\t程\u007f ', path: '/secret' } }))
			.toEqual({ ...grouping, group: { id: grouping.group!.id, title: '课程' } })
	})

	it.each([null, [], {}, { group: null, order: -1 }, { group: null, order: Infinity }, { group: null, order: 0.5 },
		{ group: null, order: Number.MAX_SAFE_INTEGER + 1 }, { ...grouping, group: { id: '../../other', title: 'bad' } },
		{ ...grouping, group: { id: 'g'.repeat(161), title: 'bad' } }, { ...grouping, group: { id: 'valid', title: '\t\n ' } },
		{ ...grouping, group: { id: 'valid', title: 'x'.repeat(501) } }])('rejects invalid metadata %#', (value) => {
		expect(parseTranscriptGrouping(value)).toBeUndefined()
	})

	it.each(['bad json', '{}', ' '.repeat(4097)])('ignores unreadable sidecar %# without reading the transcript', async (content) => {
		disk.files.set(target, content)
		expect(await readTranscriptGrouping(record)).toBeUndefined()
		expect(disk.reads).toEqual([target])
	})

	it('supports platforms which cannot replace an existing file and leaves no temporary files', async () => {
		await writeTranscriptGrouping(record, grouping)
		disk.rejectReplacement = true
		const next = { ...grouping, order: 8 }
		await writeTranscriptGrouping(record, next)
		expect(await readTranscriptGrouping(record)).toEqual(next)
		expect([...disk.files.keys()]).toEqual([record, target])
	})

	it('restores the last complete sidecar when the replacement cannot be published', async () => {
		await writeTranscriptGrouping(record, grouping)
		disk.rejectReplacement = true
		disk.failPublish = true
		await expect(writeTranscriptGrouping(record, { group: null, order: 0 })).rejects.toThrow('Rename failed')
		expect(await readTranscriptGrouping(record)).toEqual(grouping)
		expect([...disk.files.keys()]).toEqual([record, target])
	})

	it('serializes rapid changes so the newest user choice remains durable', async () => {
		await Promise.all([writeTranscriptGrouping(record, grouping), writeTranscriptGrouping(record, { group: null, order: 9 })])
		expect(await readTranscriptGrouping(record)).toEqual({ group: null, order: 9 })
		expect([...disk.files.keys()]).toHaveLength(2)
	})

	it('rejects stale records and invalid paths before writing any metadata', async () => {
		await expect(writeTranscriptGrouping('/projects/missing.vibe.json', grouping)).rejects.toThrow('no longer exists')
		for (const path of ['relative.vibe.json', '/projects/../other.vibe.json', '/projects/a.json', '/projects/./a.vibe.json']) {
			await expect(writeTranscriptGrouping(path, grouping)).rejects.toThrow('Invalid transcript path')
		}
		expect(disk.writes).toEqual([])
	})

	it('moves only a legacy sidecar and refuses to replace unrelated destination metadata', async () => {
		const oldPath = '/projects/old.vibe.json'
		const newPath = '/projects/new.vibe.json'
		disk.files.set(oldPath, 'old record'); disk.files.set(newPath, 'new record')
		await writeTranscriptGrouping(oldPath, grouping)
		await renameTranscriptGrouping(oldPath, newPath)
		expect(await readTranscriptGrouping(newPath)).toEqual(grouping)
		expect(await readTranscriptGrouping(oldPath)).toBeUndefined()
		expect(disk.files.get(oldPath)).toBe('old record')
		await writeTranscriptGrouping(oldPath, { group: null, order: 0 })
		await expect(renameTranscriptGrouping(oldPath, newPath)).rejects.toThrow('already exists')
		expect(await readTranscriptGrouping(oldPath)).toEqual({ group: null, order: 0 })
	})

	it('refuses an existing legacy destination sidecar even when the old record has automatic grouping', async () => {
		const newPath = '/projects/new.vibe.json'
		disk.files.set(newPath, 'another record')
		await writeTranscriptGrouping(newPath, grouping)
		await expect(renameTranscriptGrouping('/projects/old.vibe.json', newPath)).rejects.toThrow('already exists')
		expect(await readTranscriptGrouping(newPath)).toEqual(grouping)
	})
})
