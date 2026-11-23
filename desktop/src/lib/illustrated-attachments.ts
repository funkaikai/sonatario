import * as fs from '@tauri-apps/plugin-fs'

/** Modern project folders carry their attachments; legacy flat records need a sibling move. */
function legacyAttachments(recordPath: string): string {
	if (!/^(?:\/|[A-Za-z]:[\\/])/.test(recordPath) || !recordPath.endsWith('.vibe.json')
		|| recordPath.length > 4096 || recordPath.includes('\0')
		|| recordPath.split(/[\\/]/).some((part) => part === '.' || part === '..')
		|| /(?:^|[\\/])transcript\.vibe\.json$/.test(recordPath)) throw new Error('Invalid legacy transcript path')
	return `${recordPath}.illustrated-notes`
}

export async function renameIllustratedAttachments(sourceRecord: string, targetRecord: string): Promise<void> {
	const source = legacyAttachments(sourceRecord)
	const target = legacyAttachments(targetRecord)
	if (source === target || !(await fs.exists(source))) return
	if (await fs.exists(target)) throw new Error('Illustrated attachments destination already exists')
	await fs.rename(source, target)
}

export async function removeIllustratedAttachments(recordPath: string): Promise<void> {
	const target = legacyAttachments(recordPath)
	if (await fs.exists(target)) await fs.remove(target, { recursive: true })
}
