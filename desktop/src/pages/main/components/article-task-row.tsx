import { ChevronDown, type LucideIcon } from 'lucide-react'
import { useId, type ReactNode } from 'react'

type Tone = 'neutral' | 'active' | 'success' | 'warning' | 'error'
const statusColor: Record<Tone, string> = {
	neutral: 'text-muted-foreground',
	active: 'text-primary',
	success: 'text-success',
	warning: 'text-amber-700 dark:text-amber-400',
	error: 'text-destructive',
}

export function ArticleTaskRow({ label, status, tone = 'neutral', icon: Icon, expanded, onToggle, children }: {
	label: string
	status: string
	tone?: Tone
	icon: LucideIcon
	expanded: boolean
	onToggle: () => void
	children: ReactNode
}) {
	const id = useId()
	return <article className="min-w-0 rounded-xl border border-border/70">
		<button type="button" aria-label={`${label} ${status}`} aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={onToggle}
			className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-start text-xs hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
			<Icon size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
			<span className="min-w-0 flex-1 font-medium">{label}</span>
			<span className={`max-w-[52%] break-words text-end text-[11px] ${statusColor[tone]}`}>{status}</span>
			<ChevronDown size={13} aria-hidden="true" className={`shrink-0 text-muted-foreground ${expanded ? 'rotate-180' : ''}`} />
		</button>
		{expanded && <div id={id} className="min-w-0 select-text break-words border-t border-border/55 px-3 py-3 text-xs leading-relaxed">{children}</div>}
	</article>
}
