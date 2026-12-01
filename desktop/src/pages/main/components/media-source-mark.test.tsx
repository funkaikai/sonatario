// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readTranscript, type TranscriptRecord } from '~/lib/transcripts-store'
import MediaSourceMark from './media-source-mark'

vi.mock('~/lib/transcripts-store', () => ({ readTranscript: vi.fn() }))
afterEach(() => {
	cleanup()
	vi.clearAllMocks()
})

describe('saved media source marks', () => {
	it('loads the original website for a renamed historical record', async () => {
		vi.mocked(readTranscript).mockResolvedValue({ sourceUrl: 'https://youtu.be/example', sourcePath: '/audio.mp3' } as TranscriptRecord)
		render(<MediaSourceMark name="重新命名的采访" savedPath="/project/transcript.vibe.json" />)
		expect(await screen.findByRole('img', { name: 'YouTube' })).toBeTruthy()
	})
	it('uses the original file type for historical local media', async () => {
		vi.mocked(readTranscript).mockResolvedValue({ sourcePath: '/Downloads/采访.mov' } as TranscriptRecord)
		render(<MediaSourceMark name="File-采访" savedPath="/project/transcript.vibe.json" />)
		expect(await screen.findByRole('img', { name: '本地视频' })).toBeTruthy()
	})
	it('falls back safely when an older record cannot be read', async () => {
		vi.mocked(readTranscript).mockResolvedValue(null)
		render(<MediaSourceMark name="Url-旧记录" savedPath="/missing.vibe.json" />)
		expect(await screen.findByRole('img', { name: '网络链接' })).toBeTruthy()
	})
	it('never shows the previous record’s website while another record loads', async () => {
		vi.mocked(readTranscript).mockResolvedValueOnce({ sourceUrl: 'https://youtu.be/example' } as TranscriptRecord)
		const { rerender } = render(<MediaSourceMark name="采访" savedPath="/first.vibe.json" />)
		expect(await screen.findByRole('img', { name: 'YouTube' })).toBeTruthy()
		vi.mocked(readTranscript).mockReturnValueOnce(new Promise(() => {}))
		rerender(<MediaSourceMark name="File-会议" savedPath="/second.vibe.json" />)
		expect(screen.queryByRole('img', { name: 'YouTube' })).toBeNull()
		expect(screen.getByRole('img', { name: '本地文件' })).toBeTruthy()
	})
})
