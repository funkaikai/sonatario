import { beforeEach, describe, expect, it, vi } from 'vitest'
import { exportIllustratedNote, serializeIllustratedHtml, serializeIllustratedMarkdown } from './illustrated-export'
import type { IllustratedNote } from './illustrated-notes'

const mocks = vi.hoisted(() => ({ save: vi.fn(), writeText: vi.fn(), writeFile: vi.fn(), mkdir: vi.fn(), remove: vi.fn(), image: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }))
vi.mock('@tauri-apps/plugin-fs', () => ({ writeTextFile: mocks.writeText, writeFile: mocks.writeFile, mkdir: mocks.mkdir, remove: mocks.remove }))
vi.mock('@tauri-apps/api/path', () => ({ downloadDir: async () => '/Downloads', dirname: async () => '/Downloads', join: async (...parts: string[]) => parts.join('/') }))
vi.mock('./illustrated-notes', async (original) => ({ ...await original<typeof import('./illustrated-notes')>(), readIllustratedImage: mocks.image }))

const note: IllustratedNote = { version: 1, directory: '/private/cache', duration: 3000, frames: [{ time: 0, image: 'frame-0001.jpg' }, { time: 2000, image: 'frame-0002.jpg' }], limited: true }
const segments = [{ start: 100, stop: 500, text: '<script>secret()</script> & [link](file:///private)' }, { start: 2100, stop: 2900, text: '第二页文字' }]
const jpeg = 'data:image/jpeg;base64,/9j/2Q=='
beforeEach(() => { vi.resetAllMocks(); mocks.save.mockResolvedValue('/Downloads/note.html'); mocks.image.mockResolvedValue(jpeg); mocks.remove.mockResolvedValue(undefined) })

describe('portable illustrated export', () => {
	it('embeds each JPEG and escapes title and transcript content in HTML', () => {
		const html = serializeIllustratedHtml(note, segments, '<Note>', [jpeg, jpeg])
		expect(html.match(/<img /g)).toHaveLength(2)
		expect(html).toContain(`src="${jpeg}"`)
		expect(html).toContain('&lt;script&gt;secret()&lt;/script&gt;')
		expect(html).toContain('&lt;Note&gt;')
		expect(html).not.toContain('<script>')
		expect(html).not.toContain(note.directory)
		expect(html).toContain('截图数量达到上限')
	})
	it('writes relative Markdown image references and does not activate source text as links', () => {
		const md = serializeIllustratedMarkdown(note, segments, 'Title', 'illustrated-123')
		expect(md).toContain('](./illustrated-123/frame-0001.jpg)')
		expect(md).toContain('&lt;script&gt;')
		expect(md).toContain('\\[link\\]\\(file:///private\\)')
		expect(md).not.toContain(note.directory)
		expect(() => serializeIllustratedMarkdown(note, segments, 'Title', '../outside')).toThrow()
	})
	it('does no image reads or filesystem writes when the user cancels saving', async () => {
		mocks.save.mockResolvedValue(null)
		expect(await exportIllustratedNote(note, segments, 'Title', 'html')).toBe(false)
		expect(mocks.image).not.toHaveBeenCalled()
		expect(mocks.writeText).not.toHaveBeenCalled()
	})
	it('saves a self-contained HTML and puts Markdown attachments in a fresh sibling directory', async () => {
		expect(await exportIllustratedNote(note, segments, 'Title', 'html')).toBe(true)
		expect(mocks.writeText).toHaveBeenLastCalledWith('/Downloads/note.html', expect.stringContaining(jpeg))
		mocks.save.mockResolvedValue('/Downloads/note.md')
		expect(await exportIllustratedNote(note, segments, 'Title', 'md')).toBe(true)
		const directory = mocks.mkdir.mock.calls[0][0] as string
		expect(directory).toMatch(/^\/Downloads\/illustrated-[a-zA-Z0-9-]+$/)
		expect(mocks.mkdir.mock.calls[0]).toHaveLength(1)
		expect(mocks.writeFile).toHaveBeenCalledWith(`${directory}/frame-0001.jpg`, new Uint8Array([255, 216, 255, 217]))
		expect(mocks.writeText).toHaveBeenLastCalledWith('/Downloads/note.md', expect.stringContaining(directory.slice('/Downloads/'.length)))
	})
	it('does not overwrite a document if an image cannot be read, and removes only its fresh partial attachments on write failure', async () => {
		mocks.image.mockRejectedValueOnce(new Error('Image missing'))
		await expect(exportIllustratedNote(note, segments, 'Title', 'html')).rejects.toThrow()
		expect(mocks.writeText).not.toHaveBeenCalled()
		mocks.writeFile.mockRejectedValueOnce(new Error('Disk full'))
		await expect(exportIllustratedNote(note, segments, 'Title', 'md')).rejects.toThrow()
		expect(mocks.remove).toHaveBeenCalledWith(mocks.mkdir.mock.calls[0][0], { recursive: true })
		expect(mocks.writeText).not.toHaveBeenCalled()
	})
})
