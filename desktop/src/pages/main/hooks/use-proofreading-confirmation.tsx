import { useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { readingSource } from '~/lib/ai/reading-draft'
import { projectDisplayName } from '~/lib/project-name'
import type { Job } from './transcribe-queue-types'
import type { Proofreading } from './use-proofreading'

interface ConfirmationRequest {
	action: 'cancel' | 'generate'
	jobId: string
	name: string
	source: string
	replacing: boolean
}

/** Confirm manual actions without interrupting automatic proofreading. */
export function useProofreadingConfirmation(job: Job, proofreading: Proofreading, configured: boolean) {
	const latest = useRef({ job, proofreading, configured })
	latest.current = { job, proofreading, configured }
	const pending = useRef<ConfirmationRequest | null>(null)
	const [request, setRequest] = useState<ConfirmationRequest | null>(null)
	const dismissButton = useRef<HTMLButtonElement>(null)

	function close() {
		pending.current = null
		setRequest(null)
	}

	useEffect(() => {
		if (pending.current && pending.current.jobId !== job.id) close()
	}, [job.id])

	function open(action: ConfirmationRequest['action']) {
		const { job: current, proofreading: currentProofreading, configured: currentConfigured } = latest.current
		if (pending.current || current.status !== 'done' || !current.segments.length) return
		const running = Boolean(currentProofreading.pending[current.id])
		if (action === 'cancel' ? !running : running || !currentConfigured) return
		const next: ConfirmationRequest = {
			action, jobId: current.id, name: projectDisplayName(current.name),
			source: readingSource(current.segments, current.speakerNames), replacing: Boolean(current.readingDraft),
		}
		pending.current = next
		setRequest(next)
	}

	function confirm() {
		const target = pending.current
		if (!target) return
		// Consume the request synchronously so a double click cannot execute it twice.
		close()
		const { job: current, proofreading: currentProofreading, configured: currentConfigured } = latest.current
		if (current.id !== target.jobId || current.status !== 'done' || !current.segments.length
			|| readingSource(current.segments, current.speakerNames) !== target.source) return
		const running = Boolean(currentProofreading.pending[current.id])
		if (target.action === 'cancel') {
			if (running) currentProofreading.cancel(target.jobId)
		} else if (!running && currentConfigured) {
			void currentProofreading.generate(current)
		}
	}

	const cancelling = request?.action === 'cancel'
	return {
		requestCancel: () => open('cancel'),
		requestGenerate: () => open('generate'),
		dialog: <Dialog open={request !== null} onOpenChange={(open) => { if (!open) close() }}>
			<DialogContent className="max-w-md rounded-2xl" onOpenAutoFocus={(event) => { event.preventDefault(); dismissButton.current?.focus() }}>
				<DialogHeader>
					<DialogTitle>{cancelling ? '取消整理？' : request?.replacing ? '重新整理阅读稿？' : '开始整理阅读稿？'}</DialogTitle>
					<DialogDescription className="pt-2 leading-relaxed">
						{cancelling
							? `确定取消“${request?.name ?? ''}”的整理吗？本次未完成的整理内容不会保存，原始转录和已有阅读稿会保留。`
							: request?.replacing
								? `确定重新整理“${request.name}”吗？新阅读稿生成成功后，将替换已有阅读稿及其文字标记，原始转录会保留。`
								: `确定整理“${request?.name ?? ''}”吗？将由所选 CLI Agent 校对错字、标点和断句，生成阅读稿，原始转录会保留。`}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter className="gap-2 sm:gap-0">
					<Button ref={dismissButton} type="button" variant="outline" onClick={close}>{cancelling ? '继续整理' : '暂不整理'}</Button>
					<Button type="button" variant={cancelling ? 'destructive' : 'default'} onClick={confirm}>{cancelling ? '确定取消' : '确定整理'}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>,
	}
}
