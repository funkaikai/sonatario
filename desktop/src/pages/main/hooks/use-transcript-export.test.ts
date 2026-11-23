// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTranscriptExport } from './use-transcript-export'

const mocks = vi.hoisted(() => ({
	dialog: vi.fn().mockResolvedValue('/Downloads/reading.txt'), writeFile: vi.fn().mockResolvedValue(undefined),
	writeTextFile: vi.fn().mockResolvedValue(undefined), pdf: vi.fn().mockResolvedValue(new Uint8Array([1, 2])),
	docx: vi.fn().mockResolvedValue({ arrayBuffer: async () => new Uint8Array([3, 4]).buffer }), copy: vi.fn(),
}))
vi.mock('@tauri-apps/api/path', () => ({ dirname: async () => '/media', downloadDir: async () => '/Downloads', join: async (...parts: string[]) => parts.join('/') }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.dialog }))
vi.mock('@tauri-apps/plugin-fs', () => ({ writeFile: mocks.writeFile, writeTextFile: mocks.writeTextFile }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: mocks.copy }))
vi.mock('~/lib/pdf/transcript-pdf', () => ({ transcriptToPdf: mocks.pdf }))
vi.mock('~/lib/docx', () => ({ toDocx: mocks.docx }))
vi.mock('~/lib/app', () => ({ openPath: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => ({ textAreaDirection: 'ltr', exportOptions: { theme: 'light' } }) }))

const options = {
	segments: [{ start: 125, stop: 875, speaker: 0, text: '原始字幕' }], summary: '摘要不能替代阅读稿',
	readingDraft: '连贯的第一段。\n\n完整的第二段。', file: { name: '文稿', path: '/media/input.wav' },
	format: 'normal' as const, content: 'reading' as const, showTimestamps: true, showSpeakers: true,
}
beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe('reading draft export integration', () => {
	it('saves exactly the untimed paragraph preview', async () => {
		const { result } = renderHook(() => useTranscriptExport(options))
		expect(result.current.preview).toBe(options.readingDraft)
		await act(async () => { expect(await result.current.save()).toBe(true) })
		expect(mocks.writeTextFile).toHaveBeenCalledExactlyOnceWith('/Downloads/reading.txt', options.readingDraft)
	})

	it('passes only untimed reading paragraphs to the PDF renderer', async () => {
		const { result } = renderHook(() => useTranscriptExport({ ...options, format: 'pdf' }))
		await act(async () => { await result.current.save() })
		expect(mocks.pdf).toHaveBeenCalledExactlyOnceWith(
			[{ start: 0, stop: 0, text: '连贯的第一段。' }, { start: 0, stop: 0, text: '完整的第二段。' }], '',
			expect.objectContaining({ content: 'transcript', showTimestamps: false, showSpeakers: false }),
			expect.objectContaining({ transcript: '阅读稿' }),
		)
		expect(mocks.writeFile).toHaveBeenCalledExactlyOnceWith('/Downloads/reading.txt', new Uint8Array([1, 2]))
	})

	it('passes separate paragraphs with disabled metadata to DOCX and preserves source subtitles', async () => {
		const { result } = renderHook(() => useTranscriptExport({ ...options, format: 'docx' }))
		await act(async () => { await result.current.save() })
		expect(mocks.docx).toHaveBeenCalledWith('文稿',
			[{ start: 0, stop: 0, text: '连贯的第一段。' }, { start: 0, stop: 0, text: '完整的第二段。' }], 'ltr', expect.any(String),
			expect.objectContaining({ content: 'transcript', showTimestamps: false, showSpeakers: false, summary: '' }),
		)
		expect(options.segments).toEqual([{ start: 125, stop: 875, speaker: 0, text: '原始字幕' }])
	})

	it.each(['srt', 'vtt'] as const)('blocks reading %s without opening a save dialog', async (format) => {
		const { result } = renderHook(() => useTranscriptExport({ ...options, format }))
		expect(result.current.preview).toBe('')
		await act(async () => { expect(await result.current.save()).toBe(false) })
		expect(mocks.dialog).not.toHaveBeenCalled()
	})

	it('still exports the original subtitle timing while a reading draft is present', async () => {
		const { result } = renderHook(() => useTranscriptExport({ ...options, content: 'transcript', format: 'srt' }))
		expect(result.current.preview).toContain('00:00:01,250 --> 00:00:08,750')
		expect(result.current.preview).toContain('原始字幕')
		expect(result.current.preview).not.toContain(options.readingDraft)
	})
})
