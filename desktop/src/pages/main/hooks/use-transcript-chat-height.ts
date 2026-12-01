import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'

export const CHAT_HEIGHT_STORAGE_KEY = 'vibe_transcript_chat_height'
const TITLEBAR_HEIGHT = 56
const READER_MIN_HEIGHT = 220

function limits() {
	const available = Math.max(0, window.innerHeight - TITLEBAR_HEIGHT)
	const max = Math.max(0, Math.min(available * 0.7, available - READER_MIN_HEIGHT))
	return { available, min: Math.min(240, max), max, threshold: available * 0.7 }
}
function clamp(value: number) {
	const { min, max } = limits()
	return Math.round(Math.max(min, Math.min(max, value)))
}
function defaultHeight() { return clamp(limits().available * 0.4) }
function readHeight() {
	try {
		const value = Number(window.localStorage.getItem(CHAT_HEIGHT_STORAGE_KEY))
		if (Number.isFinite(value) && value > 0 && value < 10_000) return value
	} catch { /* A private window can still resize for the current session. */ }
	return defaultHeight()
}
function persist(height: number) {
	try { window.localStorage.setItem(CHAT_HEIGHT_STORAGE_KEY, String(height)) } catch { /* Best effort. */ }
}
interface Drag {
	id: number
	y: number
	height: number
	target: HTMLElement
	moved: boolean
	cursor: string
	select: string
}

/** Resize locally; snap to a chat-only workspace without discarding the mounted reader. */
export function useTranscriptChatHeight(expanded: boolean, expand: () => void) {
	const [preferred, setPreferred] = useState(readHeight)
	const [focused, setFocused] = useState(false)
	const [dragging, setDragging] = useState(false)
	const [bounds, setBounds] = useState(limits)
	const value = useRef(preferred)
	const focus = useRef(focused)
	const drag = useRef<Drag | null>(null)
	const dragged = useRef(false)
	const live = useRef({ expanded, expand })
	live.current = { expanded, expand }
	const resize = useCallback((height: number) => {
		value.current = clamp(height)
		setPreferred(value.current)
	}, [])
	const setFocus = useCallback((next: boolean) => { focus.current = next; setFocused(next) }, [])
	const finish = useCallback(() => {
		const current = drag.current
		if (!current) return
		drag.current = null
		document.body.style.cursor = current.cursor
		document.body.style.userSelect = current.select
		if (current.target.hasPointerCapture?.(current.id)) current.target.releasePointerCapture(current.id)
		setDragging(false)
		if (current.moved) persist(value.current)
	}, [])

	useEffect(() => {
		const onMove = (event: PointerEvent) => {
			const current = drag.current
			if (!current || current.id !== event.pointerId) return
			event.preventDefault()
			if (!current.moved) {
				if (Math.abs(current.y - event.clientY) < 4) return
				current.moved = true
				dragged.current = true
				document.body.style.cursor = 'row-resize'
				document.body.style.userSelect = 'none'
				if (!live.current.expanded) live.current.expand()
				setDragging(true)
			}
			const raw = current.height + current.y - event.clientY
			const { available, threshold } = limits()
			if (focus.current) {
				// A separate return threshold avoids flickering around the snap boundary.
				if (raw < available * 0.62) { setFocus(false); resize(raw) }
			} else if (raw >= threshold) setFocus(true)
			else resize(raw)
		}
		const onEnd = (event: PointerEvent) => { if (event.pointerId === drag.current?.id) finish() }
		const onResize = () => { finish(); setBounds(limits()) }
		window.addEventListener('pointermove', onMove, { passive: false })
		window.addEventListener('pointerup', onEnd)
		window.addEventListener('pointercancel', onEnd)
		window.addEventListener('blur', finish)
		window.addEventListener('resize', onResize)
		return () => {
			finish()
			window.removeEventListener('pointermove', onMove)
			window.removeEventListener('pointerup', onEnd)
			window.removeEventListener('pointercancel', onEnd)
			window.removeEventListener('blur', finish)
			window.removeEventListener('resize', onResize)
		}
	}, [finish, resize, setFocus])
	useEffect(() => { if (!expanded) { finish(); setFocus(false) } }, [expanded, finish, setFocus])

	function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
		if (event.button !== 0 || event.isPrimary === false || drag.current) return
		event.preventDefault()
		const sectionHeight = event.currentTarget.closest('section')?.getBoundingClientRect().height
		dragged.current = false
		drag.current = { id: event.pointerId, y: event.clientY,
			height: live.current.expanded ? focus.current ? limits().available : clamp(value.current) : sectionHeight || 140,
			target: event.currentTarget, moved: false, cursor: document.body.style.cursor, select: document.body.style.userSelect }
		event.currentTarget.setPointerCapture?.(event.pointerId)
	}
	function onClick(event: MouseEvent<HTMLElement>) {
		if (dragged.current && event.detail > 0) event.preventDefault()
		dragged.current = false
	}
	function restore() { finish(); setFocus(false) }
	function reset() { restore(); resize(defaultHeight()); persist(value.current); live.current.expand() }
	function onKeyDown(event: KeyboardEvent<HTMLElement>) {
		if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', 'Escape'].includes(event.key)) return
		event.preventDefault()
		finish()
		if (event.key === 'Escape') { restore(); return }
		live.current.expand()
		if (event.key === 'End') { setFocus(true); return }
		if (event.key === 'Enter') { setFocus(!focus.current); return }
		if (event.key === 'Home') { setFocus(false); resize(limits().min) }
		else if (focus.current && event.key === 'ArrowDown') setFocus(false)
		else if (!focus.current) {
			const next = clamp(value.current) + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 64 : 32)
			if (next >= limits().threshold) setFocus(true)
			else resize(next)
		}
		persist(value.current)
	}
	return {
		height: focused && expanded ? bounds.available : clamp(preferred), focused: focused && expanded,
		dragging, min: bounds.min, max: bounds.available, restore,
		handleProps: { onPointerDown, onLostPointerCapture: finish, onDoubleClick: reset, onKeyDown, onClick },
	}
}
