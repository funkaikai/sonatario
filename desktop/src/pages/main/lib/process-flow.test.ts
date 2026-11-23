import { describe, expect, it } from 'vitest'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import { deriveProcessFlow, type ProcessFlowInput } from './process-flow'

type FlowJob = NonNullable<NonNullable<ProcessFlowInput['queue']>['selectedJob']>
const segments = [{ start: 0, stop: 10, text: '这是原始转录。' }]
function job(changes: Partial<FlowJob> = {}): FlowJob {
	return { id: 'job-1', name: '测试录音', status: 'done', segments, ...changes }
}
function session(selectedJob: FlowJob | null = null): ProcessFlowInput {
	return { queue: { jobs: selectedJob ? [selectedJob] : [], selectedJob }, composer: { items: [], preparing: false },
		proofreading: { pending: {}, errors: {}, progress: {} }, summaries: { enabled: false, pending: {}, errors: {}, progress: {} },
		preference: { transcriptionService: 'local', ai: { connection: { agent: 'codex', agents: { codex: { executable: '/mock/codex' } } } } } }
}
function node(input: ProcessFlowInput, id: string) { return deriveProcessFlow(input).steps.find((step) => step.id === id) }
function linkedItem(id: string, changes: Partial<NonNullable<NonNullable<ProcessFlowInput['composer']>['items']>[number]> = {}) {
	return { id, label: 'B 站视频', kind: 'url' as const, stage: 'ready' as const, phase: 'preparing' as const, progress: null, ...changes }
}

describe('deriveProcessFlow', () => {
	it('shows subtitle validation and the fallback reason without inventing an ASR call for accepted subtitles', () => {
		const input = session()
		input.composer = { preparing: true, items: [linkedItem('link', { stage: 'subtitles', phase: 'subtitles' })] }
		expect(node(input, 'subtitles')).toMatchObject({ status: 'running', label: '检查字幕' })
		expect(node(input, 'prepare')?.status).toBe('done')
		input.composer = { items: [linkedItem('link', { subtitleReason: '已采用人工原语言字幕' })] }
		input.queue!.selectedJob = job({ inputId: 'link', transcriptionSource: {
			provider: 'subtitle', model: 'platform-manual', platform: 'youtube', language: 'en', kind: 'manual', validation: 'structural-v1',
		} })
		expect(node(input, 'transcribe')).toMatchObject({ label: '字幕成稿', status: 'done' })
		expect(node(input, 'transcribe')?.detail).toContain('已跳过语音识别')
		expect(node(input, 'subtitles')?.detail).toBe('已采用人工原语言字幕')
		expect(deriveProcessFlow(input).steps.some((step) => /上传音频|提交云端/.test(step.label))).toBe(false)
		input.queue!.selectedJob = job({ inputId: 'link', transcriptionSource: { provider: 'aliyun', model: 'paraformer-v2' } })
		input.composer.items![0].subtitleReason = '未找到合格的人工字幕，改用语音识别'
		expect(node(input, 'subtitles')?.detail).toContain('改用语音识别')
		expect(node(input, 'transcribe')?.label).toBe('语音转录')
	})

	it('shows an idle plan without invented completion, and resets independently of previous results', () => {
		const completed = deriveProcessFlow(session(job()))
		expect(completed.id).toBe('job:job-1')
		const reset = deriveProcessFlow(session())
		expect(reset.id).toBe('idle')
		expect(reset.steps.every((step) => step.status === 'pending')).toBe(true)
		expect(deriveProcessFlow({}).steps.every((step) => step.status === 'pending')).toBe(true)
		expect(node({}, 'proofread')).toBeUndefined()
	})

	it.each([null, 'codex'] as const)('describes local link validation without claiming a CLI call for unconfigured %s', (agent) => {
		const input = session()
		input.preference!.ai!.connection = { agent }
		expect(node(input, 'parse')).toMatchObject({ status: 'pending', detail: '提取媒体链接并下载音视频' })
		input.composer = { preparing: true, items: [linkedItem('link', { stage: 'parsing', phase: 'parsing' })] }
		expect(node(input, 'parse')).toMatchObject({ status: 'running', detail: '提取并校验媒体链接' })
		expect(deriveProcessFlow(input).steps.some((step) => /CLI|Agent/.test(step.detail))).toBe(false)
		expect(node(input, 'intent')).toBeUndefined()
		expect(node(input, 'proofread')).toBeUndefined()
	})

	it('omits link stages for local input and does not use current preferences as historical model provenance', () => {
		const input = session(job({ status: 'running', progress: 31, source: 'file' }))
		input.preference!.transcriptionService = 'aliyun'
		const graph = deriveProcessFlow(input)
		expect(graph.steps.map((step) => step.id)).toEqual(['input', 'transcribe', 'proofread'])
		expect(node(input, 'transcribe')).toMatchObject({ status: 'running', detail: '正在识别音频 · 31%' })
	})

	it('shows only the selected job when another batch job is active', () => {
		const first = job({ status: 'running' })
		const second = job({ id: 'second', name: '第二条', status: 'queued' })
		const input = session(second)
		input.queue = { jobs: [first, second], selectedJob: second, activeId: first.id }
		expect(deriveProcessFlow(input).id).toBe('job:second')
		expect(node(input, 'transcribe')?.status).toBe('pending')
		input.queue.selectedJob = first
		expect(node(input, 'transcribe')?.status).toBe('running')
	})

	it('does not invent downloads for old saved URL projects or attach stale composer attempts', () => {
		const input = session(job({ hydrated: true, source: 'url', sourceUrl: 'https://example.com/watch' }))
		input.composer!.items = [linkedItem('old', { stage: 'error', phase: 'downloading', error: '旧下载失败' })]
		const graph = deriveProcessFlow(input)
		expect(graph.steps.map((step) => step.id)).toEqual(['input', 'transcribe', 'proofread'])
		expect(graph.steps[0].detail).toBe('https://example.com/watch')
		expect(node(input, 'proofread')).toMatchObject({ status: 'pending', detail: '尚未生成阅读稿，可点击重新整理' })
	})

	it('correlates mixed batch inputs by ID rather than source URL or array order', () => {
		const local = job({ id: 'local', inputId: 'file', source: 'file' })
		const remote = job({ id: 'remote', inputId: 'link', source: 'url' })
		const input = session(local)
		input.composer!.items = [linkedItem('link'), { id: 'file', label: '本地录音', kind: 'file', stage: 'ready' }]
		expect(deriveProcessFlow(input).steps.map((step) => step.id)).toEqual(['input', 'transcribe', 'proofread'])
		input.queue!.selectedJob = remote
		expect(node(input, 'download')?.status).toBe('done')
		input.queue!.selectedJob = job({ id: 'unrelated' })
		expect(node(input, 'download')).toBeUndefined()
	})

	it('keeps the selected transcript visible during background input work, then resumes input explicitly', () => {
		const input = session(job({ hydrated: true }))
		input.composer!.preparing = true
		input.composer!.items = [linkedItem('failed', { stage: 'error' }), linkedItem('active', { stage: 'downloading', progress: 48 })]
		expect(deriveProcessFlow(input).id).toBe('job:job-1')
		expect(node(input, 'download')).toBeUndefined()
		expect(node(input, 'transcribe')?.status).toBe('done')
		input.queue!.selectedJob = null
		expect(deriveProcessFlow(input).id).toBe('input:active')
		expect(node(input, 'parse')?.status).toBe('done')
		expect(node(input, 'download')).toMatchObject({ status: 'running', detail: '获取音视频文件 · 48%' })
		expect(node(input, 'transcribe')?.status).toBe('pending')
	})

	it.each(['error', 'cancelled'] as const)('preserves %s at the observed download phase and clears it when retried', (stage) => {
		const input = session()
		input.composer!.items = [linkedItem('attempt', { stage, phase: 'downloading', error: '连接已中断' })]
		expect(node(input, 'parse')?.status).toBe('done')
		expect(node(input, 'download')?.status).toBe(stage)
		expect(node(input, 'prepare')?.status).toBe('pending')
		expect(node(input, 'transcribe')?.status).toBe('pending')
		input.composer!.preparing = true
		input.composer!.items = [linkedItem('attempt', { stage: 'parsing', phase: 'parsing' })]
		expect(node(input, 'parse')?.status).toBe('running')
		expect(node(input, 'download')?.status).toBe('pending')
		expect(deriveProcessFlow(input).steps.some((step) => step.status === stage)).toBe(false)
	})

	it('does not assign a legacy input failure to a guessed phase', () => {
		const input = session()
		input.composer!.items = [linkedItem('legacy', { stage: 'error', phase: undefined, error: '未知错误' })]
		expect(node(input, 'input-error')).toMatchObject({ status: 'error', detail: '未知错误' })
		expect(node(input, 'parse')?.status).toBe('pending')
		expect(node(input, 'download')?.status).toBe('pending')
	})

	it('shows a local file cancellation without inventing link processing', () => {
		const input = session()
		input.composer!.items = [{ id: 'file', label: '录音.wav', kind: 'file', stage: 'cancelled' }]
		expect(node(input, 'input')?.status).toBe('cancelled')
		expect(node(input, 'parse')).toBeUndefined()
		expect(node(input, 'download')).toBeUndefined()
	})

	it.each([
		['preparing', 'prepare', '准备音频'], ['uploading', 'upload', '上传音频'], ['submitting', 'submit', '提交云端任务'],
	] as const)('reflects actual cloud %s while leaving recognition pending', (cloudStage, id, label) => {
		const input = session(job({ status: 'running', cloudStage, cloudProgress: 25, transcriptionSource: { provider: 'aliyun', model: 'paraformer-v2' } }))
		expect(node(input, id)).toMatchObject({ label, status: 'running' })
		expect(node(input, 'transcribe')?.status).toBe('pending')
		for (const other of ['prepare', 'upload', 'submit'].filter((candidate) => candidate !== id)) expect(node(input, other)).toBeUndefined()
	})

	it('does not infer prior OSS upload or cloud stages that were not observed', () => {
		const input = session(job({ status: 'running', cloudStage: 'processing', transcriptionSource: { provider: 'tencent', model: '16k_zh' } }))
		expect(deriveProcessFlow(input).steps.map((step) => step.id)).toEqual(['input', 'transcribe', 'proofread'])
		expect(node(input, 'transcribe')).toMatchObject({ status: 'running', detail: '云端正在转录' })
	})

	it('uses a neutral fallback for unknown cloud phases instead of claiming completion', () => {
		const input = session(job({ status: 'running', cloudStage: 'future-stage', cloudProgress: null }))
		expect(node(input, 'transcribe')).toMatchObject({ status: 'running', detail: '云端正在处理' })
	})

	it('keeps the error on cloud preparation rather than falsely failing recognition', () => {
		const input = session(job({ status: 'error', cloudStage: 'uploading', error: '上传失败' }))
		expect(node(input, 'upload')).toMatchObject({ status: 'error', detail: '上传失败' })
		expect(node(input, 'transcribe')?.status).toBe('pending')
		expect(node(input, 'proofread')?.status).toBe('pending')
	})

	it('distinguishes result retrieval from recognition and cancellation requests from completed cancellation', () => {
		const input = session(job({ status: 'running', cloudStage: 'fetching' }))
		expect(node(input, 'transcribe')?.status).toBe('done')
		expect(node(input, 'fetch')?.status).toBe('running')
		input.queue!.selectedJob = job({ status: 'running', progress: 45, cancelling: true })
		input.queue!.activeId = 'job-1'
		input.queue!.isAborting = true
		expect(node(input, 'transcribe')).toMatchObject({ status: 'running', detail: '正在取消转录' })
		input.queue!.selectedJob.status = 'cancelled'
		expect(node(input, 'transcribe')?.status).toBe('cancelled')
	})

	it('does not show another task’s cancellation on the selected running task', () => {
		const input = session(job({ status: 'running', progress: 45, cancelling: false }))
		input.queue!.isAborting = true
		input.queue!.activeId = 'job-1'
		expect(node(input, 'transcribe')?.detail).toBe('正在识别音频 · 45%')
	})

	it('requires a matching current reading draft and shows current attempt state before an old valid draft', () => {
		const selected = job({ readingDraft: { text: '整理后的正文。', source: readingSource(segments), agent: 'codex', skillVersion: READING_SKILL_VERSION } })
		const input = session(selected)
		expect(node(input, 'proofread')?.status).toBe('done')
		input.proofreading!.pending = { 'job-1': true }
		input.proofreading!.progress = { 'job-1': { done: 1, total: 3 } }
		expect(node(input, 'proofread')).toMatchObject({ status: 'running', detail: '正在校对整理 · 1 / 3' })
		input.proofreading!.pending = {}
		input.proofreading!.errors = { 'job-1': '校对已取消，原始转录已保留；可以重新整理。' }
		expect(node(input, 'proofread')?.status).toBe('cancelled')
		input.proofreading!.errors = {}
		selected.segments = [{ start: 0, stop: 1, text: '编辑后的原文' }]
		expect(node(input, 'proofread')?.status).toBe('pending')
	})

	it('branches summary and proofreading in parallel from transcription', () => {
		const input = session(job())
		input.proofreading!.pending = { 'job-1': true }
		input.summaries!.pending = { 'job-1': true }
		const graph = deriveProcessFlow(input)
		expect(graph.links).toContainEqual({ source: 'transcribe', target: 'proofread' })
		expect(graph.links).toContainEqual({ source: 'transcribe', target: 'summary' })
		expect(graph.links).not.toContainEqual({ source: 'proofread', target: 'summary' })
		expect(node(input, 'summary')?.status).toBe('running')
		input.summaries!.pending = {}
		expect(node(input, 'summary')).toBeUndefined()
	})

	it('updates the header from the full graph as proofreading progresses and completes', () => {
		const selected = job()
		const input = session(selected)
		expect(deriveProcessFlow(input).description).toBe('等待后续处理')
		input.proofreading!.pending = { 'job-1': true }
		input.proofreading!.progress = { 'job-1': { done: 2, total: 5 } }
		input.summaries!.errors = { 'job-1': '摘要失败' }
		expect(deriveProcessFlow(input).description).toBe('正在校对整理 · 2 / 5')
		input.proofreading!.pending = {}
		expect(deriveProcessFlow(input).description).toBe('摘要失败')
		input.summaries!.errors = {}
		selected.readingDraft = { text: '阅读稿。', source: readingSource(segments), agent: 'codex', skillVersion: READING_SKILL_VERSION }
		expect(deriveProcessFlow(input).description).toBe('处理已完成')
	})

	it('skips impossible proofreading without text and omits it without CLI configuration', () => {
		const input = session(job({ segments: [] }))
		expect(node(input, 'proofread')?.status).toBe('skipped')
		input.queue!.selectedJob = job()
		input.preference!.ai!.connection!.agent = null
		expect(node(input, 'proofread')).toBeUndefined()
	})

	it.each([null, 'codex'] as const)('omits the proofreading stage for unconfigured %s throughout the media workflow', (agent) => {
		const input = session(job())
		input.preference!.ai!.connection = { agent }
		expect(node(input, 'proofread')).toBeUndefined()
		expect(deriveProcessFlow(input).description).toBe('处理已完成')
		expect(deriveProcessFlow(input).links).not.toContainEqual({ source: 'transcribe', target: 'proofread' })
		input.queue!.selectedJob = job({ status: 'running', progress: 40 })
		expect(node(input, 'transcribe')?.status).toBe('running')
		expect(node(input, 'proofread')).toBeUndefined()
		input.composer = { preparing: true, items: [linkedItem('input', { stage: 'downloading' })] }
		expect(node(input, 'download')).toBeUndefined()
		input.queue!.selectedJob = null
		expect(node(input, 'download')?.status).toBe('running')
		expect(node(input, 'proofread')).toBeUndefined()
		input.recording = { isRecording: true }
		input.realtime = { sessionId: 'live', stage: 'listening' }
		expect(node(input, 'transcribe')?.status).toBe('running')
		expect(node(input, 'proofread')).toBeUndefined()
		input.recording.isRecording = false
		input.realtime.stage = 'completed'
		input.composer = { items: [] }
		input.queue = { jobs: [], selectedJob: null }
		expect(deriveProcessFlow(input).id).toBe('idle')
		expect(node(input, 'proofread')).toBeUndefined()
	})

	it('retains real reading results and active or failed attempts after CLI is unselected', () => {
		const selected = job({ readingDraft: { text: '阅读稿。', source: readingSource(segments), agent: 'codex', skillVersion: READING_SKILL_VERSION } })
		const input = session(selected)
		input.preference!.ai!.connection = { agent: null }
		expect(node(input, 'proofread')?.status).toBe('done')
		selected.readingDraft = undefined
		input.proofreading!.pending = { 'job-1': true }
		expect(node(input, 'proofread')?.status).toBe('running')
		input.proofreading!.pending = {}
		input.proofreading!.errors = { 'job-1': '校对失败' }
		expect(node(input, 'proofread')).toMatchObject({ status: 'error', detail: '校对失败' })
	})

	it('does not claim an old skipped transcript is queued after CLI is configured later', () => {
		const input = session(job())
		input.proofreading!.skipped = { 'job-1': true }
		expect(node(input, 'proofread')).toMatchObject({ status: 'skipped', detail: '已跳过自动整理，可手动生成阅读稿' })
		expect(deriveProcessFlow(input).description).toBe('处理已完成')
		input.proofreading!.pending = { 'job-1': true }
		expect(node(input, 'proofread')?.status).toBe('running')
	})

	it('shows intent classification only on the input page, keeping the selected task isolated', () => {
		const input = session(job())
		input.composer!.deciding = true
		expect(deriveProcessFlow(input).id).toBe('job:job-1')
		expect(node(input, 'intent')).toBeUndefined()
		input.queue!.selectedJob = null
		const graph = deriveProcessFlow(input)
		expect(graph.id).toBe('intent')
		expect(graph.steps.map((step) => step.id)).toEqual(['intent', 'transcribe'])
		expect(node(input, 'intent')?.status).toBe('running')
		expect(node(input, 'transcribe')?.status).toBe('pending')
		input.queue!.selectedJob = job()
		expect(deriveProcessFlow(input).id).toBe('job:job-1')
	})

	it('keeps each selected job’s linked stages separate from a failed sibling and a later download', () => {
		const first = job({ inputId: 'first', source: 'url', sourceUrl: 'https://www.youtube.com/watch?v=first' })
		const second = job({ id: 'second', inputId: 'second', name: '第二项', status: 'running', progress: 32 })
		const input = session(first)
		input.queue!.jobs = [first, second]
		input.composer = { preparing: true, items: [linkedItem('first'),
			linkedItem('failed', { stage: 'error', phase: 'downloading', error: 'B 站 HTTP 412' }),
			linkedItem('later', { stage: 'downloading', phase: 'downloading', progress: 65 })],
			files: [{ name: '待提交.wav', path: '/pending.wav' }] }
		expect(deriveProcessFlow(input).id).toBe('job:job-1')
		expect(node(input, 'download')?.status).toBe('done')
		expect(deriveProcessFlow(input).steps.some((step) => step.detail.includes('412'))).toBe(false)
		input.queue!.selectedJob = second
		expect(deriveProcessFlow(input).id).toBe('job:second')
		expect(node(input, 'download')).toBeUndefined()
		expect(node(input, 'transcribe')).toMatchObject({ status: 'running', detail: '正在识别音频 · 32%' })
		input.queue!.selectedJob = first
		expect(deriveProcessFlow(input).id).toBe('job:job-1')
		expect(node(input, 'download')?.status).toBe('done')
		input.queue!.selectedJob = null
		expect(deriveProcessFlow(input).id).toBe('input:later')
	})

	it('tracks illustrated notes independently for the selected completed transcript', () => {
		const input = session(job())
		input.illustrations = { pending: { 'job-1': true }, progress: { 'job-1': { stage: 'extracting', progress: 50, frames: 3 } } }
		expect(node(input, 'transcribe')?.status).toBe('done')
		expect(node(input, 'illustrations')).toMatchObject({ status: 'running', detail: '正在提取截图 · 50%' })
		input.illustrations = { notes: { 'job-1': { frames: [1, 2, 3] } } }
		expect(node(input, 'illustrations')).toMatchObject({ status: 'done', detail: '已保存 3 张截图，按时间对应讲解文字' })
		input.illustrations.errors = { 'job-1': '生成已取消，原始文稿已保留' }
		expect(node(input, 'illustrations')?.status).toBe('cancelled')
		input.queue!.selectedJob = job({ id: 'other' })
		expect(node(input, 'illustrations')).toBeUndefined()
	})

	it('shows recording and live recognition together and does not leak completed live state into a selected project', () => {
		const input = session(job({ hydrated: true }))
		input.recording = { isRecording: true }
		input.realtime = { sessionId: 'live', stage: 'listening' }
		input.recordElapsed = 8
		expect(node(input, 'record')).toMatchObject({ status: 'running', detail: '正在录音 · 8 秒' })
		expect(node(input, 'transcribe')?.status).toBe('running')
		input.realtime = { sessionId: 'live', stage: 'error', error: '百炼连接中断' }
		expect(node(input, 'transcribe')?.status).toBe('error')
		expect(node(input, 'record')?.status).toBe('running')
		input.recording.isRecording = false
		input.savingRecording = true
		expect(node(input, 'save')?.status).toBe('running')
		input.savingRecording = false
		input.realtime.stage = 'completed'
		expect(deriveProcessFlow(input).id).toBe('job:job-1')
	})
})
