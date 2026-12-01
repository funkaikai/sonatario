import { describe, expect, it } from 'vitest'
import { shouldShowComposer, type SessionViewInput } from './session-view'

describe('session view selection', () => {
	it.each([
		{},
		{ queue: { selectedJob: null } },
		{ queue: { selectedJob: undefined } },
	] satisfies SessionViewInput[])('shows input when no task is selected: %j', (input) => {
		expect(shouldShowComposer(input)).toBe(true)
	})

	it.each(['queued', 'running', 'done', 'error', 'cancelled'])('keeps the selected %s task visible', (status) => {
		expect(shouldShowComposer({ queue: { selectedJob: { id: 'selected', status } } })).toBe(false)
	})

	it.each([
		{ panel: 'record' },
		{ recording: { isRecording: true } },
		{ realtime: { starting: true } },
		{ realtime: { finalizing: true } },
		{ savingRecording: true },
	] satisfies SessionViewInput[])('keeps recording work visible above a selected task: %j', (input) => {
		expect(shouldShowComposer({ ...input, queue: { selectedJob: { id: 'selected' } } })).toBe(true)
	})

	it('returns from finished capture to the selected task', () => {
		expect(shouldShowComposer({ queue: { selectedJob: { id: 'selected' } }, panel: 'none',
			recording: { isRecording: false }, realtime: { starting: false, finalizing: false }, savingRecording: false })).toBe(false)
	})
})
