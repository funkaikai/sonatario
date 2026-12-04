import Highlighter from 'web-highlighter'
import { createReadingAnnotationParser, readingParagraphs, type ReadingAnnotation, type ReadingAnnotationColor } from '~/lib/reading-annotations'
import { renderReadingSpeakerLabels, type ReadingSpeakerLabels } from './reading-speaker-labels'

type MarkStyle = { color?: ReadingAnnotationColor; bold?: boolean }
const sameAnchor = (a: ReadingAnnotation, b: ReadingAnnotation) => a.text === b.text
	&& a.startMeta.parentIndex === b.startMeta.parentIndex && a.startMeta.textOffset === b.startMeta.textOffset
	&& a.endMeta.parentIndex === b.endMeta.parentIndex && a.endMeta.textOffset === b.endMeta.textOffset

/** web-highlighter owns text wrapping; the adapter only reconciles changed marks and paragraphs. */
export class ReadingAnnotationEngine {
	private readonly highlighter: Highlighter
	private readonly paragraphs: HTMLParagraphElement[]
	private readonly content: string[]
	private readonly parse: (value: unknown) => ReadingAnnotation[]
	private annotations: ReadingAnnotation[] = []
	private markIndex = new Map<string, { mark: ReadingAnnotation; order: number }>()
	private searchIds = new Set<string>()
	private searchByParagraph = new Map<number, string[]>()
	private query = ''

	constructor(private root: HTMLElement, text: string, query: string, private speakerLabels?: ReadingSpeakerLabels) {
		this.content = readingParagraphs(text)
		this.parse = createReadingAnnotationParser(text)
		this.paragraphs = this.content.map((text) => {
			const paragraph = document.createElement('p')
			paragraph.className = 'whitespace-pre-wrap'
			renderReadingSpeakerLabels(paragraph, text, speakerLabels)
			return paragraph
		})
		this.root.replaceChildren(...this.paragraphs)
		this.highlighter = new Highlighter({ $root: root, wrapTag: 'mark', style: { className: 'vibe-reading-mark' } })
		this.setQuery(query)
	}

	get marks(): ReadingAnnotation[] { return this.annotations }

	setSpeakerLabels(labels?: ReadingSpeakerLabels) {
		if (labels === this.speakerLabels) return false
		const changed = Boolean(this.speakerLabels?.size || labels?.size)
		this.speakerLabels = labels
		if (changed) this.rebuild(new Set(this.paragraphs.keys()))
		return changed
	}

	/** Style changes never recreate text nodes; geometry changes only rebuild related paragraphs. */
	restore(annotations: ReadingAnnotation[]) {
		const next = this.parse(annotations)
		const previous = this.annotations
		const nextIndex = new Map(next.map((mark) => [mark.id, mark]))
		const geometry = previous.filter((mark) => !nextIndex.has(mark.id) || !sameAnchor(mark, nextIndex.get(mark.id)!))
		const previousOrder = previous.filter((mark) => nextIndex.has(mark.id)).map((mark) => mark.id)
		const nextOrder = next.filter((mark) => this.markIndex.has(mark.id)).map((mark) => mark.id)
		const reordered = previousOrder.some((id, index) => id !== nextOrder[index])
		const styles: string[] = []
		for (const mark of next) {
			const old = this.markIndex.get(mark.id)
			if (!old || !sameAnchor(old.mark, mark)) geometry.push(mark)
			else if (reordered || old.mark.color !== mark.color || old.mark.bold !== mark.bold) styles.push(mark.id)
		}
		if (!geometry.length && !styles.length) return false
		this.setMarks(next)
		if (geometry.length) this.rebuild(this.paragraphsFor(geometry), geometry.map((mark) => mark.id))
		this.paintIds(styles)
		return true
	}

	setQuery(query: string) {
		if (this.query === query) return false
		const dirty = new Set(this.searchByParagraph.keys())
		this.query = query
		if (query.trim()) {
			const needle = query.toLocaleLowerCase()
			this.content.forEach((text, index) => { if (text.toLocaleLowerCase().includes(needle)) dirty.add(index) })
		}
		if (dirty.size) this.rebuild(dirty)
		return true
	}

	apply(range: Range, style: MarkStyle): ReadingAnnotation[] | null {
		const start = this.speakerLabels?.size ? this.anchor(range.startContainer, range.startOffset) : undefined
		const end = start ? this.anchor(range.endContainer, range.endOffset) : undefined
		const source = start && end
			? this.addParagraphMark(range, start, end)
			: this.highlighter.fromRange(range, { selection: 'clear' })
		if (!source) return null
		const [created] = this.parse([{ ...source, ...style }])
		if (!created) { this.rebuild(new Set(this.paragraphs.keys()), [source.id]); return null }
		const same = this.annotations.find((mark) => sameAnchor(mark, created))
		if (same) {
			this.setMarks(this.parse(this.annotations.map((mark) => mark.id === same.id
				? { ...mark, ...style, ...(style.color === mark.color ? { color: undefined } : {}) } : mark)))
			this.rebuild(this.paragraphsFor([created]), [created.id, same.id])
		} else {
			const next = this.parse([...this.annotations, created])
			if (next.length !== this.annotations.length + 1) {
				this.rebuild(this.paragraphsFor([created]), [created.id]); return null
			}
			this.setMarks(next)
			// fromRange already wrapped the selection. Repaint split overlaps without replaying marks.
			this.paintParagraphs(this.paragraphsFor([created]))
		}
		return this.annotations
	}

	update(id: string, style: MarkStyle) {
		this.restore(this.annotations.map((mark) => mark.id === id ? { ...mark, ...style } : mark))
		return this.annotations
	}

	clearColor(id: string) { return this.update(id, { color: undefined }) }

	remove(ids: string[]) {
		const removed = new Set(ids)
		this.restore(this.annotations.filter((mark) => !removed.has(mark.id)))
		return this.annotations
	}

	idsInRange(range: Range): string[] {
		const ids = new Set<string>()
		for (const node of this.highlighter.getDoms()) {
			const contents = document.createRange()
			contents.selectNodeContents(node)
			if (range.compareBoundaryPoints(Range.END_TO_START, contents) < 0
				&& range.compareBoundaryPoints(Range.START_TO_END, contents) > 0) for (const id of this.idsAt(node)) ids.add(id)
		}
		return this.annotations.filter((mark) => ids.has(mark.id)).map((mark) => mark.id)
	}

	idAt(node: HTMLElement): string | undefined {
		return this.idsAt(node).map((id) => this.markIndex.get(id)).filter((entry) => entry !== undefined)
			.sort((a, b) => b.order - a.order)[0]?.mark.id
	}

	dispose() { this.highlighter.dispose() }

	private anchor(node: Node, offset: number) {
		const parent = (node instanceof Element ? node : node.parentElement)?.closest('p')
		const parentIndex = parent ? this.paragraphs.indexOf(parent) : -1
		if (!parent || parentIndex < 0) return undefined
		const prefix = document.createRange()
		prefix.selectNodeContents(parent)
		prefix.setEnd(node, offset)
		return { parentTagName: 'P', parentIndex, textOffset: prefix.toString().length }
	}

	private addParagraphMark(range: Range, start: ReadingAnnotation['startMeta'], end: ReadingAnnotation['endMeta']) {
		// Speaker spans preserve the source text, and stored anchors still belong to the enclosing paragraphs.
		const text = range.toString()
		if (!text) return null
		window.getSelection()?.removeAllRanges()
		return this.highlighter.fromStore(start, end, text, crypto.randomUUID())
	}

	private setMarks(marks: ReadingAnnotation[]) {
		this.annotations = marks
		this.markIndex = new Map(marks.map((mark, order) => [mark.id, { mark, order }]))
	}

	private paragraphsFor(marks: ReadingAnnotation[]) {
		const paragraphs = new Set<number>()
		for (const mark of marks) {
			for (let index = mark.startMeta.parentIndex; index <= mark.endMeta.parentIndex; index++) paragraphs.add(index)
		}
		return paragraphs
	}

	private touches(mark: ReadingAnnotation, paragraphs: Set<number>) {
		for (let index = mark.startMeta.parentIndex; index <= mark.endMeta.parentIndex; index++) if (paragraphs.has(index)) return true
		return false
	}

	private rebuild(dirty: Set<number>, removedIds: string[] = []) {
		// A cross-paragraph mark must be replayed as a whole, including any connected marks.
		let size: number
		do {
			size = dirty.size
			for (const mark of this.annotations) {
				if (this.touches(mark, dirty)) for (const index of this.paragraphsFor([mark])) dirty.add(index)
			}
		} while (dirty.size !== size)
		const affected = this.annotations.filter((mark) => this.touches(mark, dirty))
		for (const id of [...removedIds, ...affected.map((mark) => mark.id)]) this.highlighter.cache.remove(id)
		for (const index of dirty) {
			for (const id of this.searchByParagraph.get(index) ?? []) {
				this.highlighter.cache.remove(id)
				this.searchIds.delete(id)
			}
			this.searchByParagraph.delete(index)
			renderReadingSpeakerLabels(this.paragraphs[index], this.content[index], this.speakerLabels)
		}
		for (const mark of affected) this.highlighter.fromStore(mark.startMeta, mark.endMeta, mark.text, mark.id)
		this.highlightSearch(dirty)
		this.paintParagraphs(dirty)
	}

	private idsAt(node: HTMLElement) { return [this.highlighter.getIdByDom(node), ...this.highlighter.getExtraIdByDom(node)] }

	private paint(nodes: Iterable<HTMLElement>) {
		for (const node of nodes) {
			let color: ReadingAnnotationColor | undefined
			let order = -1
			let bold = false
			const ids = this.idsAt(node)
			for (const id of ids) {
				const entry = this.markIndex.get(id)
				if (!entry) continue
				bold ||= entry.mark.bold === true
				if (entry.mark.color && entry.order > order) { color = entry.mark.color; order = entry.order }
			}
			if (color) node.dataset.readingColor = color
			else delete node.dataset.readingColor
			node.style.fontWeight = bold ? '700' : ''
			node.classList.toggle('vibe-reading-search', ids.some((id) => this.searchIds.has(id)))
		}
	}

	private paintIds(ids: string[]) {
		if (!ids.length) return
		const changed = new Set(ids)
		this.paint(this.highlighter.getDoms().filter((node) => this.idsAt(node).some((id) => changed.has(id))))
	}

	private paintParagraphs(paragraphs: Set<number>) {
		for (const index of paragraphs) {
			const paragraph = this.paragraphs[index]
			// The library may clone empty edge wrappers when a selection exactly covers another mark.
			for (const node of paragraph.querySelectorAll('mark')) if (!node.textContent) node.remove()
			paragraph.normalize()
			this.paint(paragraph.querySelectorAll('mark'))
		}
	}

	private highlightSearch(paragraphs: Set<number>) {
		if (!this.query.trim()) return
		const needle = this.query.toLocaleLowerCase()
		for (const index of [...paragraphs].sort((a, b) => a - b)) {
			const paragraph = this.paragraphs[index]
			const text = this.content[index].toLocaleLowerCase()
			let start = text.indexOf(needle)
			const ids: string[] = []
			while (start !== -1 && this.searchIds.size < 500) {
				const range = paragraphRange(paragraph, start, start + this.query.length)
				if (range) {
					const source = this.highlighter.fromRange(range)
					if (source) { this.searchIds.add(source.id); ids.push(source.id) }
				}
				start = text.indexOf(needle, start + this.query.length)
			}
			if (ids.length) this.searchByParagraph.set(index, ids)
		}
	}
}

/** Translate literal search offsets through the library's existing wrappers. */
function paragraphRange(paragraph: HTMLElement, start: number, end: number): Range | null {
	const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
	const range = document.createRange()
	let offset = 0
	let started = false
	while (walker.nextNode()) {
		const node = walker.currentNode
		const length = node.textContent?.length || 0
		if (!started && start < offset + length) { range.setStart(node, start - offset); started = true }
		if (started && end <= offset + length) { range.setEnd(node, end - offset); return range }
		offset += length
	}
	return null
}
