import { useRef, useState } from 'react'
import { Cloud, ExternalLink } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import { Spinner } from '~/components/ui/spinner'
import { requestCloudNoteSync, useCloudNotesSettings, useCloudNoteStatus, type CloudNoteStatus, type ComparedVersions, type Decision } from '~/lib/cloud-notes'
import { NOTE_TEXT_LIMIT } from '~/lib/notes'
import { cloudConfirmedTime, cloudStatusLabel } from '~/lib/cloud-note-display'
import { CloudNoteStopAction } from './cloud-note-stop-action'
import type { Job } from '../hooks/transcribe-queue-types'

const progressLabels = {
	queued: '排队中',
	syncing: '同步中',
}

function comparedVersions(status: CloudNoteStatus): ComparedVersions {
	return { localTitle: status.localTitle, localBody: status.localBody, remoteTitle: status.remoteTitle, remoteBody: status.remoteBody }
}

function sameVersions(expected: ComparedVersions, status: CloudNoteStatus): boolean {
	return expected.localTitle === status.localTitle && expected.localBody === status.localBody
		&& expected.remoteTitle === status.remoteTitle && expected.remoteBody === status.remoteBody
}

function feishuLink(value?: string) {
	if (!value) return undefined
	try {
		const url = new URL(value)
		if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
		if (!/^(?:[a-z0-9-]+\.)*(?:feishu\.cn|larksuite\.com)$/iu.test(url.hostname)) return undefined
		return url.href
	} catch { return undefined }
}

function NoteVersion({ label, title, body }: { label: string; title?: string; body?: string }) {
	return (
		<section className="min-w-0 space-y-2 rounded-xl border border-border/60 p-3">
			<h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
			{title !== undefined && <p className="break-words text-sm font-medium">{title}</p>}
			<pre className="max-h-[34vh] min-h-16 select-text overflow-auto whitespace-pre-wrap break-words text-sm font-sans leading-relaxed">
				{body === undefined ? '暂无可比对的正文。' : body === '' ? '空白正文' : body}
			</pre>
		</section>
	)
}

export function CloudNoteActions({ job, editing }: { job: Job; editing: boolean }) {
	const settings = useCloudNotesSettings()
	const status = useCloudNoteStatus(job)
	const [review, setReview] = useState<ComparedVersions>()
	const [merged, setMerged] = useState<{ title: string; body: string }>()
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState('')
	const inFlight = useRef(false)
	const url = feishuLink(status?.url)
	const confirmed = cloudConfirmedTime(status?.lastConfirmedAt)

	if (!settings?.enabled && !status) return null
	if (job.status !== 'done') return null

	const blocked = busy || !settings?.enabled || Boolean(settings.paused || editing || job.noteUnsaved || job.savingMedia)
	const progress = status?.state === 'queued' || status?.state === 'syncing' ? status.state : undefined
	const stopping = status?.state === 'stopping' || status?.state === 'stopError'
	const comparing = status?.state === 'attention' && status.localBody !== undefined && status.remoteBody !== undefined
	const reviewOutdated = Boolean(review && (!status || !comparing || !sameVersions(review, status)))
	const mergedTooLarge = Boolean(merged && new TextEncoder().encode(merged.body).length > NOTE_TEXT_LIMIT)

	function closeReview() {
		setReview(undefined)
		setMerged(undefined)
	}

	async function sync(decision?: Decision) {
		if (inFlight.current || blocked) return
		if (decision && (!review || reviewOutdated)) return
		inFlight.current = true
		setBusy(true)
		setError('')
		try {
			await requestCloudNoteSync(job, decision, decision ? review : undefined)
			closeReview()
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : '无法提交同步，请重试。')
		} finally {
			inFlight.current = false
			setBusy(false)
		}
	}

	async function openRemote() {
		if (!url) return
		try { await openUrl(url) }
		catch { setError('无法打开飞书文档，请重试。') }
	}

	return (
		<div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/55 px-3 py-1.5 text-xs">
			<Cloud className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
			<span role="status" className="text-muted-foreground">
				飞书笔记{settings?.paused || status ? ` · ${cloudStatusLabel(status, Boolean(settings?.paused))}` : ''}
			</span>
			{confirmed && <span className="text-muted-foreground">上次确认 {confirmed}</span>}
			{status?.message && status.state !== 'synced' && <span className="min-w-0 break-words text-muted-foreground">{status.message}</span>}
			{(editing || job.noteUnsaved) && <span className="text-muted-foreground">请先保存编辑</span>}
			<div className="ms-auto flex flex-wrap items-center gap-1">
				{(status || job.cloudNoteId) && <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => {
					window.dispatchEvent(new CustomEvent('sonatario:show-cloud-sync', { detail: { jobId: job.id } }))
				}}>查看进度</Button>}
				{url && <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => void openRemote()}>
					<ExternalLink className="h-3.5 w-3.5" />在飞书打开
				</Button>}
				{comparing && status && <Button type="button" size="sm" variant="outline" className="h-7" disabled={busy}
					onClick={() => { setError(''); setReview(comparedVersions(status)) }}>查看差异</Button>}
				{settings?.enabled && <CloudNoteStopAction key={job.id} job={job} status={status} />}
				{!stopping && <Button type="button" size="sm" variant={comparing ? 'ghost' : 'outline'} className="h-7"
					disabled={blocked || Boolean(progress)} onClick={() => void sync()}>
					{(busy || progress) && <Spinner className="h-3.5 w-3.5" />}
					{progress ? progressLabels[progress] : status?.state === 'stopped' ? '重新同步到飞书' : status?.state === 'error' ? '重试' : status ? '立即同步' : job.savedPath ? '同步到飞书' : '保存并同步到飞书'}
				</Button>}
			</div>
			{error && !review && <p role="alert" className="w-full text-destructive">{error}</p>}
			<Dialog open={Boolean(review)} onOpenChange={(open) => { if (!open && !busy) closeReview() }}>
				{review && <DialogContent className="w-[calc(100vw-2rem)] max-w-3xl">
					<DialogHeader className="pe-6">
						<DialogTitle>核对笔记差异</DialogTitle>
						<DialogDescription>选定版本会替换另一端的标题和笔记正文。手动合并会先保存到本机。</DialogDescription>
					</DialogHeader>
					<div className="grid gap-3 sm:grid-cols-2">
						<NoteVersion label="本机版本" title={review.localTitle} body={review.localBody} />
						<NoteVersion label="飞书版本" title={review.remoteTitle} body={review.remoteBody} />
					</div>
					{merged && <div className="space-y-2 rounded-xl border border-border/60 p-3">
						<label className="block space-y-1 text-xs font-medium">
							合并后的标题
							<Input value={merged.title} maxLength={200} disabled={blocked || reviewOutdated}
								onChange={(event) => setMerged({ ...merged, title: event.target.value })} />
						</label>
						<label className="block space-y-1 text-xs font-medium">
							合并后的正文
							<textarea className="block min-h-24 w-full resize-y rounded-lg border border-input bg-background p-2 text-sm font-normal"
								value={merged.body} disabled={blocked || reviewOutdated}
								onChange={(event) => setMerged({ ...merged, body: event.target.value })} />
						</label>
						{mergedTooLarge && <p role="alert" className="text-xs text-destructive">合并后的正文不能超过 2 MiB。</p>}
					</div>}
					{reviewOutdated && <p role="alert" className="text-xs text-destructive">版本已有变化，请关闭窗口后重新查看差异。</p>}
					{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
					<div className="flex flex-wrap justify-end gap-2">
						{merged ? <>
							<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setMerged(undefined)}>取消合并</Button>
							<Button type="button" size="sm" disabled={blocked || reviewOutdated || mergedTooLarge || !merged.title.trim()}
								onClick={() => void sync({ title: merged.title.trim(), body: merged.body })}>保存合并到本机</Button>
						</> : <>
						{(status?.canPull || status?.canPush) && <Button type="button" size="sm" variant="ghost" disabled={blocked || reviewOutdated}
							onClick={() => setMerged({ title: review.localTitle ?? job.name, body: review.localBody ?? '' })}>手动合并</Button>}
						{status?.canPull && <Button type="button" size="sm" variant="outline" disabled={blocked || reviewOutdated}
							onClick={() => void sync('pull')}>采用飞书版本</Button>}
						{status?.canPush && <Button type="button" size="sm" variant="outline" disabled={blocked || reviewOutdated}
							onClick={() => void sync('push')}>用本机版本更新飞书</Button>}
						</>}
					</div>
				</DialogContent>}
			</Dialog>
		</div>
	)
}
