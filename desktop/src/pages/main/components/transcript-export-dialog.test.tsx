// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import TranscriptExportDialog, { type TranscriptExportDialogProps } from './transcript-export-dialog'

afterEach(cleanup)
function renderDialog(patch: Partial<TranscriptExportDialogProps> = {}) {
	const props: TranscriptExportDialogProps = {
		open: true, onOpenChange: vi.fn(), format: 'normal', onFormatChange: vi.fn(), content: 'transcript', onContentChange: vi.fn(),
		hasSummary: true, hasReading: true, showTimestamps: true, onShowTimestampsChange: vi.fn(), showSpeakers: true, onShowSpeakersChange: vi.fn(),
		preview: '第一段。\n\n第二段。', direction: 'ltr', onDirectionChange: vi.fn(), theme: 'light', onThemeChange: vi.fn(), onCopy: vi.fn(), onSave: vi.fn(), ...patch,
	}
	render(<TooltipProvider><TranscriptExportDialog {...props} /></TooltipProvider>)
	return props
}

describe('reading draft export choices', () => {
	it('switches a selected subtitle format to text when reading is chosen', () => {
		const props = renderDialog({ format: 'srt' })
		fireEvent.click(screen.getByRole('radio', { name: '阅读稿' }))
		expect(props.onFormatChange).toHaveBeenCalledExactlyOnceWith('normal')
		expect(props.onContentChange).toHaveBeenCalledExactlyOnceWith('reading')
	})

	it('disables subtitle formats and time/speaker metadata for a reading draft', () => {
		renderDialog({ content: 'reading' })
		for (const format of ['SRT', 'VTT']) expect((screen.getByRole('radio', { name: new RegExp(format) }) as HTMLButtonElement).disabled).toBe(true)
		for (const name of [m.showTimestamps(), m.showSpeakers()]) {
			const control = screen.getByRole('switch', { name }) as HTMLButtonElement
			expect(control.disabled).toBe(true)
			expect(control.getAttribute('aria-checked')).toBe('false')
		}
	})

	it('keeps reading unavailable until a valid finalized draft exists', () => {
		const props = renderDialog({ hasReading: false })
		fireEvent.click(screen.getByRole('radio', { name: '阅读稿' }))
		expect(props.onContentChange).not.toHaveBeenCalled()
	})
})
