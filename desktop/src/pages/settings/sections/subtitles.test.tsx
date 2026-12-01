// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SubtitlesSection } from './subtitles'

const mocks = vi.hoisted(() => ({ preference: vi.fn(), setPolicy: vi.fn() }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))

beforeEach(() => {
	vi.resetAllMocks()
	mocks.preference.mockReturnValue({ setSubtitlePolicy: mocks.setPolicy })
})
afterEach(cleanup)

describe('subtitle settings', () => {
	it('defaults to manual original subtitles and states the limits of checking', () => {
		render(<SubtitlesSection />)
		expect((screen.getByRole('combobox', { name: '字幕使用策略' }) as HTMLSelectElement).value).toBe('manual-first')
		expect(screen.getByText(/平台自动字幕、机器翻译、来源或原语言不明/)).toBeTruthy()
		expect(screen.getByText(/通过检查不代表字幕与音频完全一致/)).toBeTruthy()
		expect(screen.getByText(/音频仍会下载并保留/)).toBeTruthy()
		expect(mocks.setPolicy).not.toHaveBeenCalled()
	})

	it('allows selecting ASR explicitly and restores the saved selection', () => {
		const view = render(<SubtitlesSection />)
		fireEvent.change(screen.getByRole('combobox'), { target: { value: 'asr' } })
		expect(mocks.setPolicy).toHaveBeenCalledExactlyOnceWith('asr')
		mocks.preference.mockReturnValue({ subtitlePolicy: 'asr', setSubtitlePolicy: mocks.setPolicy })
		view.rerender(<SubtitlesSection />)
		expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('asr')
		fireEvent.change(screen.getByRole('combobox'), { target: { value: 'manual-first' } })
		expect(mocks.setPolicy).toHaveBeenLastCalledWith('manual-first')
	})

	it('uses ASR for an unrecognized policy', () => {
		mocks.preference.mockReturnValue({ subtitlePolicy: 'invalid' })
		render(<SubtitlesSection />)
		expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('asr')
	})
})
