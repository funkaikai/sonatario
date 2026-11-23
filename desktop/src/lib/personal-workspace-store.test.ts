import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyPersonalWorkspace, newActionTask, newPersonalNote, WORKSPACE_FILE_LIMIT, type WorkspaceData } from './personal-workspace'

const disk = vi.hoisted(() => ({ files: new Map<string, string>(), folders: new Set<string>(), symlinks: new Set<string>(),
	blockedRead: false, failedWrite: false, rejectReplacement: false, failedPublish: false, failedRestore: false, oversized: false,
	writeCalls: [] as string[], readCalls: [] as string[] }))
vi.mock('@tauri-apps/api/path', async () => {
	const path = await import('node:path')
	return { appDataDir: async () => '/app', join: async (...parts: string[]) => path.posix.join(...parts) }
})
vi.mock('@tauri-apps/plugin-fs', () => ({
	mkdir: async (path: string) => { disk.folders.add(path) },
	lstat: async (path: string) => {
		if (!disk.files.has(path) && !disk.folders.has(path)) throw new Error('Not found')
		return { isDirectory: disk.folders.has(path), isFile: disk.files.has(path), isSymlink: disk.symlinks.has(path), size: disk.oversized ? WORKSPACE_FILE_LIMIT + 1 : (disk.files.get(path)?.length ?? 0) }
	},
	readDir: async (path: string) => {
		if (disk.blockedRead) throw new Error('Permission denied')
		return [...disk.files.keys()].filter((item) => item.startsWith(`${path}/`)).map((item) => ({ name: item.slice(path.length + 1) }))
	},
	readTextFile: async (path: string) => {
		disk.readCalls.push(path)
		if (disk.blockedRead || !disk.files.has(path)) throw new Error('Cannot read')
		return disk.files.get(path)
	},
	writeTextFile: async (path: string, value: string) => {
		disk.writeCalls.push(path)
		if (disk.failedWrite) throw new Error('Disk full')
		disk.files.set(path, value)
	},
	rename: async (source: string, target: string) => {
		if (disk.rejectReplacement && disk.files.has(target) || disk.failedPublish && source.includes('.tmp-') || disk.failedRestore && source.endsWith('.backup')) throw new Error('Cannot rename')
		if (!disk.files.has(source)) throw new Error('Source missing')
		disk.files.set(target, disk.files.get(source)!); disk.files.delete(source)
	},
	remove: async (path: string) => { disk.files.delete(path) },
}))

import { mutatePersonalWorkspace, readPersonalWorkspace } from './personal-workspace-store'
const target = '/app/personal-workspace/workspace.json'
const backup = `${target}.backup`
function append(text: string) {
	return mutatePersonalWorkspace((current) => ({ data: { ...current, notes: [...current.notes, newPersonalNote(current, { text })] }, result: text }))
}
beforeEach(() => {
	disk.files.clear(); disk.folders.clear(); disk.symlinks.clear()
	disk.blockedRead = false; disk.failedWrite = false; disk.rejectReplacement = false; disk.failedPublish = false; disk.failedRestore = false; disk.oversized = false
	disk.writeCalls = []; disk.readCalls = []
})

describe('personal workspace persistence', () => {
	it('creates empty local state only for an actually absent file and reloads the durable content', async () => {
		expect(await readPersonalWorkspace()).toEqual(emptyPersonalWorkspace())
		await append('first note')
		expect((await readPersonalWorkspace()).notes[0].document.text).toBe('first note')
		expect([...disk.files.keys()]).toEqual([target])
	})
	it('serializes read-modify-write across simultaneous captures and actions without losing prior content', async () => {
		await Promise.all([append('first'), append('second'), mutatePersonalWorkspace((current) => ({ data: { ...current, tasks: [newActionTask(current, 'act', { kind: 'note', id: current.notes[0].id })] }, result: undefined }))])
		const result = await readPersonalWorkspace()
		expect(result.notes.map((note) => note.document.text)).toEqual(['first', 'second'])
		expect(result.tasks[0].source).toEqual({ kind: 'note', id: result.notes[0].id })
		expect([...disk.files.keys()]).toEqual([target])
	})
	it.each(['not JSON', '{"version":2,"notes":[],"tasks":[]}', '{"version":1,"notes":[{}],"tasks":[]}'])('never overwrites damaged or future files %#', async (raw) => {
		disk.files.set(target, raw)
		await expect(readPersonalWorkspace()).rejects.toThrow('原文件已保留')
		await expect(append('new')).rejects.toThrow('停止保存')
		expect(disk.files.get(target)).toBe(raw)
		expect(disk.writeCalls).toEqual([])
	})
	it('does not interpret a denied directory read as an empty file', async () => {
		disk.blockedRead = true
		await expect(append('capture')).rejects.toThrow('停止保存')
		expect(disk.writeCalls).toEqual([])
	})
	it('preserves the previous complete file on disk-full and allows a later retry', async () => {
		await append('old')
		const old = disk.files.get(target)
		disk.failedWrite = true
		await expect(append('new')).rejects.toThrow('保存到本机失败')
		expect(disk.files.get(target)).toBe(old)
		disk.failedWrite = false
		await append('retry')
		expect((await readPersonalWorkspace()).notes.map((note) => note.document.text)).toEqual(['old', 'retry'])
	})
	it('supports platforms refusing replacement and restores the prior version if publishing fails', async () => {
		await append('old')
		disk.rejectReplacement = true
		await append('new')
		const old = disk.files.get(target)
		disk.failedPublish = true
		await expect(append('failed')).rejects.toThrow('保存到本机失败')
		expect(disk.files.get(target)).toBe(old)
		expect([...disk.files.keys()]).toEqual([target])
	})
	it('recovers the backup after an interrupted swap and preserves it when retry also fails', async () => {
		await append('old')
		disk.rejectReplacement = true; disk.failedPublish = true; disk.failedRestore = true
		await expect(append('failed')).rejects.toThrow('保存到本机失败')
		expect(disk.files.has(target)).toBe(false)
		expect((await readPersonalWorkspace()).notes[0].document.text).toBe('old')
		await expect(append('failed retry')).rejects.toThrow('保存到本机失败')
		expect(disk.files.has(backup)).toBe(true)
		disk.failedPublish = false; disk.failedRestore = false
		await append('recovered')
		expect((await readPersonalWorkspace()).notes).toHaveLength(2)
		expect([...disk.files.keys()]).toEqual([target])
	})
	it.each(['/app', '/app/personal-workspace', target])('rejects symlinked storage components at %s', async (path) => {
		await append('old')
		disk.symlinks.add(path)
		const writes = disk.writeCalls.length
		await expect(append('new')).rejects.toThrow('停止保存')
		expect(disk.writeCalls).toHaveLength(writes)
	})
	it('checks file size before parsing and rejects invalid mutations', async () => {
		await append('old')
		disk.oversized = true
		const reads = disk.readCalls.length
		await expect(readPersonalWorkspace()).rejects.toThrow('无法读取')
		expect(disk.readCalls).toHaveLength(reads)
		disk.oversized = false
		await expect(mutatePersonalWorkspace(() => ({ data: { version: 99, notes: [], tasks: [] } as unknown as WorkspaceData, result: null }))).rejects.toThrow('数据无效')
		expect((await readPersonalWorkspace()).notes).toHaveLength(1)
	})
})
