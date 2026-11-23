import { appDataDir, join } from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { emptyPersonalWorkspace, parsePersonalWorkspace, PersonalWorkspaceError, WORKSPACE_FILE_LIMIT, type WorkspaceData } from './personal-workspace'

let writes: Promise<unknown> = Promise.resolve()
const FILE_NAME = 'workspace.json'
const BACKUP_NAME = 'workspace.json.backup'

async function paths() {
	const root = await appDataDir()
	await fs.mkdir(root, { recursive: true })
	const rootInfo = await fs.lstat(root)
	if (!rootInfo.isDirectory || rootInfo.isSymlink) throw new Error('Invalid application folder')
	const folder = await join(root, 'personal-workspace')
	await fs.mkdir(folder, { recursive: true })
	const info = await fs.lstat(folder)
	if (!info.isDirectory || info.isSymlink) throw new Error('Invalid workspace folder')
	return { folder, target: await join(folder, FILE_NAME), backup: await join(folder, BACKUP_NAME) }
}
async function names(folder: string) { return new Set((await fs.readDir(folder)).map((entry) => entry.name)) }
async function load(target: string): Promise<WorkspaceData> {
	const info = await fs.lstat(target)
	if (!info.isFile || info.isSymlink || info.size > WORKSPACE_FILE_LIMIT) throw new Error('Invalid workspace file')
	const raw = await fs.readTextFile(target)
	if (new TextEncoder().encode(raw).length > WORKSPACE_FILE_LIMIT) throw new Error('Workspace too large')
	const parsed = parsePersonalWorkspace(JSON.parse(raw))
	if (!parsed) throw new Error('Invalid workspace contents')
	return parsed
}
async function readCurrent(location: Awaited<ReturnType<typeof paths>>): Promise<WorkspaceData> {
	// readDir distinguishes a genuinely missing file from a permission failure; exists() cannot.
	const entries = await names(location.folder)
	if (entries.has(FILE_NAME)) return load(location.target)
	if (entries.has(BACKUP_NAME)) return load(location.backup)
	return emptyPersonalWorkspace()
}
async function cleanup(path: string) {
	try { await fs.remove(path) } catch { /* A cleanup failure must never invalidate a published complete file. */ }
}
async function writeAtomic(location: Awaited<ReturnType<typeof paths>>, data: WorkspaceData) {
	const raw = JSON.stringify(data)
	if (new TextEncoder().encode(raw).length > WORKSPACE_FILE_LIMIT) throw new PersonalWorkspaceError('invalid', '个人空间已达到 64 MiB，请先导出整理后再保存。')
	const temporary = `${location.target}.tmp-${crypto.randomUUID()}`
	try {
		await fs.writeTextFile(temporary, raw)
		try { await fs.rename(temporary, location.target) }
		catch (publishError) {
			const entries = await names(location.folder)
			if (!entries.has(FILE_NAME)) throw publishError
			// Windows may refuse replacement. A fixed backup also recovers an interrupted swap on next launch.
			if (entries.has(BACKUP_NAME)) await fs.remove(location.backup)
			await fs.rename(location.target, location.backup)
			try { await fs.rename(temporary, location.target) }
			catch (error) {
				try { await fs.rename(location.backup, location.target) } catch { /* Backup stays recoverable if restoring also fails. */ }
				throw error
			}
		}
		await cleanup(location.backup)
	} finally { await cleanup(temporary) }
}

export async function readPersonalWorkspace(): Promise<WorkspaceData> {
	await writes.catch(() => undefined)
	try { return await readCurrent(await paths()) }
	catch { throw new PersonalWorkspaceError('read', '无法读取个人空间，原文件已保留。请检查本机存储与访问权限后重新加载。') }
}

/** Read-modify-write is one lane: a stale UI snapshot never replaces a newer note or task. */
export async function mutatePersonalWorkspace<T>(mutate: (current: WorkspaceData) => { data: WorkspaceData; result: T }): Promise<{ data: WorkspaceData; result: T }> {
	const pending = writes.catch(() => undefined).then(async () => {
		let location: Awaited<ReturnType<typeof paths>>
		let current: WorkspaceData
		try { location = await paths(); current = await readCurrent(location) }
		catch { throw new PersonalWorkspaceError('read', '无法读取个人空间，已停止保存以保护原文件。请重新加载后重试。') }
		const next = mutate(current)
		const validated = parsePersonalWorkspace(next.data)
		if (!validated) throw new PersonalWorkspaceError('invalid', '个人空间数据无效，未修改原文件。')
		try { await writeAtomic(location, validated) }
		catch (error) {
			if (error instanceof PersonalWorkspaceError) throw error
			throw new PersonalWorkspaceError('write', '保存到本机失败，原内容已保留。请检查存储空间和访问权限后重试。')
		}
		return { data: validated, result: next.result }
	})
	writes = pending
	return pending
}
