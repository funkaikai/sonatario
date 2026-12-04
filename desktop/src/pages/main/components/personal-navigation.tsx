import { ChartNoAxesColumnIncreasing, CheckSquare2, Inbox } from 'lucide-react'
import { useCallback, useEffect, useRef } from 'react'
import { Button } from '~/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { readTranscript, resolveProjectAudio } from '~/lib/transcripts-store'
import { useOptionalPersonalWorkspace } from '~/providers/personal-workspace'
import { useOptionalNotebook } from '~/providers/notebook'
import { useSession } from '../session'

/** Personal views share the existing main pane; opening media restores its own reader. */
export function usePersonalMediaNavigation() {
	const { queue } = useSession()
	const personal = useOptionalPersonalWorkspace()
	const notebook = useOptionalNotebook()
	const latest = useRef({ queue, personal, notebook })
	latest.current = { queue, personal, notebook }
	const openTranscript = useCallback(async (path: string) => {
		const record = await readTranscript(path)
		if (!record) throw new Error('来源文稿已移动或暂时无法读取，请在最近记录中查找。')
		const audio = await resolveProjectAudio(path, record)
		latest.current.queue.hydrate(record, path, audio)
		latest.current.personal?.close()
		latest.current.notebook?.close()
	}, [])
	return { openTranscript }
}

export function PersonalNavigation() {
	const { recording, realtime, savingRecording } = useSession()
	const personal = useOptionalPersonalWorkspace()
	const close = personal?.close
	useEffect(() => {
		if (recording.isRecording || realtime.starting || realtime.finalizing || savingRecording) close?.()
	}, [recording.isRecording, realtime.starting, realtime.finalizing, savingRecording, close])
	return null
}

export function PersonalEntries() {
	const personal = useOptionalPersonalWorkspace()
	const notebook = useOptionalNotebook()
	if (!personal) return null
	return <>{([
		{ section: 'inbox' as const, label: '收件箱', icon: Inbox, count: personal.data.notes.filter((note) => note.state === 'inbox').length },
		{ section: 'actions' as const, label: '行动', icon: CheckSquare2, count: personal.data.tasks.filter((task) => task.status === 'open').length },
	]).map(({ section, label, icon: Icon, count }) => <Button key={section} variant={personal.section === section ? 'secondary' : 'ghost'}
		aria-pressed={personal.section === section} className="h-9 w-full justify-start gap-2 rounded-xl px-3 text-[13px]"
		onClick={() => { notebook?.close(); personal.show(section) }}>
		<Icon className="h-4 w-4 text-muted-foreground" />{label}
		{count > 0 && <span className="ms-auto text-xs text-muted-foreground">{count}</span>}
	</Button>)}</>
}

export function UsageSidebarEntry() {
	const personal = useOptionalPersonalWorkspace()
	const notebook = useOptionalNotebook()
	if (!personal) return null
	const selected = personal.section === 'usage'
	return <Tooltip>
		<TooltipTrigger asChild>
			<Button type="button" variant={selected ? 'secondary' : 'ghost'} size="icon"
				aria-label="用量" aria-pressed={selected} className="h-8 w-8 shrink-0 rounded-xl"
				onClick={() => { notebook?.close(); personal.show('usage') }}>
				<ChartNoAxesColumnIncreasing aria-hidden className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
			</Button>
		</TooltipTrigger>
		<TooltipContent side="top">用量</TooltipContent>
	</Tooltip>
}
