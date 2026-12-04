// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseReadingAnnotations, type ReadingAnnotation } from '~/lib/reading-annotations'
import ReadingAnnotatedText from './reading-annotated-text'
import { ReadingAnnotationEngine } from './reading-annotation-engine'
import { readingSpeakerLabels } from './reading-speaker-labels'

const mocks = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('sonner', () => ({ toast: mocks }))
const text = '第一段：开源标注。\n\n第二段：原文保留。'
beforeEach(() => {
	vi.clearAllMocks()
	Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true,
		value: () => ({ top: 100, bottom: 124, left: 180, right: 280, width: 100, height: 24 }),
	})
})
afterEach(() => { cleanup(); document.body.replaceChildren(); vi.restoreAllMocks() })

function rangeIn(root: HTMLElement, start: number, end: number, endParagraph = 0) {
	const paragraphs = root.querySelectorAll('p')
	const range = document.createRange()
	// Used on fresh paragraphs, before the real library adds wrappers.
	range.setStart(paragraphs[0].firstChild!, start)
	range.setEnd(paragraphs[endParagraph].firstChild!, end)
	return range
}
function select(root: HTMLElement, start = 4, end = 8) {
	const range = rangeIn(root, start, end)
	act(() => { const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range) })
	fireEvent.mouseUp(root)
}

describe('web-highlighter integration', () => {
	it('keeps canonical offsets across speaker labels, search rebuilds and display-name changes', () => {
		const source = '[发言人 1] 第一位说话。\n\n[发言人 2] 第二位说话。'
		const segments = [{ start: 0, stop: 1, text: '第一位说话。', speaker: 0 }, { start: 1, stop: 2, text: '第二位说话。', speaker: 1 }]
		const root = document.createElement('div'); document.body.append(root)
		const engine = new ReadingAnnotationEngine(root, source, '', readingSpeakerLabels(segments, undefined))
		const [first, second] = root.querySelectorAll('p')
		const range = document.createRange()
		range.setStart(first.querySelector('.vibe-reading-speaker-source')!.firstChild!, 1)
		range.setEnd(second.lastChild!, 2)
		const marks = engine.apply(range, { color: 'red' })!
		expect(marks).toHaveLength(1)
		expect(marks[0]).toMatchObject({ text: '发言人 1] 第一位说话。[发言人 2] 第二',
			startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 1 }, endMeta: { parentTagName: 'P', parentIndex: 1, textOffset: 10 },
		})
		expect(parseReadingAnnotations(marks, source)).toEqual(marks)
		engine.setQuery('第二')
		engine.setSpeakerLabels(readingSpeakerLabels(segments, { 0: '张三' }))
		expect(first.querySelector('[data-reading-speaker]')?.getAttribute('data-reading-speaker')).toBe('张三：')
		expect([...root.querySelectorAll('[data-reading-color="red"]')].map((node) => node.textContent).join('')).toBe(marks[0].text)
		expect(root.querySelector('.vibe-reading-search')?.textContent).toBe('第二')
		expect(root.textContent).toBe(source.replace('\n\n', ''))
		engine.dispose()
	})

	it('creates, persists and restores a cross-paragraph highlight without changing text', () => {
		const root = document.createElement('div'); document.body.append(root)
		const engine = new ReadingAnnotationEngine(root, text, '')
		const original = root.textContent
		const marks = engine.apply(rangeIn(root, 4, 5, 1), { color: 'yellow' })!
		expect(marks).toHaveLength(1)
		expect(parseReadingAnnotations(marks, text)).toEqual(marks)
		expect(marks[0].text).toBe('开源标注。第二段：原')
		expect([...root.querySelectorAll('[data-reading-color="yellow"]')].map((node) => node.textContent).join('')).toBe(marks[0].text)
		expect(root.textContent).toBe(original)
		engine.dispose()
		const reopened = new ReadingAnnotationEngine(root, text, '')
		reopened.restore(JSON.parse(JSON.stringify(marks)))
		expect([...root.querySelectorAll('[data-reading-color="yellow"]')].map((node) => node.textContent).join('')).toBe(marks[0].text)
		expect(root.textContent).toBe(original)
		reopened.remove([marks[0].id])
		expect(root.querySelector('mark')).toBeNull()
		expect(root.textContent).toBe(original)
		reopened.dispose()
	})

	it('combines overlapping colors and bold, while keeping transient search out of saved marks', () => {
		const root = document.createElement('div'); document.body.append(root)
		const engine = new ReadingAnnotationEngine(root, text, '')
		const marks = engine.apply(rangeIn(root, 4, 8), { color: 'green' })!
		engine.update(marks[0].id, { bold: true })
		expect(root.querySelector('mark')?.style.fontWeight).toBe('700')
		const range = document.createRange()
		const nodes = document.createTreeWalker(root.querySelector('p')!, NodeFilter.SHOW_TEXT)
		let offset = 0
		while (nodes.nextNode()) {
			const node = nodes.currentNode
			const length = node.textContent!.length
			if (offset <= 6 && offset + length > 6) range.setStart(node, 6 - offset)
			if (offset < 9 && offset + length >= 9) range.setEnd(node, 9 - offset)
			offset += length
		}
		const overlaps = engine.apply(range, { color: 'pink' })!
		expect(overlaps).toHaveLength(2)
		expect(root.querySelector<HTMLElement>('[data-reading-color="pink"]')?.style.fontWeight).toBe('700')
		engine.dispose()
		const search = new ReadingAnnotationEngine(root, text, '开源')
		search.restore(overlaps)
		expect(root.querySelector('.vibe-reading-search')?.textContent).toBe('开源')
		expect(search.marks).toEqual(overlaps)
		search.dispose()
	})

	it('clears only marks that actually overlap a selection, not adjacent marks', () => {
		const root = document.createElement('div'); document.body.append(root)
		const engine = new ReadingAnnotationEngine(root, text, '')
		const [mark] = engine.apply(rangeIn(root, 0, 3), { bold: true })!
		const rest = document.createRange()
		const walker = document.createTreeWalker(root.querySelector('p')!, NodeFilter.SHOW_TEXT)
		const nodes: Node[] = []
		while (walker.nextNode()) if (walker.currentNode.textContent) nodes.push(walker.currentNode)
		rest.setStart(nodes[nodes.length - 1], 0)
		rest.setEnd(nodes[nodes.length - 1], 1)
		expect(engine.idsInRange(rest)).toEqual([])
		rest.selectNodeContents(root.querySelector('mark')!)
		expect(engine.idsInRange(rest)).toEqual([mark.id])
		engine.dispose()
	})

	it('keeps existing paragraph and mark nodes when adding, restyling or acknowledging marks', () => {
		const root = document.createElement('div'); document.body.append(root)
		const engine = new ReadingAnnotationEngine(root, text, '')
		const paragraphs = [...root.querySelectorAll('p')]
		const [first] = engine.apply(rangeIn(root, 0, 3), { color: 'red' })!
		const firstNode = root.querySelector('mark')!
		const next = document.createRange()
		next.setStart(paragraphs[1].firstChild!, 0); next.setEnd(paragraphs[1].firstChild!, 3)
		const marks = engine.apply(next, { color: 'blue' })!
		const secondNode = paragraphs[1].querySelector('mark')!
		engine.update(first.id, { bold: true })
		expect(root.querySelector('mark')).toBe(firstNode)
		expect(firstNode.style.fontWeight).toBe('700')
		expect(paragraphs[1].querySelector('mark')).toBe(secondNode)
		expect([...root.querySelectorAll('p')]).toEqual(paragraphs)
		const current = engine.marks
		expect(engine.restore(JSON.parse(JSON.stringify(current)))).toBe(false)
		expect(root.querySelector('mark')).toBe(firstNode)
		engine.remove([first.id])
		expect(paragraphs[0].querySelector('mark')).toBeNull()
		expect(paragraphs[1].querySelector('mark')).toBe(secondNode)
		engine.restore(current)
		expect(paragraphs[1].querySelector('mark')).toBe(secondNode)
		expect(engine.marks).toHaveLength(marks.length)
		expect(root.textContent).toBe('第一段：开源标注。第二段：原文保留。')
		engine.dispose()
	})

	it('replays connected cross-paragraph marks and search without touching unrelated paragraphs', () => {
		const source = text + '\n\n第三段：不参与标记。'
		const root = document.createElement('div'); document.body.append(root)
		const engine = new ReadingAnnotationEngine(root, source, '原文')
		const unrelated = root.querySelectorAll('p')[2].firstChild
		const initial = engine.apply(rangeIn(root, 4, 3, 1), { color: 'red' })!
		const selection = document.createRange()
		selection.selectNodeContents(root.querySelector('mark')!)
		const overlapping = engine.apply(selection, { bold: true })!
		engine.remove([initial[0].id])
		expect(root.querySelector('[data-reading-color]')).toBeNull()
		expect(root.querySelector('mark')?.style.fontWeight).toBe('700')
		expect(root.querySelector('.vibe-reading-search')?.textContent).toBe('原文')
		expect(root.querySelectorAll('p')[2].firstChild).toBe(unrelated)
		engine.restore(overlapping)
		expect(root.querySelector('[data-reading-color="red"]')).toBeTruthy()
		engine.restore(initial)
		expect(root.querySelector('mark')?.style.fontWeight).toBe('')
		expect(root.querySelectorAll('p')[2].firstChild).toBe(unrelated)
		engine.setQuery('')
		expect(root.querySelector('.vibe-reading-search')).toBeNull()
		expect(root.querySelector('[data-reading-color="red"]')).toBeTruthy()
		expect(root.textContent).toBe('第一段：开源标注。第二段：原文保留。第三段：不参与标记。')
		engine.dispose()
	})
})

describe('reading selection toolbar', () => {
	it('waits until the pointer is released before showing tools, even when the drag ends outside the text', () => {
		render(<ReadingAnnotatedText text={text} query="" onChange={vi.fn()} />)
		const root = screen.getByLabelText('阅读稿正文')
		fireEvent.pointerDown(root)
		select(root)
		fireEvent(document, new Event('selectionchange'))
		expect(screen.queryByRole('toolbar')).toBeNull()
		fireEvent.pointerUp(document.body)
		expect(screen.getByRole('toolbar', { name: '阅读稿标记' })).toBeTruthy()
	})

	it('keeps the same tools and position when hovering them and receiving unchanged selection events', () => {
		const save = vi.fn().mockResolvedValue(true)
		render(<ReadingAnnotatedText text={text} query="" onChange={save} />)
		const root = screen.getByLabelText('阅读稿正文')
		select(root)
		const tools = screen.getByRole('toolbar', { name: '阅读稿标记' })
		const position = tools.getAttribute('style')
		const bounds = vi.spyOn(Range.prototype, 'getBoundingClientRect')
		bounds.mockReturnValue({ top: 220, bottom: 244, left: 300, right: 400, width: 100, height: 24 } as DOMRect)
		fireEvent.pointerEnter(tools)
		fireEvent.mouseMove(screen.getByRole('button', { name: '蓝色文字' }))
		fireEvent(document, new Event('selectionchange'))
		fireEvent.mouseUp(tools)
		expect(screen.getByRole('toolbar')).toBe(tools)
		expect(tools.getAttribute('style')).toBe(position)
		expect(bounds).not.toHaveBeenCalled()
		expect(window.getSelection()?.toString()).toBe('开源标注')
		fireEvent.pointerDown(screen.getByRole('button', { name: '蓝色文字' }))
		fireEvent.pointerUp(screen.getByRole('button', { name: '蓝色文字' }))
		fireEvent.click(screen.getByRole('button', { name: '蓝色文字' }))
		expect(root.querySelector('[data-reading-color="blue"]')?.textContent).toBe('开源标注')
		expect(save).toHaveBeenCalledTimes(1)
	})

	it('resets an interrupted drag and allows the next keyboard selection', () => {
		render(<ReadingAnnotatedText text={text} query="" onChange={vi.fn()} />)
		const root = screen.getByLabelText('阅读稿正文')
		fireEvent.pointerDown(root)
		select(root)
		fireEvent.pointerCancel(document)
		expect(screen.queryByRole('toolbar')).toBeNull()
		fireEvent.keyUp(root, { key: 'ArrowRight', shiftKey: true })
		expect(screen.getByRole('toolbar')).toBeTruthy()
		fireEvent.pointerDown(document.body)
		expect(screen.queryByRole('toolbar')).toBeNull()
	})

	it('selects literal text, applies color, then edits bold and clears an existing mark', async () => {
		const save = vi.fn().mockResolvedValue(true)
		render(<ReadingAnnotatedText text={text} query="" onChange={save} />)
		const root = screen.getByLabelText('阅读稿正文')
		select(root)
		expect(screen.getByRole('toolbar', { name: '阅读稿标记' })).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '蓝色文字' }))
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
		const [marks] = save.mock.calls[0] as [ReadingAnnotation[]]
		expect(marks[0]).toMatchObject({ color: 'blue', text: '开源标注' })
		fireEvent.click(root.querySelector('mark')!)
		fireEvent(document, new Event('selectionchange'))
		fireEvent.click(screen.getByRole('button', { name: '加粗' }))
		expect(root.querySelector('mark')?.style.fontWeight).toBe('700')
		fireEvent.click(root.querySelector('mark')!)
		fireEvent.click(screen.getByRole('button', { name: '清除此处标记' }))
		expect(save).toHaveBeenLastCalledWith([])
		expect(root.querySelector('mark')).toBeNull()
	})

	it('keeps marks through search changes and clears the toolbar on a document change', () => {
		const save = vi.fn().mockResolvedValue(true)
		const { rerender } = render(<ReadingAnnotatedText text={text} query="" onChange={save} />)
		select(screen.getByLabelText('阅读稿正文'))
		fireEvent.click(screen.getByRole('button', { name: '红色文字' }))
		const [marks] = save.mock.calls[0] as [ReadingAnnotation[]]
		rerender(<ReadingAnnotatedText text={text} query="开源" annotations={marks} onChange={save} />)
		expect(screen.getByLabelText('阅读稿正文').querySelector('.vibe-reading-search')?.textContent).toBe('开源')
		rerender(<ReadingAnnotatedText text="不同的文稿" query="" onChange={save} />)
		expect(screen.queryByRole('toolbar')).toBeNull()
		expect(screen.getByLabelText('阅读稿正文').textContent).toBe('不同的文稿')
		expect(screen.getByLabelText('阅读稿正文').querySelector('mark')).toBeNull()
	})

	it('does not annotate provisional text or selections outside the reading draft', () => {
		const save = vi.fn()
		const { rerender } = render(<ReadingAnnotatedText text={text} query="" disabled onChange={save} />)
		select(screen.getByLabelText('阅读稿正文'))
		expect(screen.queryByRole('toolbar')).toBeNull()
		rerender(<ReadingAnnotatedText text={text} query="" onChange={save} />)
		const external = document.createElement('p'); external.textContent = '外部文字'; document.body.append(external)
		const range = document.createRange(); range.selectNodeContents(external)
		act(() => { window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range) })
		fireEvent(document, new Event('selectionchange'))
		expect(screen.queryByRole('toolbar')).toBeNull()
		expect(save).not.toHaveBeenCalled()
	})

	it('dismisses selection tools with Escape and leaves the selected text unchanged', () => {
		const save = vi.fn()
		render(<ReadingAnnotatedText text={text} query="" onChange={save} />)
		const root = screen.getByLabelText('阅读稿正文')
		select(root)
		fireEvent.keyDown(root, { key: 'Escape' })
		fireEvent.keyUp(root, { key: 'Escape' })
		expect(screen.queryByRole('toolbar')).toBeNull()
		expect(root.textContent).toBe('第一段：开源标注。第二段：原文保留。')
		expect(save).not.toHaveBeenCalled()
	})

	it('reports a failed local save and never renders source text as HTML', async () => {
		const save = vi.fn().mockResolvedValue(false)
		render(<ReadingAnnotatedText text={text + '\n\n<script>alert(1)</script>'} query="" onChange={save} />)
		const root = screen.getByLabelText('阅读稿正文')
		expect(root.querySelector('script')).toBeNull()
		select(root)
		fireEvent.click(screen.getByRole('button', { name: '加粗' }))
		await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('未能写入')))
	})

	it('undoes and redoes color, bold and clearing, including after saved props are refreshed', () => {
		const save = vi.fn().mockResolvedValue(true)
		const { rerender } = render(<ReadingAnnotatedText text={text} query="" onChange={save} />)
		const root = screen.getByLabelText('阅读稿正文')
		expect(screen.getByRole('button', { name: '撤销标记' }).hasAttribute('disabled')).toBe(true)
		select(root)
		fireEvent.click(screen.getByRole('button', { name: '红色文字' }))
		const [red] = save.mock.calls[0] as [ReadingAnnotation[]]
		rerender(<ReadingAnnotatedText text={text} query="" annotations={red} onChange={save} />)
		fireEvent.click(root.querySelector('mark')!)
		fireEvent.click(screen.getByRole('button', { name: '加粗' }))
		expect(root.querySelector('mark')?.style.fontWeight).toBe('700')
		fireEvent.click(screen.getByRole('button', { name: '撤销标记' }))
		expect(root.querySelector('mark')?.style.fontWeight).toBe('')
		expect(root.querySelector('mark')?.dataset.readingColor).toBe('red')
		fireEvent.keyDown(root, { key: 'z', metaKey: true })
		expect(root.querySelector('mark')).toBeNull()
		expect(save).toHaveBeenLastCalledWith([])
		fireEvent.keyDown(root, { key: 'Z', metaKey: true, shiftKey: true })
		expect(root.querySelector('mark')?.dataset.readingColor).toBe('red')
		fireEvent.click(screen.getByRole('button', { name: '重做标记' }))
		expect(root.querySelector('mark')?.style.fontWeight).toBe('700')
		fireEvent.click(root.querySelector('mark')!)
		fireEvent.click(screen.getByRole('button', { name: '清除此处标记' }))
		expect(root.querySelector('mark')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '撤销标记' }))
		expect(root.querySelector('mark')?.style.fontWeight).toBe('700')
		expect(root.textContent).toBe('第一段：开源标注。第二段：原文保留。')
	})

	it('toggles the same font color off while keeping bold and can undo that toggle', () => {
		const save = vi.fn().mockResolvedValue(true)
		render(<ReadingAnnotatedText text={text} query="" onChange={save} />)
		const root = screen.getByLabelText('阅读稿正文')
		select(root)
		fireEvent.click(screen.getByRole('button', { name: '红色文字' }))
		fireEvent.click(root.querySelector('mark')!)
		fireEvent.click(screen.getByRole('button', { name: '加粗' }))
		fireEvent.click(root.querySelector('mark')!)
		fireEvent.click(screen.getByRole('button', { name: '红色文字' }))
		expect(root.querySelector('mark')?.dataset.readingColor).toBeUndefined()
		expect(root.querySelector('mark')?.style.fontWeight).toBe('700')
		fireEvent.click(screen.getByRole('button', { name: '撤销标记' }))
		expect(root.querySelector('mark')?.dataset.readingColor).toBe('red')
	})

	it('keeps history on search refresh, resets it for a new draft and preserves input undo shortcuts', () => {
		const save = vi.fn().mockResolvedValue(true)
		const { rerender } = render(<><textarea aria-label="聊天输入" /><ReadingAnnotatedText text={text} query="" onChange={save} /></>)
		select(screen.getByLabelText('阅读稿正文'))
		fireEvent.click(screen.getByRole('button', { name: '红色文字' }))
		const [red] = save.mock.calls[0] as [ReadingAnnotation[]]
		expect(fireEvent.keyDown(screen.getByLabelText('聊天输入'), { key: 'z', ctrlKey: true })).toBe(true)
		expect(save).toHaveBeenCalledTimes(1)
		rerender(<><textarea aria-label="聊天输入" /><ReadingAnnotatedText text={text} query="开源" annotations={red} onChange={save} /></>)
		fireEvent.click(screen.getByRole('button', { name: '撤销标记' }))
		expect(screen.getByLabelText('阅读稿正文').querySelector('[data-reading-color]')).toBeNull()
		expect(screen.getByLabelText('阅读稿正文').querySelector('.vibe-reading-search')).toBeTruthy()
		rerender(<><textarea aria-label="聊天输入" /><ReadingAnnotatedText text="新文稿" query="" onChange={save} /></>)
		expect(screen.getByRole('button', { name: '撤销标记' }).hasAttribute('disabled')).toBe(true)
		expect(screen.getByRole('button', { name: '重做标记' }).hasAttribute('disabled')).toBe(true)
	})

	it('preserves nodes and a new selection through saved-state echoes, including an older echo', () => {
		const save = vi.fn<(marks: ReadingAnnotation[]) => Promise<boolean>>(() => new Promise<boolean>(() => undefined))
		const { rerender } = render(<ReadingAnnotatedText text={text} query="" onChange={save} />)
		const root = screen.getByLabelText('阅读稿正文')
		select(root)
		fireEvent.click(screen.getByRole('button', { name: '红色文字' }))
		const red = save.mock.calls[0][0] as ReadingAnnotation[]
		const node = root.querySelector('mark')!
		fireEvent.click(node)
		fireEvent.click(screen.getByRole('button', { name: '加粗' }))
		const bold = save.mock.calls[1][0] as ReadingAnnotation[]
		const range = document.createRange()
		range.selectNodeContents(root.querySelectorAll('p')[1])
		act(() => { window.getSelection()!.addRange(range) })
		fireEvent.mouseUp(root)
		rerender(<ReadingAnnotatedText text={text} query="" annotations={red} onChange={save} />)
		expect(root.querySelector('mark')).toBe(node)
		expect(node.style.fontWeight).toBe('700')
		expect(screen.getByRole('toolbar', { name: '阅读稿标记' })).toBeTruthy()
		rerender(<ReadingAnnotatedText text={text} query="" annotations={bold} onChange={save} />)
		expect(root.querySelector('mark')).toBe(node)
		expect(window.getSelection()!.toString()).toBe('第二段：原文保留。')
		fireEvent.click(screen.getByRole('button', { name: '蓝色文字' }))
		expect(root.querySelectorAll('[data-reading-color="blue"]')).toHaveLength(1)
		expect(root.querySelector('mark')).toBe(node)
	})
})
