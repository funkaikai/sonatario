import { AudioLines, FileText, Images, ListChecks, NotebookPen } from 'lucide-react'
import { projectDisplayName } from '~/lib/project-name'
import type { Job } from '../hooks/transcribe-queue-types'
import type { FlowStatus, FlowStep, ProcessFlow } from '../lib/process-flow'
import { ArticleTaskRow } from './article-task-row'
import { CloudSyncTask } from './cloud-sync-task'

const taskKinds = [
	{ id: 'proofread', label: '阅读稿', icon: NotebookPen },
	{ id: 'illustrations', label: '图文笔记', icon: Images },
	{ id: 'summary', label: '摘要', icon: FileText },
] as const
export type ArticleTaskId = typeof taskKinds[number]['id'] | 'transcribe' | 'cloud-sync'

const statusDisplay = {
	pending: { status: '待开始', tone: 'neutral' },
	running: { status: '进行中', tone: 'active' },
	done: { status: '已完成', tone: 'success' },
	error: { status: '失败', tone: 'error' },
	cancelled: { status: '已取消', tone: 'neutral' },
	skipped: { status: '已跳过', tone: 'neutral' },
} as const

function TranscriptionSteps({ steps }: { steps: FlowStep[] }) {
	return <ol aria-label="转录步骤" className="space-y-3">
		{steps.map((step) => <li key={step.id} aria-current={step.status === 'running' ? 'step' : undefined}>
			<div className="flex items-baseline justify-between gap-2">
				<span className="font-medium">{step.label}</span>
				<span className="shrink-0 text-[11px] text-muted-foreground">{statusDisplay[step.status].status}</span>
			</div>
			<p className="mt-0.5 text-muted-foreground [overflow-wrap:anywhere]">{step.detail}</p>
		</li>)}
	</ol>
}

export function ArticleTaskBoard({ job, flow, expanded, onToggle }: {
	job: Job
	flow: ProcessFlow
	expanded?: ArticleTaskId
	onToggle: (id: ArticleTaskId) => void
}) {
	const steps = flow.steps.filter((step) => !taskKinds.some(({ id }) => id === step.id))
	const transcription = steps.find((step) => step.id === 'transcribe')
	const transcriptionStatus: FlowStatus = job.status === 'queued' ? 'pending'
		: job.status === 'done' && transcription?.status === 'skipped' ? 'skipped' : job.status
	const title = projectDisplayName(job.name)
	return <section aria-label="本篇任务" className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background">
		<header className="shrink-0 border-b border-border/65 px-4 py-4">
			<h2 className="flex items-center gap-2 pe-8 text-[13px] font-semibold"><ListChecks size={15} aria-hidden="true" />本篇任务</h2>
			<p title={title} className="mt-2 line-clamp-2 break-words text-xs leading-relaxed text-muted-foreground">{title}</p>
		</header>
		<div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-3">
			<ArticleTaskRow label="转录" icon={AudioLines} {...statusDisplay[transcriptionStatus]}
				expanded={expanded === 'transcribe'} onToggle={() => onToggle('transcribe')}>
				<TranscriptionSteps steps={steps} />
			</ArticleTaskRow>
			{taskKinds.map(({ id, label, icon }) => {
				const task = flow.steps.find((step) => step.id === id)
				if (!task || task.status === 'pending' || task.status === 'skipped') return null
				return <ArticleTaskRow key={id} label={label} icon={icon} {...statusDisplay[task.status]}
					expanded={expanded === id} onToggle={() => onToggle(id)}>
					<p>{task.detail}</p>
				</ArticleTaskRow>
			})}
			<CloudSyncTask job={job} expanded={expanded === 'cloud-sync'} onToggle={() => onToggle('cloud-sync')} />
		</div>
	</section>
}
