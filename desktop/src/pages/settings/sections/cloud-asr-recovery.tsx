import { useEffect, useRef, useState } from 'react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Button } from '~/components/ui/button'
import { Textarea } from '~/components/ui/textarea'
import { acknowledgeCloudTranscription, cancelCloudTranscription, CLOUD_PROVIDER_LABELS, getRecoverableCloudTasks, resumeCloudTranscription, type RecoverableCloudTask } from '~/lib/cloud-asr'

/** 恢复只查询已经受理的任务；此面板从不上传音频或创建新收费任务。 */
export function CloudAsrRecovery() {
	const [tasks, setTasks] = useState<RecoverableCloudTask[]>([])
	const [loading, setLoading] = useState(true)
	const [resuming, setResuming] = useState<string | null>(null)
	const [text, setText] = useState('')
	const [resultId, setResultId] = useState<string | null>(null)
	const [copied, setCopied] = useState(false)
	const [copying, setCopying] = useState(false)
	const [error, setError] = useState('')
	const active = useRef(false)
	const pending = useRef(false)
	const revision = useRef(0)
	const querying = useRef<string | null>(null)

	async function refresh() {
		if (!active.current || pending.current) return
		pending.current = true
		const current = ++revision.current
		setLoading(true); setError('')
		try {
			const next = await getRecoverableCloudTasks()
			if (active.current && current === revision.current) setTasks(next)
		} catch {
			if (active.current && current === revision.current) setError('无法读取待恢复任务，请稍后刷新。')
		} finally {
			if (active.current && current === revision.current) { pending.current = false; setLoading(false) }
		}
	}
	useEffect(() => {
		active.current = true
		void refresh()
		return () => {
			active.current = false; pending.current = false; revision.current += 1
			if (querying.current) void cancelCloudTranscription(querying.current).catch(() => {})
			querying.current = null
		}
	}, [])
	async function resume(task: RecoverableCloudTask) {
		if (!active.current || pending.current) return
		pending.current = true
		querying.current = task.requestId
		const current = ++revision.current
		setResuming(task.requestId); setError(''); setCopied(false)
		try {
			const transcript = await resumeCloudTranscription(task.requestId)
			if (!active.current || current !== revision.current) return
			setText(transcript.segments.map((segment) => segment.text.trim()).filter(Boolean).join('\n\n'))
			setResultId(task.requestId)
		} catch {
			if (active.current && current === revision.current) setError('查询未完成。任务可能仍在处理或凭据需要更新；稍后可继续查询，不会自动重新提交音频。')
		} finally {
			if (querying.current === task.requestId) querying.current = null
			if (active.current && current === revision.current) { pending.current = false; setResuming(null) }
		}
	}
	async function copy() {
		if (!active.current || pending.current) return
		pending.current = true
		setCopying(true)
		setError('')
		let copiedSuccessfully = false
		try {
			await writeText(text)
			if (!active.current) return
			copiedSuccessfully = true
			setCopied(true)
			if (resultId) {
				await acknowledgeCloudTranscription(resultId)
				if (!active.current) return
				setTasks((previous) => previous.filter((item) => item.requestId !== resultId))
				setResultId(null)
			}
		} catch {
			if (active.current) setError(copiedSuccessfully ? '正文已复制，但任务确认失败；待恢复记录已保留，可稍后再次复制。' : '未能复制，请在下方文本框中选择正文后复制。')
		} finally {
			if (active.current) { pending.current = false; setCopying(false) }
		}
	}
	return (
		<div className="space-y-3 border-t border-border/45 p-4" aria-label="恢复云转录结果" aria-busy={loading || resuming !== null || copying}>
			<div className="flex items-center justify-between gap-3">
				<h4 className="text-sm font-medium">恢复已提交的云转录</h4>
				<Button type="button" variant="ghost" size="sm" disabled={loading || resuming !== null || copying} onClick={() => void refresh()}>刷新待恢复任务</Button>
			</div>
			<p className="text-xs text-muted-foreground">只查询已有云端任务，不重新上传或创建任务。恢复后的正文仅显示在此处，请复制保存；不会自动写入原项目。</p>
			{loading ? <p className="text-xs text-muted-foreground">正在读取任务…</p> : tasks.length === 0 ? <p className="text-xs text-muted-foreground">没有待恢复任务。</p> : (
				<ul className="space-y-2">{tasks.map((task) => <li className="flex items-center justify-between gap-3 rounded-lg border border-border/45 p-2" key={task.requestId}>
					<div className="min-w-0 text-xs">
						<p>{CLOUD_PROVIDER_LABELS[task.config.provider]} · {task.config.model}</p>
						<p className="break-all text-muted-foreground">{task.requestId}</p>
						<p className="text-muted-foreground">{new Date(task.createdAt * 1000).toLocaleString()}</p>
					</div>
					<Button type="button" variant="outline" size="sm" disabled={resuming !== null || loading || copying} onClick={() => void resume(task)}>
						{resuming === task.requestId ? '正在查询…' : '查询已有结果'}
					</Button>
				</li>)}</ul>
			)}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			{text && <div className="space-y-2">
				<p className="text-xs text-muted-foreground">关闭面板前请复制保存以下正文。</p>
				<label className="text-xs font-medium" htmlFor="cloud-recovered-text">恢复的完整正文</label>
				<Textarea id="cloud-recovered-text" value={text} readOnly rows={10} className="resize-y" />
				<Button type="button" variant="outline" size="sm" disabled={copying || loading || resuming !== null} onClick={() => void copy()}>{copying ? '正在复制…' : copied ? '已复制正文' : '复制恢复正文'}</Button>
			</div>}
		</div>
	)
}
