import { useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { requestCloudNoteCancel, type CloudNoteStatus } from '~/lib/cloud-notes'
import { projectDisplayName } from '~/lib/project-name'
import type { Job } from '../hooks/transcribe-queue-types'

export function CloudNoteStopAction({ job, status }: { job: Job; status?: CloudNoteStatus }) {
	const [confirming, setConfirming] = useState(false)
	const [working, setWorking] = useState(false)
	const [error, setError] = useState('')
	const submitting = useRef(false)
	if ((!status && !job.cloudNoteId) || status?.state === 'stopped') return null
	if (status?.state === 'stopping') return <span className="text-xs text-muted-foreground">正在取消…</span>
	const retry = status?.state === 'stopError'

	async function confirm() {
		if (submitting.current) return
		submitting.current = true
		setWorking(true)
		setError('')
		setConfirming(false)
		try { await requestCloudNoteCancel(job) }
		catch (reason) { setError(reason instanceof Error ? reason.message : '无法取消同步，请重试。') }
		finally { submitting.current = false; setWorking(false) }
	}

	return <>
		<Button variant="ghost" size="sm" className="h-7" disabled={working}
			onClick={() => { setError(''); setConfirming(true) }}>{retry ? '处理云端删除' : '取消同步'}</Button>
		{error && <span role="alert" className="text-xs text-destructive">{error}</span>}
		<Dialog open={confirming} onOpenChange={setConfirming}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>停止同步并删除飞书文档？</DialogTitle>
					<DialogDescription className="break-words">
						《{projectDisplayName(job.name)}》将停止自动同步。如果已经归档，飞书中的整篇文档将被删除，包括在飞书端做的修改。本地文稿和知识库中的其他页面会保留。
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={() => setConfirming(false)}>返回</Button>
					<Button variant="destructive" disabled={working} onClick={() => void confirm()}>确认停止并删除</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	</>
}
