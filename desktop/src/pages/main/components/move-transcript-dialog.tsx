import { useEffect, useId, useRef, useState } from 'react'
import { FileText, FolderClosed, Search } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Spinner } from '~/components/ui/spinner'
import { cn } from '~/lib/style'
import type { TranscriptGroup } from '~/lib/transcript-grouping'

interface MoveTranscriptDialogProps {
	open: boolean
	onOpenChange: (open: boolean) => void
	name: string
	groups: TranscriptGroup[]
	currentGroupId: string | null
	onMove: (group: TranscriptGroup | null) => Promise<boolean>
}

/** A fresh picker on every open keeps cancelled selections and errors out of the next move. */
export default function MoveTranscriptDialog(props: MoveTranscriptDialogProps) {
	return props.open ? <MoveTranscriptPicker key={props.name} {...props} /> : null
}

function MoveTranscriptPicker({ onOpenChange, name, groups, currentGroupId, onMove }: MoveTranscriptDialogProps) {
	const [query, setQuery] = useState('')
	const [selected, setSelected] = useState(currentGroupId)
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState('')
	const radioName = useId()
	const pending = useRef(false)
	const mounted = useRef(true)
	const needle = query.trim().toLocaleLowerCase()
	const visible = groups.filter((group) => group.title.toLocaleLowerCase().includes(needle))
	const changed = selected !== currentGroupId
	const target = selected === null ? null : groups.find((group) => group.id === selected)
	const canMove = changed && target !== undefined

	useEffect(() => {
		mounted.current = true
		return () => { mounted.current = false }
	}, [])

	function close(open: boolean) {
		if (!pending.current) onOpenChange(open)
	}

	async function move() {
		if (pending.current || !canMove) return
		pending.current = true
		setSaving(true)
		setError('')
		try {
			const moved = await onMove(target ?? null)
			if (!mounted.current) return
			if (moved) onOpenChange(false)
			else setError('未能移动转录，原分组保持不变。请重试。')
		} catch {
			if (mounted.current) setError('未能移动转录，原分组保持不变。请重试。')
		} finally {
			pending.current = false
			if (mounted.current) setSaving(false)
		}
	}

	function option(group: TranscriptGroup | null) {
		const id = group?.id ?? null
		const title = group?.title ?? '不分组'
		const Icon = group ? FolderClosed : FileText
		return <label key={id ?? 'ungrouped'} className={cn('flex cursor-pointer items-center gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-muted/50', selected === id && 'bg-muted/60', saving && 'cursor-default opacity-60')}>
			<input type="radio" name={radioName} aria-label={title} checked={selected === id} onChange={() => { setSelected(id); setError('') }} className="h-4 w-4 shrink-0 accent-primary" />
			<Icon aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.6} />
			<span className="min-w-0 flex-1 truncate text-sm" title={title}>{title}</span>
			{currentGroupId === id && <span className="shrink-0 text-xs text-muted-foreground">当前分组</span>}
		</label>
	}

	return <Dialog open onOpenChange={close}>
		<DialogContent aria-busy={saving} className={cn('flex w-[calc(100vw-2rem)] max-w-md flex-col gap-4 overflow-hidden rounded-3xl p-6', saving && '[&>button]:pointer-events-none [&>button]:opacity-40')}
			onEscapeKeyDown={(event) => { if (pending.current) event.preventDefault() }}
			onPointerDownOutside={(event) => { if (pending.current) event.preventDefault() }}>
			<DialogHeader className="pr-7">
				<DialogTitle className="flex items-center gap-2"><FolderClosed aria-hidden className="h-5 w-5 text-muted-foreground" />移动到分组</DialogTitle>
				<DialogDescription className="truncate pt-1" title={name}>为“{name}”选择分组。</DialogDescription>
			</DialogHeader>
			<div className="relative">
				<Search aria-hidden className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-muted-foreground" />
				<input aria-label="搜索分组" value={query} disabled={saving} onChange={(event) => setQuery(event.target.value)} placeholder="搜索已有分组"
					className="h-10 w-full select-text rounded-full border border-border bg-transparent pl-10 pr-4 text-sm outline-none focus:border-ring/50 disabled:opacity-60" />
			</div>
			<fieldset aria-label="目标分组" disabled={saving} className="min-h-0 max-h-[40vh] space-y-1 overflow-y-auto rounded-2xl border border-border p-1">
				{option(null)}
				{visible.map(option)}
				{!visible.length && <p className="px-3 py-5 text-center text-sm text-muted-foreground">{needle ? '没有匹配的分组' : '暂无分组，已有合集会自动出现在这里。'}</p>}
			</fieldset>
			{!needle && currentGroupId && !groups.some((group) => group.id !== currentGroupId) && <p className="text-xs text-muted-foreground">暂无其他分组，可选择“不分组”移出当前分组。</p>}
			<p className="text-xs leading-relaxed text-muted-foreground">仅调整最近记录中的归组，保留原始来源和文稿内容。</p>
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			<div className="flex justify-end gap-2 border-t border-border/60 pt-4">
				<Button type="button" variant="outline" className="rounded-full" disabled={saving} onClick={() => close(false)}>取消</Button>
				<Button type="button" className="rounded-full" disabled={saving || !canMove} onClick={() => void move()}>
					{saving && <Spinner className="h-3.5 w-3.5" />}{saving ? '正在移动…' : selected === null && changed ? '移出分组' : '移动'}
				</Button>
			</div>
		</DialogContent>
	</Dialog>
}
