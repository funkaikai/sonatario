import * as pathApi from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { parseCollectionMembership, type CollectionMembership } from './media-collection'

/** Small list metadata beside the transcript; recents never need to load its prose. */
const FILENAME = 'collection.json'
const MAX_METADATA_LENGTH = 4096
let counter = 0

async function metadataPath(recordPath: string) {
	return pathApi.join(await pathApi.dirname(recordPath), FILENAME)
}

/** Called before a new project's record is published; any failure aborts that initial save. */
export async function writeCollectionMetadata(recordPath: string, value: CollectionMembership): Promise<void> {
	const collection = parseCollectionMembership(value)
	if (!collection) throw new Error('Invalid collection metadata')
	const target = await metadataPath(recordPath)
	const temporary = `${target}.tmp-${Date.now()}-${++counter}`
	try {
		await fs.writeTextFile(temporary, JSON.stringify(collection))
		await fs.rename(temporary, target)
	} finally {
		if (await fs.exists(temporary)) await fs.remove(temporary)
	}
}

/** Missing or damaged grouping data must never hide an otherwise readable transcript. */
export async function readCollectionMetadata(recordPath: string): Promise<CollectionMembership | undefined> {
	try {
		const target = await metadataPath(recordPath)
		if (!(await fs.exists(target))) return undefined
		const raw = await fs.readTextFile(target)
		return raw.length <= MAX_METADATA_LENGTH ? parseCollectionMembership(JSON.parse(raw)) : undefined
	} catch {
		return undefined
	}
}
