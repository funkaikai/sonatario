import { Check, Cloud, Dot } from 'lucide-react'
import { useCloudNoteStatus, useCloudNotesSettings } from '~/lib/cloud-notes'
import { cloudConfirmedTime, cloudPhaseLabels, cloudStatusLabel } from '~/lib/cloud-note-display'
import type { Job } from '../hooks/transcribe-queue-types'
import { ArticleTaskRow } from './article-task-row'
import { CloudNoteStopAction } from './cloud-note-stop-action'
import { useEffect, useState } from 'react'

function ActivityAge({ since, latest, queued }: { since: number; latest?: number; queued: boolean }) {
	const [now, setNow] = useState(Date.now)
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1000)
		return () => window.clearInterval(timer)
	}, [])
	const seconds = Math.max(0, Math.floor((now - since) / 1000))
	const duration = seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
	return <p>{queued ? '已排队' : '本次已用时'} {duration}{latest && <span> · 最近进展 {new Date(latest).toLocaleTimeString('zh-CN', { hour12: false })}</span>}</p>
}

export function CloudSyncTask({ job, expanded, onToggle }: { job: Job; expanded: boolean; onToggle: () => void }) {
	const status = useCloudNoteStatus(job)
	const settings = useCloudNotesSettings()
	if (!status && !job.cloudNoteId) return null
	const paused = Boolean(settings?.paused)
	const stopping = status?.state === 'stopping' || status?.state === 'stopError' || status?.state === 'stopped'
	const label = cloudStatusLabel(status, paused)
	const confirmed = cloudConfirmedTime(status?.lastConfirmedAt)
	const kind = status?.kind === 'illustrated' ? '图文笔记' : status?.kind === 'reading' ? '阅读稿' : undefined
	const tone = status?.state === 'stopError' ? 'warning' : status?.state === 'stopping' ? 'active' : paused ? 'neutral' : status?.state === 'error' ? 'error' : status?.state === 'attention' ? 'warning'
		: status?.state === 'synced' ? 'success' : status?.state === 'syncing' ? 'active' : 'neutral'
	return <ArticleTaskRow label="飞书同步" status={label} tone={tone} icon={Cloud} expanded={expanded} onToggle={onToggle}>
		<div className="space-y-2 break-words text-xs leading-relaxed text-muted-foreground">
			{kind && <p>同步内容 · {kind}{kind === '图文笔记' && status?.confirmedImages ? ` · 上次确认 ${status.confirmedImages} 张图片` : ''}</p>}
			{confirmed && <p>上次确认 · {confirmed}</p>}
			{paused && !stopping ? <p>可在设置的「云笔记」中恢复同步。</p> : <>
				{(status?.state === 'queued' || status?.state === 'syncing') && status.activitySince !== undefined &&
					<ActivityAge since={status.activitySince} latest={status.lastProgressAt} queued={status.state === 'queued'} />}
				{status?.state === 'queued' && <p>{status.ahead ? `前面还有 ${status.ahead} 项任务，轮到本篇后会自动开始。` : '等待开始处理本篇。'}</p>}
				{status?.phases?.length ? <ol className="space-y-1" aria-label="本次同步步骤">
					{status.phases.map((phase) => {
						const current = phase === status.phase
						const verified = status.state === 'synced'
						const Icon = verified ? Check : Dot
						return <li key={phase} aria-current={current && status.state === 'syncing' ? 'step' : undefined} className="flex items-center gap-2">
							<Icon aria-hidden="true" className={verified ? 'size-3.5 text-emerald-600' : 'size-3.5 text-foreground'} />
							<span>{cloudPhaseLabels[phase]}{phase === 'images' && status.completedImages !== undefined && status.totalImages !== undefined
								? ` · 已确认 ${status.completedImages}/${status.totalImages} 张` : ''}</span>
						</li>
					})}
				</ol> : null}
				{status?.message && <p>{status.message}</p>}
				{!status && <p>正在读取本篇的同步记录。</p>}
				{status?.state === 'synced' && !status.message && !confirmed && <p>本机已保存飞书确认过的版本。</p>}
			</>}
			{settings?.enabled && <CloudNoteStopAction key={job.id} job={job} status={status} />}
		</div>
	</ArticleTaskRow>
}
