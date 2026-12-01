import { ArrowUp, ChevronDown, ChevronUp, GripVertical, MessageSquare, Sparkles, Square } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { AGENTS, hasConfiguredAgent } from '~/lib/ai/config'
import { openSettingsSection } from '~/lib/app'
import { useSession } from '../session'
import { CHAT_QUESTION_LIMIT } from '../lib/transcript-chat'
import { useTranscriptChatHeight } from '../hooks/use-transcript-chat-height'
import NoteCollectAnswer from './note-collect-answer'

const SHORTCUTS = [
	{ label: '总结全文', question: '请总结这篇文稿的主要内容，覆盖全文的重要观点与结论。' },
	{ label: '提炼要点', question: '请提炼这篇文稿的核心要点，按条列出，并保留重要的事实与数字。' },
]
// Model output may quote arbitrary URLs; do not load remote images from an answer.
const CHAT_MARKDOWN = { img: () => null }

/** A document-scoped conversation; input drafts survive switching between projects. */
export default function TranscriptChat({ onFocusChange }: { onFocusChange?: (focused: boolean) => void }) {
	const { queue, chat, preference } = useSession()
	const job = queue.selectedJob
	const [inputs, setInputs] = useState<Record<string, string>>({})
	const [expanded, setExpanded] = useState<Record<string, boolean>>({})
	const sending = useRef(new Set<string>())
	const composing = useRef(false)
	const scrollRef = useRef<HTMLDivElement>(null)
	const inputRef = useRef<HTMLTextAreaElement>(null)
	const id = job?.id ?? ''
	const run = chat.runs[id]
	const thread = job?.thread ?? []
	const open = Boolean(expanded[id])
	const size = useTranscriptChatHeight(open, () => setExpanded((all) => ({ ...all, [id]: true })))
	const connection = preference.ai.connection
	const configured = hasConfiguredAgent(connection)
	const ready = job?.status === 'done' && job.segments.some((segment) => segment.text.trim())
	const pending = Boolean(run?.pending)
	const agent = AGENTS.find((item) => item.id === (pending ? run?.agent : connection.agent))
	const answeringAgent = agent?.name ?? 'AI 助手'
	const question = inputs[id] ?? ''
	const count = Array.from(question).length
	useEffect(() => { onFocusChange?.(size.focused) }, [size.focused, onFocusChange])
	useEffect(() => () => onFocusChange?.(false), [onFocusChange])

	useLayoutEffect(() => {
		if (open && scrollRef.current) scrollRef.current.scrollTop = 0
	}, [id, open])

	useEffect(() => {
		const ids = new Set(queue.jobs.map((item) => item.id))
		const prune = <T,>(all: Record<string, T>) => Object.keys(all).some((key) => !ids.has(key))
			? Object.fromEntries(Object.entries(all).filter(([key]) => ids.has(key))) : all
		setInputs(prune)
		setExpanded(prune)
	}, [queue.jobs])

	useEffect(() => { composing.current = false }, [id])
	useEffect(() => {
		const input = inputRef.current
		if (!input) return
		input.style.height = 'auto'
		input.style.height = `${Math.min(96, Math.max(32, input.scrollHeight))}px`
	}, [id, question])

	if (!job) return null

	async function send(text: string, fromInput = false) {
		if (!job || !ready || !configured || pending || sending.current.has(job.id) || !text.trim() || Array.from(text.trim()).length > CHAT_QUESTION_LIMIT) return
		const target = job.id
		sending.current.add(target)
		setExpanded((all) => ({ ...all, [target]: true }))
		if (fromInput) setInputs((all) => ({ ...all, [target]: '' }))
		try {
			const ok = await chat.send(job, text)
			if (!ok && fromInput) setInputs((all) => all[target] ? all : { ...all, [target]: text })
		} finally {
			sending.current.delete(target)
		}
	}

	const placeholder = !ready ? '转录完成后，可围绕本文提问或总结'
		: !configured ? '配置 AI 助手后，即可与当前文稿对话'
			: '针对这篇文稿提问，或总结全文…'
	function dockToBottom() {
		size.restore()
		setExpanded((all) => ({ ...all, [id]: false }))
	}

	return (
		<section id="transcript-chat-panel" aria-label="文稿对话" style={open ? { height: size.height } : undefined}
			className="flex min-h-0 shrink-0 flex-col bg-background">
			<div className="flex h-8 shrink-0 items-center justify-center border-t border-border/70">
				<Button type="button" variant="outline" size="sm"
					className={`h-6 touch-none gap-1.5 rounded-full px-3 text-[11px] text-muted-foreground ${size.dragging ? 'cursor-row-resize bg-primary/5' : ''}`}
					aria-label={open ? '收起对话并固定到底部' : '展开文稿对话并调整高度'} aria-controls="transcript-chat-messages" aria-expanded={open}
					title={open ? '点击收起，上下拖动调整高度' : '点击展开，上下拖动调整高度'} {...size.handleProps}
					onKeyDown={(event) => { if (event.key !== 'Enter' && event.key !== ' ') size.handleProps.onKeyDown(event) }}
					onClick={(event) => {
						size.handleProps.onClick(event)
						if (!event.defaultPrevented) {
							if (open) dockToBottom()
							else setExpanded((all) => ({ ...all, [id]: true }))
						}
					}}>
					<GripVertical className="h-3.5 w-3.5 opacity-60" aria-hidden />
					{open ? <ChevronDown className="h-3 w-3" aria-hidden /> : <ChevronUp className="h-3 w-3" aria-hidden />}
					{open ? '收到底部' : '展开对话'}
				</Button>
			</div>
			<div className="mx-auto flex w-full max-w-[1040px] shrink-0 items-center gap-2 px-5 pt-1 pb-2">
				<MessageSquare className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
				<span className="text-xs font-medium">与文稿对话</span>
				{(pending || configured) && agent && <span className="shrink-0 rounded-full bg-muted/60 px-2 py-0.5 text-[10px] text-muted-foreground">{agent.name}</span>}
				<span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" title={job.name}>{job.name.replace(/^(?:Url|File|Record)-/u, '')}</span>
				<Button type="button" variant="ghost" size="sm" className="h-6 gap-1 rounded-full px-2 text-[11px]"
					aria-label={open ? '收起文稿对话' : '展开文稿对话'} aria-expanded={open} aria-controls="transcript-chat-messages"
					onClick={() => setExpanded((all) => ({ ...all, [id]: !all[id] }))}>
					{thread.length > 0 ? `${thread.length} 条对话` : '对话记录'}
					{open ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
				</Button>
			</div>

			{open && <div ref={scrollRef} id="transcript-chat-messages" role="log" aria-label="当前文稿对话记录" aria-live="polite"
				className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain border-b border-border/40">
				<div className="mx-auto max-w-[1040px] space-y-5 px-5 pt-2 pb-4 text-sm">
					{thread.length === 0 && !run && <p className="py-3 text-xs text-muted-foreground">从一个问题开始，回答将结合当前文稿。也可以直接选择“总结全文”。</p>}
					{thread.map((entry, index) => <div key={index} className="space-y-2.5">
						<p className="ms-auto w-fit max-w-[90%] select-text break-words whitespace-pre-wrap rounded-2xl bg-muted/65 px-3.5 py-2 text-foreground">{entry.question}</p>
						<div className="prose prose-sm prose-neutral max-w-none select-text break-words dark:prose-invert">
							<Markdown components={CHAT_MARKDOWN}>{entry.answer}</Markdown>
						</div>
						<NoteCollectAnswer job={job} question={entry.question} answer={entry.answer} />
					</div>)}
					{run && <div className="space-y-2.5">
						<p className="ms-auto w-fit max-w-[90%] select-text break-words whitespace-pre-wrap rounded-2xl bg-muted/65 px-3.5 py-2">{run.question}</p>
						{run.pending && <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
							<Spinner className="h-3 w-3" />
							{run.progress && run.progress.total > 1 ? `${answeringAgent} 正在阅读文稿 · ${run.progress.done} / ${run.progress.total}` : `${answeringAgent} ${run.draft ? '正在回答…' : '正在阅读文稿…'}`}
						</p>}
						{run.pending && run.draft && <div className="prose prose-sm prose-neutral max-w-none select-text break-words dark:prose-invert"><Markdown components={CHAT_MARKDOWN}>{run.draft}</Markdown></div>}
						{run.error && <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
							<span>{run.error}</span>
							<Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 px-2 text-xs" disabled={!ready || !configured}
								onClick={() => void send(run.question)}>重试</Button>
						</div>}
					</div>}
				</div>
			</div>}

			<form className="mx-auto w-full max-w-[1040px] shrink-0 px-5 pt-2 pb-3" onSubmit={(event) => { event.preventDefault(); void send(question, true) }}>
				<div className="flex items-end gap-2 rounded-2xl border border-border/80 bg-muted/15 px-3 py-2 focus-within:border-primary/40">
					<textarea ref={inputRef} aria-label="向当前文稿提问" value={question} rows={1} disabled={!ready || !configured}
						onChange={(event) => setInputs((all) => ({ ...all, [id]: event.target.value }))}
						onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
						onKeyDown={(event) => {
							if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
							event.preventDefault()
							if (!event.repeat) void send(question, true)
						}}
						placeholder={placeholder} className="max-h-24 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-muted-foreground/70 disabled:cursor-default" />
					{pending ? <Button type="button" variant="secondary" size="iconSm" className="h-8 w-8 shrink-0 rounded-full" aria-label="停止回答" onClick={() => chat.cancel(id)}>
						<Square className="h-3 w-3 fill-current" />
					</Button> : <Button type="submit" size="iconSm" className="h-8 w-8 shrink-0 rounded-full" aria-label="发送文稿问题" disabled={!ready || !configured || !question.trim() || count > CHAT_QUESTION_LIMIT}>
					<ArrowUp className="h-4 w-4" />
					</Button>}
				</div>
				<div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
					{ready && configured ? <>{SHORTCUTS.map((shortcut) => <Button key={shortcut.label} type="button" variant="ghost" size="sm" className="h-6 gap-1 rounded-full px-2 text-[11px] text-muted-foreground" disabled={pending}
						onClick={() => void send(shortcut.question)}><Sparkles className="h-3 w-3" aria-hidden />{shortcut.label}</Button>)}
						<span className="ms-auto text-[10px] text-muted-foreground">仅基于当前文稿 · Enter 发送，Shift+Enter 换行</span></>
						: <><span className="text-[11px] text-muted-foreground">{!ready ? '等待转录完成后开始对话。' : '请先选择并配置默认 Agent。'}</span>
							{!configured && <Button type="button" variant="link" size="sm" className="h-6 px-1 text-xs" onClick={() => openSettingsSection('ai')}>配置 AI 助手</Button>}</>}
					{count > CHAT_QUESTION_LIMIT && <span role="alert" className="w-full text-xs text-destructive">问题不能超过 {CHAT_QUESTION_LIMIT} 字，请缩短后发送。</span>}
					{pending && !open && <span role="status" className="text-xs text-muted-foreground">{answeringAgent} 正在回答，可展开查看。</span>}
				</div>
			</form>
		</section>
	)
}
