// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import RealtimeTranscript from './realtime-transcript'

afterEach(cleanup)

describe('实时转录展示', () => {
	it('renders confirmed and revisable text separately as plain text without unsupported controls', () => {
		const { container } = render(<RealtimeTranscript stage="listening" segments={[{ start: 0, stop: 100, text: '确认的 <script> 内容。' }]} partial="还在识别的文字" />)
		expect(screen.getByText('确认的 <script> 内容。')).toBeTruthy()
		expect(container.querySelector('script')).toBeNull()
		expect(screen.getByLabelText('正在识别的文字').textContent).toBe('还在识别的文字')
		expect(screen.getByRole('status').textContent).toContain('正在实时转录')
		expect(screen.queryByRole('switch')).toBeNull()
		expect(screen.queryByRole('button')).toBeNull()
	})

	it('clears the revisable line after an error while retaining confirmed text and recovery guidance', () => {
		render(<RealtimeTranscript stage="error" segments={[{ start: 0, stop: 100, text: '确认结果。' }]} partial="未定稿" error="网络连接中断。" />)
		expect(screen.getByText('确认结果。')).toBeTruthy()
		expect(screen.queryByText('未定稿')).toBeNull()
		expect(screen.getByRole('alert').textContent).toContain('网络连接中断。')
		expect(screen.getByRole('alert').textContent).toContain('保存的音频重新转录')
	})

	it('distinguishes connecting, silence and finalizing states', () => {
		const { rerender } = render(<RealtimeTranscript stage="connecting" segments={[]} partial="" />)
		expect(screen.getByRole('status').textContent).toContain('正在连接')
		rerender(<RealtimeTranscript stage="listening" segments={[]} partial="" />)
		expect(screen.getByText('开始说话后，转录文字会显示在这里。')).toBeTruthy()
		rerender(<RealtimeTranscript stage="finalizing" segments={[]} partial="最后一句" />)
		expect(screen.getByRole('status').textContent).toContain('最后的转录结果')
		expect(screen.getByLabelText('正在识别的文字').textContent).toBe('最后一句')
	})
})
