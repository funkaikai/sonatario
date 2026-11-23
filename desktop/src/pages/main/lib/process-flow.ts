import { hasConfiguredAgent } from '~/lib/ai/config'
import { validReadingDraft } from '~/lib/ai/reading-draft'
import { CLOUD_PROVIDER_LABELS, CLOUD_STAGE_LABELS } from '~/lib/cloud-asr'
import type { Segment } from '~/lib/transcript'
import type { Job } from '../hooks/transcribe-queue-types'
import { shouldShowComposer } from './session-view'

export type FlowStatus = 'pending' | 'running' | 'done' | 'error' | 'cancelled' | 'skipped'
export interface FlowStep { id: string; label: string; detail: string; status: FlowStatus }
export interface FlowLink { source: string; target: string }
export interface ProcessFlow { id: string; title: string; description: string; steps: FlowStep[]; links: FlowLink[] }

type FlowJob = Pick<Job, 'id' | 'name' | 'status' | 'segments'> & Partial<Job> & { inputId?: string }
interface InputItem {
	id: string
	label: string
	kind: 'text' | 'url' | 'file'
	stage: 'queued' | 'parsing' | 'downloading' | 'preparing' | 'subtitles' | 'ready' | 'error' | 'cancelled'
	phase?: 'parsing' | 'downloading' | 'preparing' | 'subtitles'
	progress?: number | null
	error?: string
	sourceUrl?: string
	subtitleReason?: string
}
interface TextTask {
	pending?: Record<string, boolean>
	skipped?: Record<string, boolean>
	progress?: Record<string, { done: number; total: number }>
	errors?: Record<string, string>
}

/** Only the existing observable session state is needed; no separate progress clock or persisted history. */
export interface ProcessFlowInput {
	queue?: { jobs?: FlowJob[]; selectedJob?: FlowJob | null; activeId?: string | null; isAborting?: boolean }
	composer?: {
		items?: InputItem[]; preparing?: boolean; deciding?: boolean; text?: string; files?: { name: string; path: string }[]
	}
	proofreading?: TextTask
	illustrations?: {
		notes?: Record<string, { frames: unknown[] }>
		pending?: Record<string, boolean>
		progress?: Record<string, { stage: string; progress: number | null; frames: number }>
		errors?: Record<string, string>
	}
	summaries?: TextTask & { enabled?: boolean }
	recording?: { isRecording?: boolean }
	realtime?: { sessionId?: string | null; stage?: string; starting?: boolean; finalizing?: boolean; error?: string; segments?: Segment[] }
	savingRecording?: boolean
	recordElapsed?: number
	panel?: string
	collectingFolder?: boolean
	preference?: {
		transcriptionService?: string
		realtimeTranscriptionEnabled?: boolean
		ai?: { connection?: Parameters<typeof hasConfiguredAgent>[0] }
	}
}

function step(id: string, label: string, status: FlowStatus, detail: string): FlowStep { return { id, label, status, detail } }
function flowDescription(steps: FlowStep[]): string {
	return steps.find((node) => node.status === 'running')?.detail
		|| steps.find((node) => node.status === 'error' || node.status === 'cancelled')?.detail
		|| (steps.some((node) => node.status === 'pending') ? '等待后续处理' : '处理已完成')
}
function sequence(id: string, title: string, steps: FlowStep[], description?: string): ProcessFlow {
	return { id, title, steps, links: steps.slice(1).map((node, index) => ({ source: steps[index].id, target: node.id })),
		description: description ?? flowDescription(steps) }
}
function percent(value?: number | null): string {
	return value != null && Number.isFinite(value) ? ` · ${Math.round(Math.max(0, Math.min(100, value)))}%` : ''
}
function interrupted(error?: string): 'error' | 'cancelled' { return error && /取消|cancel|abort/i.test(error) ? 'cancelled' : 'error' }
function taskProgress(task: TextTask | undefined, id: string, fallback: string): string {
	const progress = task?.progress?.[id]
	return progress && progress.total > 0 ? `${fallback} · ${progress.done} / ${progress.total}` : fallback
}
function transcriptionLabel(job?: FlowJob, input?: ProcessFlowInput): string {
	const provider = job ? job.transcriptionSource?.provider : input?.preference?.transcriptionService
	if (provider === 'subtitle') return '平台人工字幕'
	const label = provider && provider !== 'local' ? CLOUD_PROVIDER_LABELS[provider as keyof typeof CLOUD_PROVIDER_LABELS] ?? '云端' : '本地模型'
	return job?.transcriptionSource?.model ? `${label} · ${job.transcriptionSource.model}` : label
}

/** A phase is complete only when this input attempt actually progressed past it. */
function inputSteps(item: InputItem): FlowStep[] {
	const steps = [step('input', item.kind === 'file' ? '本地文件' : '链接输入', 'done', item.label)]
	if (item.kind === 'file') {
		if (item.stage === 'error' || item.stage === 'cancelled') steps[0] = step('input', '本地文件', item.stage, item.error || '文件处理已中断，可重试')
		else if (item.stage === 'queued') steps[0].status = 'pending'
		return steps
	}
	const phase = item.stage === 'error' || item.stage === 'cancelled' ? item.phase : item.stage
	const index = phase === 'parsing' ? 0 : phase === 'downloading' ? 1 : phase === 'subtitles' ? 3 : phase === 'preparing' || item.stage === 'ready' ? 2 : -1
	const terminal = item.stage === 'error' || item.stage === 'cancelled' ? item.stage : undefined
	const definitions = [
		['parse', '解析链接', '提取并校验媒体链接'],
		['download', '下载媒体', '获取音视频文件'],
		['prepare', '准备音频', '整理下载的音频文件'],
		...((phase === 'subtitles' || item.subtitleReason) ? [['subtitles', '检查字幕', '读取人工原语言字幕并检查完整性'] as const] : []),
	] as const
	for (let position = 0; position < definitions.length; position++) {
		const [id, label, detail] = definitions[position]
		const status: FlowStatus = item.stage === 'ready' || position < index ? 'done'
			: position === index ? terminal ?? 'running' : 'pending'
		steps.push(step(id, label, status,
			status === 'error' || status === 'cancelled' ? item.error || (status === 'cancelled' ? '已取消，可重试' : '处理失败，可重试')
				: status === 'running' ? detail + (id === 'download' ? percent(item.progress) : '')
					: status === 'done' ? id === 'subtitles' && item.subtitleReason ? item.subtitleReason : `${label}已完成` : detail))
	}
	// Older snapshots may not carry the failed phase. Do not blame a guessed stage.
	if (terminal && index < 0) steps.push(step('input-error', '输入处理', terminal, item.error || '输入处理已中断，可重试'))
	return steps
}

function appendTextTasks(flow: ProcessFlow, job: FlowJob, input: ProcessFlowInput): ProcessFlow {
	const hasText = job.segments.some((segment) => segment.text.trim())
	const complete = job.status === 'done' && hasText
	const task = input.proofreading
	const error = task?.errors?.[job.id]
	const valid = validReadingDraft(job.readingDraft, job.segments, job.speakerNames)
	if (hasConfiguredAgent(input.preference?.ai?.connection) || task?.pending?.[job.id] || error || valid) {
		let status: FlowStatus = 'pending'
		let detail = '转录完成后，使用内置规则轻度校对、按语义分段'
		if (task?.pending?.[job.id]) { status = 'running'; detail = taskProgress(task, job.id, '正在校对整理') }
		else if (error) { status = interrupted(error); detail = error }
		else if (valid) { status = 'done'; detail = '阅读稿已生成' }
		else if (task?.skipped?.[job.id]) { status = 'skipped'; detail = '已跳过自动整理，可手动生成阅读稿' }
		else if (job.status === 'done' && !hasText) { status = 'skipped'; detail = '没有可整理的转录文字' }
		else if (complete) detail = job.hydrated ? '尚未生成阅读稿，可点击重新整理' : '等待校对整理'
		flow.steps.push(step('proofread', '校对整理', status, detail))
		flow.links.push({ source: 'transcribe', target: 'proofread' })
	}
	const summary = input.summaries
	const summaryError = summary?.errors?.[job.id]
	if (summary?.enabled || summary?.pending?.[job.id] || summaryError || job.summary?.trim()) {
		const summaryStatus: FlowStatus = summary?.pending?.[job.id] ? 'running'
			: summaryError ? interrupted(summaryError) : job.summary?.trim() ? 'done'
				: job.status === 'done' && !hasText ? 'skipped' : 'pending'
		const summaryDetail = summaryStatus === 'running' ? taskProgress(summary, job.id, '正在生成摘要')
			: summaryError || (summaryStatus === 'done' ? '摘要已生成' : summaryStatus === 'skipped' ? '没有可总结的文字' : '转录完成后生成摘要')
		flow.steps.push(step('summary', '生成摘要', summaryStatus, summaryDetail))
		flow.links.push({ source: 'transcribe', target: 'summary' })
	}
	flow.description = flowDescription(flow.steps)
	return flow
}

function jobFlow(job: FlowJob, input: ProcessFlowInput): ProcessFlow {
	const subtitle = job.transcriptionSource?.provider === 'subtitle'
	const item = job.inputId ? input.composer?.items?.find((candidate) => candidate.id === job.inputId) : undefined
	const steps = item?.stage === 'ready' ? inputSteps(item)
		: [step('input', job.source === 'record' ? '录音文件' : job.sourceUrl || job.source === 'url' ? '链接音频' : '本地文件', 'done', job.sourceUrl || job.name)]
	const cloud = !subtitle && Boolean(job.cloudStage || job.cloudRequestId || job.transcriptionSource && job.transcriptionSource.provider !== 'local')
	const stage = job.cloudStage
	const cloudLabel = stage ? CLOUD_STAGE_LABELS[stage as keyof typeof CLOUD_STAGE_LABELS] ?? '云端正在处理' : '云端正在处理'
	const terminal = job.status === 'error' || job.status === 'cancelled' ? job.status : undefined
	const beforeRecognition: Record<string, [string, string]> = {
		preparing: ['prepare', '准备音频'], uploading: ['upload', '上传音频'], submitting: ['submit', '提交云端任务'],
	}
	const afterRecognition: Record<string, [string, string]> = {
		downloading: ['fetch', '读取转录结果'], fetching: ['fetch', '读取转录结果'],
		finalizing: ['finalize', '整理转录结果'], cleanup: ['cleanup', '清理临时音频'],
	}
	const before = cloud && stage ? beforeRecognition[stage] : undefined
	const after = cloud && stage ? afterRecognition[stage] : undefined
	if (before && job.status !== 'done') {
		const node = step(before[0], before[1], terminal ?? (job.status === 'queued' ? 'pending' : 'running'), job.error || cloudLabel + percent(job.cloudProgress))
		const existing = steps.findIndex((entry) => entry.id === node.id)
		if (existing < 0) steps.push(node)
		else steps[existing] = node
	}
	const status: FlowStatus = before && job.status !== 'done' || job.status === 'queued' ? 'pending'
		: after ? 'done' : job.status
	const cancelling = job.status === 'running' && Boolean(job.cancelling)
	const detail = status === 'pending' ? '等待音频就绪后开始转录'
		: terminal && !after ? job.error || (terminal === 'cancelled' ? '转录已取消，可重试' : '转录失败，可重试')
			: cancelling ? '正在取消转录'
				: status === 'done' ? job.segments.length ? '原始转录已完成' : job.source === 'record' ? '录音已保存，尚无转录文字' : '识别已结束，未返回有效文字'
					: cloud ? cloudLabel + percent(job.cloudProgress) : '正在识别音频' + percent(job.progress)
	steps.push(step('transcribe', subtitle ? '字幕成稿' : '语音转录', job.status === 'done' && !job.segments.length && job.source === 'record' ? 'skipped' : status,
		subtitle ? terminal ? job.error || '字幕处理已中断' : job.status === 'done' ? '已采用人工字幕，已跳过语音识别；尚未核对音频准确性' : '使用已检查的人工字幕生成文稿' : detail))
	if (after && job.status !== 'queued') steps.push(step(after[0], after[1], terminal ?? (job.status === 'done' ? 'done' : 'running'), job.error || cloudLabel))
	const flow = sequence(`job:${job.id}`, job.name, steps)
	const illustrations = input.illustrations
	const note = illustrations?.notes?.[job.id]
	const illustrationError = illustrations?.errors?.[job.id]
	if (note || illustrations?.pending?.[job.id] || illustrationError) {
		const progress = illustrations?.progress?.[job.id]
		const labels: Record<string, string> = { downloading: '正在读取视频画面', scanning: '正在分析画面变化', extracting: '正在提取截图', saving: '正在保存图文笔记' }
		const status = illustrations?.pending?.[job.id] ? 'running' : illustrationError ? interrupted(illustrationError) : 'done'
		flow.steps.push(step('illustrations', '图文笔记', status,
			status === 'running' ? (labels[progress?.stage ?? ''] ?? '正在生成图文笔记') + percent(progress?.progress)
				: illustrationError || `已保存 ${note!.frames.length} 张截图，按时间对应讲解文字`))
		flow.links.push({ source: 'transcribe', target: 'illustrations' })
	}
	return appendTextTasks(flow, job, input)
}

function preparationFlow(item: InputItem, input: ProcessFlowInput): ProcessFlow {
	const steps = inputSteps(item)
	steps.push(step('transcribe', '语音转录', 'pending', transcriptionLabel(undefined, input)))
	if (hasConfiguredAgent(input.preference?.ai?.connection)) steps.push(step('proofread', '校对整理', 'pending', '转录完成后生成阅读稿'))
	return sequence(`input:${item.id}`, item.label, steps)
}

function recordingFlow(input: ProcessFlowInput): ProcessFlow {
	const realtime = input.realtime
	const live = input.preference?.realtimeTranscriptionEnabled || realtime?.starting || realtime?.finalizing
		|| Boolean(realtime?.sessionId && realtime.stage !== 'idle')
	const capturing = Boolean(input.recording?.isRecording)
	const steps = [step('record', '采集声音', capturing ? 'running' : input.savingRecording || realtime?.finalizing ? 'done' : 'pending',
		capturing ? `正在录音${input.recordElapsed ? ` · ${input.recordElapsed} 秒` : ''}` : '采集麦克风或系统声音')]
	if (live) {
		const status: FlowStatus = realtime?.error || realtime?.stage === 'error' ? interrupted(realtime.error)
			: realtime?.stage === 'completed' ? 'done' : realtime?.starting || realtime?.finalizing || realtime?.stage === 'listening' ? 'running' : 'pending'
		steps.push(step('transcribe', '实时转录', status, realtime?.error || (realtime?.starting ? '正在连接阿里云百炼'
			: realtime?.finalizing ? '正在等待最后的识别结果' : status === 'done' ? '实时转录已结束' : '阿里云百炼 · 边录音边识别')))
	}
	steps.push(step('save', '保存录音', input.savingRecording ? 'running' : 'pending', input.savingRecording ? '正在保存录音项目' : '结束录音后保存到本地项目'))
	if (live && hasConfiguredAgent(input.preference?.ai?.connection)) steps.push(step('proofread', '校对整理', 'pending', '转录与保存完成后生成阅读稿'))
	return sequence(`record:${realtime?.sessionId || 'new'}`, live ? '实时语音转录' : '录音', steps)
}

/** Derive the graph anew on every selection/reset, so stale activity cannot leak between projects. */
export function deriveProcessFlow(input: ProcessFlowInput): ProcessFlow {
	const selected = input.queue?.selectedJob
	if (!shouldShowComposer(input) && selected) return jobFlow(selected, input)
	const items = input.composer?.items ?? []
	if (input.recording?.isRecording || input.realtime?.starting || input.realtime?.finalizing || input.savingRecording) return recordingFlow(input)
	if (input.panel === 'record') return recordingFlow(input)
	if (input.composer?.deciding) return sequence('intent', 'Agent 处理转录请求', [
		step('intent', 'Agent 意图判断', 'running', '所选 CLI Agent 正在识别转录意图'),
		step('transcribe', '语音转录', 'pending', '确认转录意图后开始处理'),
	])
	if (input.composer?.preparing) {
		const active = items.find((item) => ['parsing', 'downloading', 'preparing', 'subtitles'].includes(item.stage))
		const current = active || items.find((item) => item.stage === 'queued') || items.find((item) => item.stage === 'error' || item.stage === 'cancelled')
		if (current) return preparationFlow(current, input)
	}
	const unfinished = items.find((item) => item.stage === 'error' || item.stage === 'cancelled') || items.find((item) => item.stage !== 'ready')
	if (unfinished) return preparationFlow(unfinished, input)
	const files = input.composer?.files ?? []
	return sequence('idle', '处理流程', [
		step('input', '添加内容', input.collectingFolder ? 'running' : 'pending', input.collectingFolder ? '正在读取文件夹中的媒体文件' : files.length ? `已选择 ${files.length} 个文件，发送后开始` : '粘贴链接或选择音视频文件'),
		...(!files.length ? [step('parse', '解析与下载', 'pending', '提取媒体链接并下载音视频')] : []),
		step('transcribe', '语音转录', 'pending', transcriptionLabel(undefined, input)),
		...(hasConfiguredAgent(input.preference?.ai?.connection) ? [step('proofread', '校对整理', 'pending', '使用内置规则生成通顺的阅读稿')] : []),
	], input.collectingFolder ? '正在准备文件' : '开始任务后，在这里查看处理进度')
}
