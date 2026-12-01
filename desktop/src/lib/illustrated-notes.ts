import { invoke } from '@tauri-apps/api/core'
import type { Segment } from './transcript'

export interface IllustratedFrame { time: number; image: string }
export interface IllustratedNote {
	version: 1
	directory: string
	/** All times use the transcript's centiseconds. */
	duration: number
	frames: IllustratedFrame[]
	limited: boolean
}
export interface IllustratedProgress {
	requestId: string
	stage: 'downloading' | 'scanning' | 'extracting' | 'saving'
	progress: number | null
	frames: number
}
export interface IllustratedSection { frame: IllustratedFrame; end: number; segments: Segment[] }

const imageName = /^frame-\d{4}\.jpg$/
export const MAX_ILLUSTRATED_IMAGE_BYTES = 2 * 1024 * 1024

/** Copy only the public contract; paths are authorized again by the native attachment store. */
export function parseIllustratedNote(value: unknown): IllustratedNote | undefined {
	if (!value || typeof value !== 'object') return undefined
	const note = value as Partial<IllustratedNote>
	if (note.version !== 1 || typeof note.directory !== 'string' || !note.directory || note.directory.length > 8192
		|| note.directory.includes('\0') || !(/^(?:\/|[A-Za-z]:[\\/])/.test(note.directory))
		|| !Number.isInteger(note.duration) || note.duration! <= 0 || note.duration! > 1_440_000
		|| typeof note.limited !== 'boolean' || !Array.isArray(note.frames) || !note.frames.length || note.frames.length > 240) return undefined
	const frames: IllustratedFrame[] = []
	const names = new Set<string>()
	let last = -1
	for (const frame of note.frames) {
		if (!frame || !Number.isInteger(frame.time) || frame.time < 0 || frame.time <= last || frame.time >= note.duration!
			|| typeof frame.image !== 'string' || !imageName.test(frame.image) || names.has(frame.image)) return undefined
		frames.push({ time: frame.time, image: frame.image })
		names.add(frame.image)
		last = frame.time
	}
	return { version: 1, directory: note.directory, duration: note.duration!, frames, limited: note.limited }
}

function requiredNote(value: unknown): IllustratedNote {
	const note = parseIllustratedNote(value)
	if (!note) throw new Error('图文笔记数据无效，请重新生成。')
	return note
}

export async function createIllustratedNote(mediaPath: string, sourceUrl: string | undefined, requestId: string): Promise<IllustratedNote> {
	return requiredNote(await invoke('create_illustrated_note', { mediaPath, sourceUrl, requestId }))
}
export async function saveIllustratedNote(directory: string, recordPath: string, requestId?: string): Promise<IllustratedNote> {
	return requiredNote(await invoke('save_illustrated_note', { directory, recordPath, requestId }))
}
export async function loadIllustratedNote(recordPath: string): Promise<IllustratedNote | null> {
	const value = await invoke('load_illustrated_note', { recordPath })
	return value === null ? null : requiredNote(value)
}

export function illustratedImageBytes(dataUrl: string): Uint8Array {
	const prefix = 'data:image/jpeg;base64,'
	if (!dataUrl.startsWith(prefix) || dataUrl.length > prefix.length + Math.ceil(MAX_ILLUSTRATED_IMAGE_BYTES / 3) * 4) {
		throw new Error('截图数据无效或超过大小限制。')
	}
	const encoded = dataUrl.slice(prefix.length)
	if (!encoded || encoded.length % 4 || /[^A-Za-z0-9+/=]/.test(encoded) || !/^[^=]*={0,2}$/.test(encoded)) throw new Error('截图数据无效。')
	const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
	if (bytes.length < 4 || bytes.length > MAX_ILLUSTRATED_IMAGE_BYTES || bytes[0] !== 255 || bytes[1] !== 216
		|| bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) throw new Error('截图不是有效的 JPEG 图片。')
	return bytes
}

export async function readIllustratedImage(directory: string, image: string): Promise<string> {
	if (!imageName.test(image)) throw new Error('截图文件名无效。')
	const value = await invoke<unknown>('read_illustrated_image', { directory, image })
	if (typeof value !== 'string') throw new Error('无法读取截图。')
	illustratedImageBytes(value)
	return value
}

/** Match each spoken segment exactly once, without inventing word-level timing or editing its text. */
export function buildIllustratedSections(note: IllustratedNote, segments: Segment[]): IllustratedSection[] {
	const frames = requiredNote(note).frames
	const sections = frames.map((frame, index) => ({ frame, end: frames[index + 1]?.time ?? note.duration, segments: [] as Segment[] }))
	let previousIndex = 0
	for (const segment of segments) {
		if (!Number.isFinite(segment.start) || !Number.isFinite(segment.stop) || segment.stop < segment.start) continue
		const midpoint = (segment.start + segment.stop) / 2
		let low = 0
		let high = frames.length
		while (low < high) {
			const middle = Math.floor((low + high) / 2)
			if (frames[middle].time <= midpoint) low = middle + 1
			else high = middle
		}
		// Source segments normally have ordered times. Keep original order even in legacy records
		// whose slightly overlapping or coarse windows would otherwise move a later line backward.
		const index = Math.max(previousIndex, low - 1, 0)
		sections[index].segments.push(segment)
		previousIndex = index
	}
	return sections
}
