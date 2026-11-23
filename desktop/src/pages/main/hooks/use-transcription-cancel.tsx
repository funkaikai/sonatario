import { useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { projectDisplayName } from '~/lib/project-name'
import type { Job, TranscribeQueue } from './transcribe-queue-types'

type CancellationQueue = Pick<TranscribeQueue, 'jobs' | 'cancelJobs'>
interface CancellationRequest {
	all: boolean
	jobs: Pick<Job, 'id' | 'name'>[]
}

function canCancel(job: Job) {
	return (job.status === 'queued' || job.status === 'running') && !job.cancelling
}

/** Confirm a fixed set of task IDs before invoking the queue's cancellation primitives. */
export function useTranscriptionCancel(queue: CancellationQueue) {
	const latest = useRef(queue)
	latest.current = queue
	const pending = useRef<CancellationRequest | null>(null)
	const [request, setRequest] = useState<CancellationRequest | null>(null)
	const continueButton = useRef<HTMLButtonElement>(null)

	function open(jobs: Job[], all: boolean) {
		if (pending.current || !jobs.length) return
		const next = { all, jobs: jobs.map(({ id, name }) => ({ id, name: projectDisplayName(name) })) }
		pending.current = next
		setRequest(next)
	}

	function close() {
		pending.current = null
		setRequest(null)
	}

	function confirm() {
		const target = pending.current
		if (!target) return
		// Clear synchronously so repeated clicks cannot submit another cancellation.
		close()
		const ids = new Set(target.jobs.map(({ id }) => id))
		const jobs = latest.current.jobs.filter((job) => ids.has(job.id) && canCancel(job))
		if (jobs.length) latest.current.cancelJobs(jobs.map(({ id }) => id))
	}

	return {
		requestCancel: (jobId: string) => open(latest.current.jobs.filter((job) => job.id === jobId && canCancel(job)), false),
		requestCancelAll: () => open(latest.current.jobs.filter(canCancel), true),
		dialog: <Dialog open={request !== null} onOpenChange={(open) => { if (!open) close() }}>
			<DialogContent className="max-w-md rounded-2xl" onOpenAutoFocus={(event) => { event.preventDefault(); continueButton.current?.focus() }}>
				<DialogHeader>
					<DialogTitle>{request?.all ? '取消全部转录？' : '取消转录？'}</DialogTitle>
					<DialogDescription className="pt-2 leading-relaxed">
						{request?.all ? `确定取消以下 ${request.jobs.length} 个任务吗？` : `确定取消“${request?.jobs[0]?.name ?? ''}”的转录吗？`}
						已返回的转录结果会保留。
					</DialogDescription>
				</DialogHeader>
				{request?.all && <ul aria-label="待取消任务" className="max-h-36 space-y-1 overflow-y-auto text-sm text-muted-foreground">
					{request.jobs.map(({ id, name }) => <li key={id} className="truncate" title={name}>{name}</li>)}
				</ul>}
				<DialogFooter className="gap-2 sm:gap-0">
					<Button ref={continueButton} type="button" variant="outline" onClick={close}>继续转录</Button>
					<Button type="button" variant="destructive" onClick={confirm}>确定取消</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>,
	}
}
