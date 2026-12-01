import type { ReadingAnnotation } from '~/lib/reading-annotations'

const MAX_STEPS = 50
const MAX_CHARACTERS = 2 * 1024 * 1024

/** Session-only undo snapshots; the resulting marks still use the normal local save channel. */
export class ReadingAnnotationHistory {
	private past: string[] = []
	private future: string[] = []
	get canUndo() { return this.past.length > 0 }
	get canRedo() { return this.future.length > 0 }

	reset() { this.past = []; this.future = [] }

	record(previous: ReadingAnnotation[], next: ReadingAnnotation[]) {
		if (JSON.stringify(previous) === JSON.stringify(next)) return false
		this.push(this.past, previous)
		this.future = []
		return true
	}

	undo(current: ReadingAnnotation[]): ReadingAnnotation[] | undefined {
		const previous = this.past.pop()
		if (previous === undefined) return undefined
		this.push(this.future, current)
		return JSON.parse(previous) as ReadingAnnotation[]
	}

	redo(current: ReadingAnnotation[]): ReadingAnnotation[] | undefined {
		const next = this.future.pop()
		if (next === undefined) return undefined
		this.push(this.past, current)
		return JSON.parse(next) as ReadingAnnotation[]
	}

	private push(stack: string[], marks: ReadingAnnotation[]) {
		const snapshot = JSON.stringify(marks)
		if (snapshot.length > MAX_CHARACTERS) { stack.length = 0; return }
		stack.push(snapshot)
		let characters = stack.reduce((total, item) => total + item.length, 0)
		while (stack.length > MAX_STEPS || characters > MAX_CHARACTERS) characters -= stack.shift()!.length
	}
}
