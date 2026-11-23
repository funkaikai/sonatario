import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildIllustratedSections, createIllustratedNote, illustratedImageBytes, loadIllustratedNote, parseIllustratedNote, readIllustratedImage, saveIllustratedNote, type IllustratedNote } from './illustrated-notes'

const api = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => api)
const note: IllustratedNote = { version: 1, directory: '/cache/illustrated/id', duration: 3000,
	frames: [{ time: 100, image: 'frame-0001.jpg' }, { time: 1000, image: 'frame-0002.jpg' }, { time: 2000, image: 'frame-0003.jpg' }], limited: false }
const jpeg = 'data:image/jpeg;base64,/9j/2Q=='
beforeEach(() => vi.resetAllMocks())

describe('illustrated native boundary and alignment', () => {
	it('copies only validated note fields, rejecting malformed paths and timing', () => {
		expect(parseIllustratedNote({ ...note, signedUrl: 'secret' })).toEqual(note)
		expect(parseIllustratedNote(note)?.frames).not.toBe(note.frames)
		for (const change of [
			{ duration: 0 }, { duration: Infinity }, { frames: [] }, { directory: 'https://remote/path' },
			{ frames: [{ time: -1, image: 'frame-0001.jpg' }] }, { frames: [{ time: 0, image: '../frame-0001.jpg' }] },
			{ frames: [{ time: 0, image: 'frame-0001.jpg' }, { time: 0, image: 'frame-0002.jpg' }] },
			{ frames: [{ time: 3000, image: 'frame-0001.jpg' }] },
		]) expect(parseIllustratedNote({ ...note, ...change })).toBeUndefined()
	})
	it('matches original spoken segments once, at their midpoint, including before the first frame and after the final frame', () => {
		const segments = [
			{ start: 0, stop: 50, text: 'Beginning' }, { start: 900, stop: 1100, text: 'Crosses a slide' },
			{ start: 1800, stop: 2000, text: 'Still second slide' }, { start: 2500, stop: 4000, text: 'Final line' },
		]
		const sections = buildIllustratedSections(note, segments)
		expect(sections.map((section) => section.segments.map((segment) => segment.text))).toEqual([
			['Beginning'], ['Crosses a slide', 'Still second slide'], ['Final line'],
		])
		expect(sections.flatMap((section) => section.segments)).toEqual(segments)
		expect(sections.map((section) => section.end)).toEqual([1000, 2000, 3000])
	})
	it('retains original line order for coarse legacy timestamps and never splits a sentence', () => {
		const segments = [{ start: 1900, stop: 2300, text: 'First complete sentence.' }, { start: 1800, stop: 2000, text: 'Second complete sentence.' }]
		expect(buildIllustratedSections(note, segments).flatMap((section) => section.segments)).toEqual(segments)
	})
	it('uses all four fixed commands and preserves request cancellation for both creation and attachment saving', async () => {
		api.invoke.mockResolvedValue(note)
		expect(await createIllustratedNote('/video.mp4', undefined, 'run')).toEqual(note)
		expect(api.invoke).toHaveBeenLastCalledWith('create_illustrated_note', { mediaPath: '/video.mp4', sourceUrl: undefined, requestId: 'run' })
		await saveIllustratedNote(note.directory, '/project/transcript.vibe.json', 'run')
		expect(api.invoke).toHaveBeenLastCalledWith('save_illustrated_note', { directory: note.directory, recordPath: '/project/transcript.vibe.json', requestId: 'run' })
		api.invoke.mockResolvedValueOnce(null)
		expect(await loadIllustratedNote('/project/transcript.vibe.json')).toBeNull()
		api.invoke.mockResolvedValueOnce(jpeg)
		expect(await readIllustratedImage(note.directory, 'frame-0001.jpg')).toBe(jpeg)
		expect(api.invoke).toHaveBeenLastCalledWith('read_illustrated_image', { directory: note.directory, image: 'frame-0001.jpg' })
	})
	it('rejects non-JPEG or oversized pictures and prevents image path traversal before IPC', async () => {
		expect([...illustratedImageBytes(jpeg)]).toEqual([255, 216, 255, 217])
		for (const invalid of ['data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,SGVsbG8=', 'data:image/jpeg;base64,/9j/2Q==secret',
			'data:image/jpeg;base64,' + 'A'.repeat(3_000_000)]) expect(() => illustratedImageBytes(invalid)).toThrow()
		await expect(readIllustratedImage(note.directory, '../secret.jpg')).rejects.toThrow()
		expect(api.invoke).not.toHaveBeenCalled()
	})
})
