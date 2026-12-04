import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { noteText } from '~/lib/notes'
import { projectDisplayName } from '~/lib/project-name'
import { PERSONAL_TITLE_LIMIT } from '~/lib/personal-workspace'
import { usePersonalWorkspace } from '~/providers/personal-workspace'
import { useNotebook } from '~/providers/notebook'
import { useSession } from '../session'
import type { Job } from './transcribe-queue-types'

/** Reuse recording and STT; the inbox references the durable media project, never moves it. */
export function useVoiceInbox() {
	const session = useSession()
	const personal = usePersonalWorkspace()
	const notebook = useNotebook()
	const [armed, setArmed] = useState(false)
	const [error, setError] = useState('')
	const before = useRef(new Set<string>())
	const capturing = useRef(false)
	const writing = useRef(false)
	const waiting = useRef<Job | null>(null)
	const latest = useRef({ session, personal, notebook })
	latest.current = { session, personal, notebook }
	const begin = useCallback(() => {
		const current = latest.current
		if (current.session.inputBusy) { setError('请先结束当前录音或输入准备，再开始语音记录。'); return }
		before.current = new Set(current.session.queue.jobs.map((job) => job.id))
		capturing.current = false
		waiting.current = null
		setError(''); setArmed(true)
		current.personal.close(); current.notebook.close()
		current.session.startNew(); current.session.setPanel('record')
	}, [])
	const collect = useCallback(async (job: Job) => {
		if (writing.current || !job.savedPath) return
		writing.current = true
		waiting.current = job
		try {
			const text = noteText(job).trim() || '录音已保存，尚未生成文字。可打开原始录音继续转录。'
			const title = [...projectDisplayName(job.name)].slice(0, PERSONAL_TITLE_LIMIT).join('') || '语音记录'
			await latest.current.personal.createNote({ text, title, origin: 'recording', transcriptPath: job.savedPath })
			setArmed(false); setError(''); waiting.current = null
			// A background completion never interrupts a document the user chose to read meanwhile.
			if (latest.current.session.queue.selectedId === job.id && !latest.current.personal.section && !latest.current.personal.usageOpen) latest.current.personal.show('inbox')
		} catch { setError('录音已保存在最近记录中，但尚未加入收件箱。请重试收录。') }
		finally { writing.current = false }
	}, [])
	useEffect(() => {
		if (!armed) return
		if (session.recording.isRecording || session.realtime.starting || session.savingRecording) capturing.current = true
		if (error || session.savingRecording || session.inputBusy) return
		const job = session.queue.jobs.find((item) => !before.current.has(item.id) && item.source === 'record' && item.savedPath)
		if (job && !['running', 'queued'].includes(job.status)) void collect(job)
		else if (!capturing.current && session.panel !== 'record') setArmed(false)
	}, [armed, error, session.queue.jobs, session.recording.isRecording, session.realtime.starting, session.savingRecording, session.inputBusy, session.panel, collect])
	const notice = error ? <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-muted/30 px-5 py-3 text-xs">
		<p className="flex-1">{error}</p>
		{waiting.current && <Button size="sm" variant="outline" onClick={() => void collect(waiting.current!)}>重试收录</Button>}
		<Button size="sm" variant="ghost" onClick={() => { setError(''); setArmed(false); waiting.current = null }}>关闭提示</Button>
	</div> : null
	return { begin, notice }
}
