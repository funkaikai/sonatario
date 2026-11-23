import { ChevronRight, FolderClosed, FolderOpen } from 'lucide-react'
import { cn } from '~/lib/style'
import type { RecentCollection } from '../lib/recent-collections'

export default function RecentCollectionHeader({ group, expanded, onToggle }: {
	group: RecentCollection
	expanded: boolean
	onToggle: () => void
}) {
	const Folder = expanded ? FolderOpen : FolderClosed
	return <button type="button" onClick={onToggle} aria-expanded={expanded} title={group.group.title}
		className="flex w-full cursor-pointer items-start gap-2 rounded-xl px-2.5 py-2.5 text-start hover:bg-muted/60">
		<ChevronRight aria-hidden className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
		<Folder aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary/80" strokeWidth={1.6} />
		<span className="min-w-0 flex-1">
			<span className="block truncate text-[13px] font-medium">{group.group.title}</span>
			<span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
				{group.members.length} 篇{group.pending > 0 ? ` · ${group.pending} 篇处理中` : ''}{group.failed > 0 ? ` · ${group.failed} 篇未完成` : ''}
			</span>
		</span>
	</button>
}
