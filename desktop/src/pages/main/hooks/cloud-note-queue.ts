import type { ComparedVersions, Decision } from '~/lib/cloud-notes'
import type { Job } from './transcribe-queue-types'

type Reason = 'manual' | 'changed' | 'poll'
export interface CloudNoteTask {
	job: Job
	reason: Reason
	decision?: Decision
	expected?: ComparedVersions
	readingLocal?: boolean
	reveal?: () => void
}

const priority = { manual: 0, changed: 1, poll: 2 }

// A remounted main window must wait for the previous hook's in-flight journal write.
let lastOperation: Promise<unknown> = Promise.resolve()
export function inCloudNotesLane<T>(operation: () => Promise<T>): Promise<T> {
	const result = lastOperation.then(operation)
	lastOperation = result.catch(() => undefined)
	return result
}

export function createCloudNoteQueue(
	run: (task: CloudNoteTask) => Promise<void>,
	queued: (task: CloudNoteTask, ahead: number) => void,
) {
	const waiting: CloudNoteTask[] = []
	let running: CloudNoteTask | undefined
	let scheduled = false
	let stopped = false

	function positions() {
		waiting.sort((left, right) => priority[left.reason] - priority[right.reason])
		waiting.forEach((task, index) => {
			if (task.reason !== 'poll' && task.job.id !== running?.job.id) queued(task, index + Number(Boolean(running)))
		})
	}
	function pump() {
		if (stopped || scheduled || !waiting.length) return
		scheduled = true
		void inCloudNotesLane(async () => {
			if (stopped) return
			running = waiting.shift()
			if (running) await run(running)
		}).finally(() => {
			running = undefined
			scheduled = false
			positions()
			pump()
		})
	}
	return {
		has: (id: string) => running?.job.id === id || waiting.some((task) => task.job.id === id),
		removeWaiting(id: string) {
			const index = waiting.findIndex((task) => task.job.id === id)
			if (index >= 0) {
				waiting.splice(index, 1)
				positions()
			}
		},
		enqueue(job: Job, reason: Reason, decision?: Decision, expected?: ComparedVersions) {
			if (stopped) return
			if (running?.job.id === job.id && !decision && (reason !== 'changed' || !running.readingLocal)) {
				if (priority[reason] < priority[running.reason]) {
					running.reason = reason
					running.reveal?.()
				}
				return
			}
			const existing = waiting.find((task) => task.job.id === job.id)
			if (existing) {
				if (priority[reason] < priority[existing.reason]) existing.reason = reason
				existing.job = job
				if (decision) Object.assign(existing, { decision, expected })
			} else waiting.push({ job, reason, decision, expected })
			positions()
			pump()
		},
		stop() {
			stopped = true
			const interrupted = [...waiting, ...(running ? [running] : [])]
			waiting.length = 0
			return interrupted
		},
	}
}
