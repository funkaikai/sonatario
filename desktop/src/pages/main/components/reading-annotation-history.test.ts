import { describe, expect, it } from 'vitest'
import type { ReadingAnnotation } from '~/lib/reading-annotations'
import { ReadingAnnotationHistory } from './reading-annotation-history'

function marks(index: number): ReadingAnnotation[] {
	return [{ id: `mark-${index}`, text: '文字', color: 'red',
		startMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 0 },
		endMeta: { parentTagName: 'P', parentIndex: 0, textOffset: 2 } }]
}

describe('reading mark history', () => {
	it('restores full snapshots and discards the redo branch after a new edit', () => {
		const history = new ReadingAnnotationHistory()
		expect(history.record([], marks(1))).toBe(true)
		expect(history.undo(marks(1))).toEqual([])
		expect(history.redo([])).toEqual(marks(1))
		expect(history.record(marks(1), marks(1))).toBe(false)
		history.undo(marks(1))
		history.record([], marks(2))
		expect(history.redo(marks(2))).toBeUndefined()
		expect(history.undo(marks(2))).toEqual([])
		history.reset()
		expect(history.canUndo).toBe(false)
		expect(history.canRedo).toBe(false)
	})

	it('bounds snapshots to the most recent 50 edits', () => {
		const history = new ReadingAnnotationHistory()
		for (let index = 0; index < 60; index++) history.record(marks(index), marks(index + 1))
		let undone = marks(60)
		for (let index = 59; index >= 10; index--) {
			undone = history.undo(undone)!
			expect(undone).toEqual(marks(index))
		}
		expect(history.canUndo).toBe(false)
	})
})
