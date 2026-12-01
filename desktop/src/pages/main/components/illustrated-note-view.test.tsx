// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IllustratedNote, IllustratedProgress } from '~/lib/illustrated-notes'
import type { Job } from '../hooks/transcribe-queue-types'
import type { TranscriptViewOptions } from '../hooks/use-transcript-view'
import IllustratedNoteView from './illustrated-note-view'

const mocks = vi.hoisted(() => ({ generate: vi.fn(), cancel: vi.fn(), image: vi.fn(), exporting: vi.fn(),
	notes: {} as Record<string, IllustratedNote>, pending: {} as Record<string, boolean>,
	progress: {} as Record<string, IllustratedProgress>, errors: {} as Record<string, string>,
}))
vi.mock('../session', () => ({ useSession: () => ({ illustrations: mocks }) }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: () => ({ textAreaDirection: 'ltr' }) }))
vi.mock('~/lib/illustrated-notes', async (original) => ({
	...await original<typeof import('~/lib/illustrated-notes')>(), readIllustratedImage: mocks.image,
}))
vi.mock('~/lib/illustrated-export', () => ({ exportIllustratedNote: mocks.exporting }))

const jpeg = 'data:image/jpeg;base64,/9j/2Q=='
const note: IllustratedNote = { version: 1, directory: '/cache/note', duration: 6000, limited: false,
	frames: [{ time: 0, image: 'frame-0001.jpg' }, { time: 3000, image: 'frame-0002.jpg' }] }
const options: TranscriptViewOptions = { textSize: 'lg', showTimestamps: true, showSpeakers: true,
	setTextSize: vi.fn(), setShowTimestamps: vi.fn(), setShowSpeakers: vi.fn() }
function job(overrides: Partial<Job> = {}): Job {
	return { id: 'video', name: '课堂视频', path: '/video.mp4', status: 'done', progress: 100,
		segments: [{ start: 100, stop: 1000, text: '第一张 <script> 课件。' }, { start: 3500, stop: 5000, text: '第二张讲解。', speaker: 0 }],
		speakerNames: { 0: '老师' }, ...overrides }
}
beforeEach(() => {
	vi.resetAllMocks()
	mocks.notes = {}; mocks.pending = {}; mocks.progress = {}; mocks.errors = {}
	mocks.generate.mockResolvedValue(true)
	mocks.image.mockResolvedValue(jpeg)
	mocks.exporting.mockResolvedValue(true)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('illustrated note reader', () => {
	it.each(['file', 'url'] as const)('offers screenshots for %s media without requiring a CLI or repeating ASR', (source) => {
		const value = job(source === 'url' ? { path: '/audio.m4a', sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD' } : {})
		render(<IllustratedNoteView job={value} query="" options={options} />)
		fireEvent.click(screen.getByRole('button', { name: '生成图文笔记' }))
		expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(value)
		expect(screen.getByText(/不会再次进行语音识别/)).toBeTruthy()
		expect(mocks.image).not.toHaveBeenCalled()
	})
	it('explains why audio-only records cannot have screenshots', () => {
		render(<IllustratedNoteView job={job({ path: '/audio.wav' })} query="" options={options} />)
		expect(screen.getByText(/当前记录只有音频/)).toBeTruthy()
		expect(screen.getByRole('button', { name: '生成图文笔记' }).hasAttribute('disabled')).toBe(true)
		expect(mocks.generate).not.toHaveBeenCalled()
	})
	it('keeps an existing note readable while regeneration is running or has failed', async () => {
		mocks.notes.video = note
		mocks.pending.video = true
		mocks.progress.video = { requestId: 'req', stage: 'extracting', progress: 40, frames: 3 }
		const value = job({ transcriptionSource: { provider: 'subtitle', model: 'platform-manual', platform: 'youtube', language: 'en', kind: 'manual', validation: 'structural-v1' } })
		const view = render(<IllustratedNoteView job={value} query="" options={options} />)
		expect(screen.getByText(/正在提取截图.*40%.*3 张截图/)).toBeTruthy()
		expect(screen.getByText('第二张讲解。')).toBeTruthy()
		expect(screen.getByRole('progressbar', { name: '图文笔记生成进度' }).getAttribute('value')).toBe('40')
		fireEvent.click(screen.getByRole('button', { name: '取消生成' }))
		expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith('video')
		mocks.pending.video = false
		mocks.errors.video = '视频读取失败，已有笔记已保留。'
		view.rerender(<IllustratedNoteView job={value} query="" options={options} />)
		expect(screen.getByRole('alert').textContent).toBe(mocks.errors.video)
		expect(screen.getByText('第二张讲解。')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '重新生成截图' }))
		expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(value)
		await waitFor(() => expect(mocks.image).toHaveBeenCalledTimes(2))
	})
	it('shows exact time ranges and original text safely, then opens and zooms a screenshot', async () => {
		mocks.notes.video = note
		const { container } = render(<IllustratedNoteView job={job()} query="" options={options} />)
		expect(screen.getByText('第一张 <script> 课件。')).toBeTruthy()
		expect(container.querySelector('script')).toBeNull()
		expect(screen.getByText('00:00 – 00:30')).toBeTruthy()
		expect(screen.getByText('00:30 – 01:00')).toBeTruthy()
		expect(screen.getByText('老师')).toBeTruthy()
		await waitFor(() => expect(screen.getByRole('button', { name: '放大截图 00:00' })).toBeTruthy())
		fireEvent.click(screen.getByRole('button', { name: '放大截图 00:00' }))
		expect(screen.getByRole('dialog', { name: '视频截图 00:00' })).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '放大截图细节' }))
		expect(screen.getByText('150%')).toBeTruthy()
		expect(screen.getByRole('img', { name: '放大视频截图 00:00' }).style.width).toBe('150%')
	})
	it('filters matching explanations and highlights a literal query', () => {
		mocks.notes.video = note
		const { container, rerender } = render(<IllustratedNoteView job={job()} query="第二" options={options} />)
		expect(container.querySelector('mark')?.textContent).toBe('第二')
		expect(screen.queryByText('第一张 <script> 课件。')).toBeNull()
		rerender(<IllustratedNoteView job={job()} query="[unknown]" options={options} />)
		expect(screen.getByText('没有找到匹配的讲解文字。')).toBeTruthy()
	})
	it('exports images with explanations through dedicated HTML and Markdown actions', async () => {
		mocks.notes.video = { ...note, limited: true }
		const value = job()
		render(<IllustratedNoteView job={value} query="" options={options} />)
		fireEvent.click(screen.getByRole('button', { name: '导出图文 HTML' }))
		await waitFor(() => expect(mocks.exporting).toHaveBeenCalledExactlyOnceWith(mocks.notes.video, value.segments, value.name, 'html'))
		await waitFor(() => expect(screen.getByRole('button', { name: 'Markdown + 图片' }).hasAttribute('disabled')).toBe(false))
		fireEvent.click(screen.getByRole('button', { name: 'Markdown + 图片' }))
		await waitFor(() => expect(mocks.exporting).toHaveBeenLastCalledWith(mocks.notes.video, value.segments, value.name, 'md'))
		expect(screen.getByText(/已达到截图数量上限/)).toBeTruthy()
	})
	it('shows image and export failures without removing the explanation', async () => {
		mocks.notes.video = { ...note, frames: note.frames.slice(0, 1) }
		mocks.image.mockRejectedValue(new Error('image missing'))
		mocks.exporting.mockRejectedValue(new Error('write failed'))
		render(<IllustratedNoteView job={job()} query="" options={options} />)
		await waitFor(() => expect(screen.getByText(/截图暂时无法读取/)).toBeTruthy())
		expect(screen.getByText('第二张讲解。')).toBeTruthy()
		mocks.image.mockResolvedValue(jpeg)
		fireEvent.click(screen.getByRole('button', { name: '重新读取截图' }))
		await waitFor(() => expect(screen.getByRole('img', { name: '视频截图 00:00' })).toBeTruthy())
		fireEvent.click(screen.getByRole('button', { name: '导出图文 HTML' }))
		await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('图文导出失败'))
	})
	it('waits for viewport visibility before loading pictures and releases departed ones', async () => {
		let observer!: (entries: { isIntersecting: boolean }[]) => void
		vi.stubGlobal('IntersectionObserver', class {
			constructor(callback: typeof observer) { observer = callback }
			observe() { /* Wait for visibility. */ }
			disconnect() { /* No global observer remains after unmount. */ }
		})
		mocks.notes.video = { ...note, frames: note.frames.slice(0, 1) }
		render(<IllustratedNoteView job={job()} query="" options={options} />)
		expect(mocks.image).not.toHaveBeenCalled()
		act(() => observer([{ isIntersecting: true }]))
		await waitFor(() => expect(screen.getByRole('img', { name: '视频截图 00:00' })).toBeTruthy())
		act(() => observer([{ isIntersecting: false }]))
		expect(screen.queryByRole('img')).toBeNull()
	})
})
