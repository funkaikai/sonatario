import { useEffect, useRef } from 'react'
import { AudioLines } from 'lucide-react'
import { Spinner } from '~/components/ui/spinner'
import type { RealtimeResult, RealtimeStage } from '~/lib/realtime-asr'

export interface RealtimeTranscriptProps extends RealtimeResult {
	stage: RealtimeStage
	partial: string
}

const status: Record<RealtimeStage, string> = {
	idle: '准备实时转录',
	connecting: '正在连接阿里云百炼…',
	listening: '正在实时转录',
	finalizing: '正在接收最后的转录结果…',
	completed: '实时转录已完成',
	error: '实时转录已停止',
}

/** Provisional words stay visually separate from the finalized transcript and are never exported here. */
export default function RealtimeTranscript({ stage, segments, partial, error }: RealtimeTranscriptProps) {
	const viewport = useRef<HTMLDivElement>(null)
	const follow = useRef(true)
	const visiblePartial = stage === 'listening' || stage === 'finalizing' ? partial : ''
	useEffect(() => {
		if (follow.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight
	}, [segments, visiblePartial])

	return (
		<section aria-label="实时转录" className="w-full rounded-2xl border border-border bg-background text-start">
			<div className="flex items-center gap-2 border-b border-border/60 px-5 py-3 text-xs text-muted-foreground" role="status">
				{stage === 'connecting' || stage === 'finalizing' ? <Spinner className="h-3.5 w-3.5" /> : <AudioLines className="h-3.5 w-3.5" />}
				<span>{status[stage]}</span>
				<span className="ms-auto hidden text-[11px] sm:inline">阿里云百炼</span>
			</div>
			<div ref={viewport} className="max-h-[40vh] min-h-32 overflow-y-auto px-5 py-4" onScroll={(event) => {
				const target = event.currentTarget
				follow.current = target.scrollHeight - target.scrollTop - target.clientHeight < 48
			}}>
				{segments.length > 0 || visiblePartial ? (
					<div className="select-text space-y-3 break-words text-[15px] leading-relaxed">
						{segments.map((segment, index) => <p key={`${index}-${segment.start}`} className="whitespace-pre-wrap text-foreground">{segment.text}</p>)}
						{visiblePartial && <p aria-label="正在识别的文字" className="whitespace-pre-wrap text-muted-foreground">{visiblePartial}</p>}
					</div>
				) : <p className="text-sm leading-relaxed text-muted-foreground">{stage === 'listening' ? '开始说话后，转录文字会显示在这里。' : '确认后的文字会保留在这里。'}</p>}
			</div>
			{error && <div role="alert" className="border-t border-border/60 px-5 py-3 text-xs leading-relaxed text-destructive">
				<p>{error}</p>
				<p className="mt-1 text-muted-foreground">结束录音后可使用保存的音频重新转录。</p>
			</div>}
		</section>
	)
}
