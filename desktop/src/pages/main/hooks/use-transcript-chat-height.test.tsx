// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_HEIGHT_STORAGE_KEY, useTranscriptChatHeight } from './use-transcript-chat-height'

function Fixture({ initiallyOpen = true }: { initiallyOpen?: boolean }) {
	const [open, setOpen] = useState(initiallyOpen)
	const size = useTranscriptChatHeight(open, () => setOpen(true))
	return <section style={open ? { height: size.height } : undefined} data-testid="panel">
		<div role="separator" tabIndex={0} {...size.handleProps} />
		<output>{size.focused ? '专注对话' : '分屏'}</output>
		<button onClick={() => setOpen(false)}>收起</button>
		<button onClick={size.restore}>返回原文</button>
	</section>
}
function height() { return Number.parseFloat(screen.getByTestId('panel').style.height) }
function pointer(target: Element | Window, type: string, y: number, id = 1, button = 0) {
	const event = new Event(type, { bubbles: true, cancelable: true })
	Object.defineProperties(event, { clientY: { value: y }, pointerId: { value: id }, button: { value: button }, isPrimary: { value: true } })
	fireEvent(target, event)
}
function drag(from: number, to: number) {
	pointer(screen.getByRole('separator'), 'pointerdown', from)
	pointer(window, 'pointermove', to)
	pointer(window, 'pointerup', to)
}
function resize(to: number) {
	Object.defineProperty(window, 'innerHeight', { value: to, configurable: true })
	act(() => window.dispatchEvent(new Event('resize')))
}
beforeEach(() => {
	vi.restoreAllMocks()
	window.localStorage.clear()
	Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true })
	document.body.style.cursor = ''
	document.body.style.userSelect = ''
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('resizable document chat workspace', () => {
	it('moves up to enlarge and down to shrink, persists only the split height, and restores it', () => {
		const view = render(<Fixture />)
		expect(height()).toBe(378)
		drag(600, 500)
		expect(height()).toBe(478)
		expect(localStorage.getItem(CHAT_HEIGHT_STORAGE_KEY)).toBe('478')
		drag(500, 900)
		expect(height()).toBe(240)
		view.unmount()
		render(<Fixture />)
		expect(height()).toBe(240)
	})
	it('snaps into chat-only mode at 70 percent and uses a lower threshold to return without jitter', () => {
		render(<Fixture />)
		const handle = screen.getByRole('separator')
		pointer(handle, 'pointerdown', 700)
		pointer(window, 'pointermove', 410) // 668 / 944 exceeds 70%.
		expect(screen.getByText('专注对话')).toBeTruthy()
		expect(height()).toBe(944)
		pointer(window, 'pointermove', 420)
		expect(screen.getByText('专注对话')).toBeTruthy()
		pointer(window, 'pointermove', 500) // 578 is below the 62% return threshold.
		expect(screen.getByText('分屏')).toBeTruthy()
		expect(height()).toBe(578)
		pointer(window, 'pointerup', 500)
		fireEvent.keyDown(handle, { key: 'End' })
		fireEvent.click(screen.getByRole('button', { name: '返回原文' }))
		expect(height()).toBe(578)
	})
	it('keeps the preferred height when a small window temporarily constrains it', () => {
		localStorage.setItem(CHAT_HEIGHT_STORAGE_KEY, '600')
		render(<Fixture />)
		expect(height()).toBe(600)
		resize(600)
		expect(height()).toBe(324)
		expect(localStorage.getItem(CHAT_HEIGHT_STORAGE_KEY)).toBe('600')
		resize(1000)
		expect(height()).toBe(600)
	})
	it('supports keyboard, focus mode, reset and collapse without losing the preferred split size', () => {
		render(<Fixture />)
		const handle = screen.getByRole('separator')
		fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true })
		expect(height()).toBe(442)
		fireEvent.keyDown(handle, { key: 'ArrowDown' })
		expect(height()).toBe(410)
		fireEvent.keyDown(handle, { key: 'End' })
		expect(height()).toBe(944)
		fireEvent.keyDown(handle, { key: 'Escape' })
		expect(height()).toBe(410)
		fireEvent.keyDown(handle, { key: 'Home' })
		expect(height()).toBe(240)
		fireEvent.doubleClick(handle)
		expect(height()).toBe(378)
		fireEvent.keyDown(handle, { key: 'Enter' })
		fireEvent.click(screen.getByRole('button', { name: '收起' }))
		expect(screen.getByText('分屏')).toBeTruthy()
		expect(screen.getByTestId('panel').style.height).toBe('')
	})
	it('expands a collapsed panel when dragged and ignores another pointer and non-primary buttons', () => {
		render(<Fixture initiallyOpen={false} />)
		pointer(screen.getByRole('separator'), 'pointerdown', 700, 1, 2)
		expect(document.body.style.cursor).toBe('')
		pointer(screen.getByRole('separator'), 'pointerdown', 700)
		pointer(window, 'pointermove', 400, 2)
		expect(screen.getByTestId('panel').style.height).toBe('')
		pointer(window, 'pointermove', 400)
		expect(height()).toBe(440)
		pointer(window, 'pointerup', 400)
	})
	it.each(['pointercancel', 'blur', 'unmount', 'lostpointercapture'])('cleans up cursor and selection after %s', (end) => {
		document.body.style.cursor = 'crosshair'
		document.body.style.userSelect = 'text'
		const view = render(<Fixture />)
		const handle = screen.getByRole('separator')
		pointer(handle, 'pointerdown', 700)
		pointer(window, 'pointermove', 650)
		expect(document.body.style.cursor).toBe('row-resize')
		expect(document.body.style.userSelect).toBe('none')
		if (end === 'unmount') view.unmount()
		else if (end === 'lostpointercapture') pointer(handle, end, 700)
		else if (end === 'blur') fireEvent(window, new Event('blur'))
		else pointer(window, end, 700)
		expect(document.body.style.cursor).toBe('crosshair')
		expect(document.body.style.userSelect).toBe('text')
	})
	it('ignores invalid preferences and continues resizing when storage is blocked', () => {
		localStorage.setItem(CHAT_HEIGHT_STORAGE_KEY, 'NaN')
		render(<Fixture />)
		expect(height()).toBe(378)
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('disabled') })
		drag(600, 500)
		expect(height()).toBe(478)
	})
})
