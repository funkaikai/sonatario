import { Bold, Redo2, RemoveFormatting, Undo2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import type { ReadingAnnotation, ReadingAnnotationColor } from '~/lib/reading-annotations'
import { ReadingAnnotationEngine } from './reading-annotation-engine'
import { ReadingAnnotationHistory } from './reading-annotation-history'
import type { ReadingSpeakerLabels } from './reading-speaker-labels'
import './reading-annotations.css'

const colors: { color: ReadingAnnotationColor; label: string }[] = [
	{ color: 'red', label: '红色文字' }, { color: 'green', label: '绿色文字' },
	{ color: 'blue', label: '蓝色文字' }, { color: 'pink', label: '粉色文字' },
]
const empty: ReadingAnnotation[] = []
interface SelectionTarget { range?: Range; id?: string; x: number; y: number; below: boolean }
interface Props {
	text: string
	query: string
	annotations?: ReadingAnnotation[]
	disabled?: boolean
	className?: string
	speakerLabels?: ReadingSpeakerLabels
	onChange: (annotations: ReadingAnnotation[]) => Promise<boolean>
}

export default function ReadingAnnotatedText({ text, query, annotations = empty, disabled = false, className, speakerLabels, onChange }: Props) {
	const root = useRef<HTMLDivElement>(null)
	const toolbar = useRef<HTMLDivElement>(null)
	const engine = useRef<ReadingAnnotationEngine | null>(null)
	const history = useRef(new ReadingAnnotationHistory())
	const controls = useRef<HTMLDivElement>(null)
	const localEchoes = useRef<{ signature: string }[]>([])
	const [, refreshHistory] = useState(0)
	const [target, setTarget] = useState<SelectionTarget | null>(null)
	const saved = useMemo(() => JSON.stringify(annotations), [annotations])
	useLayoutEffect(() => {
		const highlighter = new ReadingAnnotationEngine(root.current!, text, '')
		engine.current = highlighter
		history.current.reset()
		localEchoes.current = []
		refreshHistory((value) => value + 1)
		setTarget(null)
		return () => { engine.current = null; highlighter.dispose() }
	}, [text])
	useLayoutEffect(() => {
		const current = engine.current!
		if (current.setSpeakerLabels(speakerLabels)) setTarget(null)
		if (current.setQuery(query)) setTarget(null)
		const echo = localEchoes.current.findIndex((entry) => entry.signature === saved)
		if (echo !== -1) {
			// Acknowledging an older queued snapshot must not undo a newer local mark.
			localEchoes.current.splice(0, echo + 1)
			return
		}
		if (!localEchoes.current.length && current.restore(JSON.parse(saved) as ReadingAnnotation[])) setTarget(null)
	}, [text, query, saved, speakerLabels])

	useEffect(() => {
		if (disabled) { setTarget(null); return }
		const container = root.current!
		let selecting = false
		const close = () => setTarget(null)
		const show = (range: Range, id?: string) => {
			const snapshot = range.cloneRange()
			setTarget((previous) => {
				// Repeated selectionchange events must not move tools under the pointer.
				if (previous && (id ? previous.id === id : !previous.id && previous.range
					&& previous.range.compareBoundaryPoints(Range.START_TO_START, snapshot) === 0
					&& previous.range.compareBoundaryPoints(Range.END_TO_END, snapshot) === 0)) return previous
				const rect = snapshot.getBoundingClientRect()
				const viewport = container.closest('[data-reading-scroll]')?.getBoundingClientRect()
				if (rect.bottom < (viewport?.top ?? 0) || rect.top > window.innerHeight) return null
				return {
					range: id ? undefined : snapshot, id,
					x: Math.max(144, Math.min(window.innerWidth - 144, rect.left + rect.width / 2)),
					y: rect.top < (viewport?.top ?? 0) + 48 ? rect.bottom + 8 : rect.top - 8,
					below: rect.top < (viewport?.top ?? 0) + 48,
				}
			})
		}
		const selection = () => {
			// Keep the drag path clear until selection finishes, including upward drags.
			if (selecting) return
			const value = window.getSelection()
			// Browsers may deliver a collapsed selectionchange after clicking a saved mark.
			// Pointer-down already closes the old toolbar; keep the newly opened mark tools.
			if (!value?.rangeCount || value.isCollapsed) return
			const range = value.getRangeAt(0)
			if (!container.contains(range.startContainer) || !container.contains(range.endContainer) || !range.toString().trim()) { close(); return }
			show(range)
		}
		const click = (event: MouseEvent) => {
			if (!window.getSelection()?.isCollapsed) return
			const node = event.target instanceof HTMLElement ? event.target.closest('mark') : null
			if (!node || !container.contains(node)) return
			const id = engine.current?.idAt(node)
			if (!id) return
			const range = document.createRange()
			range.selectNodeContents(node)
			show(range, id)
		}
		const pointerDown = (event: PointerEvent) => {
			if (!(event.target instanceof Node) || toolbar.current?.contains(event.target)) return
			selecting = container.contains(event.target)
			close()
		}
		const pointerUp = () => { if (selecting) { selecting = false; selection() } }
		const cancelSelection = () => { selecting = false; close() }
		const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
		const keyup = (event: KeyboardEvent) => { if (event.key !== 'Escape') selection() }
		container.addEventListener('mouseup', selection)
		container.addEventListener('keyup', keyup)
		container.addEventListener('click', click)
		document.addEventListener('selectionchange', selection)
		document.addEventListener('pointerdown', pointerDown)
		document.addEventListener('pointerup', pointerUp)
		document.addEventListener('pointercancel', cancelSelection)
		document.addEventListener('keydown', keydown)
		window.addEventListener('blur', cancelSelection)
		window.addEventListener('resize', close)
		window.addEventListener('scroll', close, true)
		return () => {
			container.removeEventListener('mouseup', selection)
			container.removeEventListener('keyup', keyup)
			container.removeEventListener('click', click)
			document.removeEventListener('selectionchange', selection)
			document.removeEventListener('pointerdown', pointerDown)
			document.removeEventListener('pointerup', pointerUp)
			document.removeEventListener('pointercancel', cancelSelection)
			document.removeEventListener('keydown', keydown)
			window.removeEventListener('blur', cancelSelection)
			window.removeEventListener('resize', close)
			window.removeEventListener('scroll', close, true)
		}
	}, [disabled, text, query])

	useEffect(() => {
		const keydown = (event: KeyboardEvent) => {
			if (disabled || !(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'z') return
			const element = event.target instanceof HTMLElement ? event.target : null
			if (element?.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) return
			const focus = window.getSelection()?.focusNode
			if (!element || !(root.current?.contains(element) || root.current?.closest('[data-reading-scroll]')?.contains(element)
				|| controls.current?.contains(element) || toolbar.current?.contains(element)
				|| (element === document.body && focus && root.current?.contains(focus)))) return
			if (event.shiftKey ? !history.current.canRedo : !history.current.canUndo) return
			event.preventDefault()
			replay(event.shiftKey ? 'redo' : 'undo')
		}
		document.addEventListener('keydown', keydown)
		return () => document.removeEventListener('keydown', keydown)
	})

	function persist(next: ReadingAnnotation[]) {
		const current = engine.current
		const echo = { signature: JSON.stringify(next) }
		localEchoes.current.push(echo)
		// Only recent state echoes are relevant; undo snapshots have their own bounded history.
		let size = localEchoes.current.reduce((total, entry) => total + entry.signature.length, 0)
		while (localEchoes.current.length > 1 && (localEchoes.current.length > 50 || size > 2 * 1024 * 1024)) size -= localEchoes.current.shift()!.signature.length
		refreshHistory((value) => value + 1)
		const failed = () => {
			if (!root.current || engine.current !== current) return
			localEchoes.current = localEchoes.current.filter((entry) => entry !== echo)
			toast.error('标记未能写入本机文件，请重新标记后重试。')
		}
		void onChange(next).then((ok) => { if (!ok) failed() }).catch(failed)
	}

	function replay(direction: 'undo' | 'redo') {
		if (!engine.current || disabled) return
		const next = history.current[direction](engine.current.marks)
		if (!next) return
		engine.current.restore(next)
		setTarget(null)
		window.getSelection()?.removeAllRanges()
		root.current?.focus({ preventScroll: true })
		persist(next)
	}

	function change(style?: { color?: ReadingAnnotationColor; bold?: boolean }) {
		const current = engine.current
		if (!current || !target || disabled) return
		const previous = current.marks
		const existing = previous.find((mark) => mark.id === target.id)
		const next = !style ? current.remove(target.id ? [target.id] : target.range ? current.idsInRange(target.range) : [])
			: existing ? style.color && style.color === existing.color ? current.clearColor(existing.id) : current.update(existing.id, style)
				: target.range ? current.apply(target.range, style) : null
		setTarget(null)
		window.getSelection()?.removeAllRanges()
		root.current?.focus({ preventScroll: true })
		if (!next) { toast.error('暂时无法标记这段文字，请缩小选区后重试。'); return }
		if (history.current.record(previous, next)) persist(next)
	}

	const existing = engine.current?.marks.find((mark) => mark.id === target?.id)
	return <>
		{!disabled && <div ref={controls} className="-mt-4 mb-4 flex justify-end gap-1" role="group" aria-label="标记历史">
			<Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={!history.current.canUndo}
				aria-label="撤销标记" title="撤销标记（⌘Z / Ctrl+Z）" onClick={() => replay('undo')}><Undo2 className="h-3.5 w-3.5" />撤销</Button>
			<Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={!history.current.canRedo}
				aria-label="重做标记" title="重做标记（⌘Shift+Z / Ctrl+Shift+Z）" onClick={() => replay('redo')}><Redo2 className="h-3.5 w-3.5" />重做</Button>
		</div>}
		<div ref={root} className={className} tabIndex={-1} aria-label="阅读稿正文" />
		{target && !disabled && createPortal(
			<div ref={toolbar} role="toolbar" aria-label="阅读稿标记" className="vibe-reading-toolbar"
				style={{ left: target.x, top: target.y, transform: target.below ? 'translateX(-50%)' : 'translate(-50%, -100%)' }}
				onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}>
				{colors.map(({ color, label }) => <button key={color} type="button" aria-label={label} title={label}
					aria-pressed={existing?.color === color} onClick={() => change({ color })} className="vibe-reading-tool">
					<span data-reading-color={color} className="vibe-reading-swatch" />
				</button>)}
				<span className="mx-1 h-5 w-px bg-border" />
				<button type="button" aria-label="加粗" aria-pressed={existing?.bold === true} title="加粗" className="vibe-reading-tool"
					onClick={() => change({ bold: existing ? !existing.bold : true })}><Bold className="h-4 w-4" /></button>
				<button type="button" aria-label="清除此处标记" title="清除此处标记" className="vibe-reading-tool !w-auto gap-1 px-2 text-xs" onClick={() => change()}>
					<RemoveFormatting className="h-4 w-4" />清除
				</button>
			</div>, document.body,
		)}
	</>
}
