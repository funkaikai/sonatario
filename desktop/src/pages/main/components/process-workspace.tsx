import { PanelRight } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '~/components/ui/dialog'
import { Button } from '~/components/ui/button'
import { deriveProcessFlow } from '../lib/process-flow'
import { useSession } from '../session'
import ProcessFlowPanel from './process-flow-panel'
import { ArticleTaskBoard, type ArticleTaskId } from './article-task-board'
import { useOptionalNotebook } from '~/providers/notebook'
import { useOptionalPersonalWorkspace } from '~/providers/personal-workspace'

const WIDE_LAYOUT = '(min-width: 1180px)'

function useWideLayout() {
	const [wide, setWide] = useState(() => window.matchMedia?.(WIDE_LAYOUT).matches ?? true)
	useEffect(() => {
		const query = window.matchMedia?.(WIDE_LAYOUT)
		if (!query) return
		const update = () => setWide(query.matches)
		update()
		query.addEventListener('change', update)
		return () => query.removeEventListener('change', update)
	}, [])
	return wide
}

/** Keep the reader usable at narrow widths; the same live graph opens as a drawer. */
export default function ProcessWorkspace({ children, renderLayout }: {
	children: ReactNode
	renderLayout: (content: ReactNode, headerActions: ReactNode) => ReactNode
}) {
	const session = useSession()
	const flow = deriveProcessFlow(session)
	const selected = session.queue?.selectedJob
	const article = selected && flow.id === `job:${selected.id}` ? selected : null
	const notebook = useOptionalNotebook()
	const personal = useOptionalPersonalWorkspace()
	const hasTask = !personal?.section && !notebook?.open && flow.id !== 'idle' && flow.steps.some((step) => step.status !== 'pending')
	const wide = useWideLayout()
	const [collapsed, setCollapsed] = useState(false)
	const [drawerOpen, setDrawerOpen] = useState(false)
	const [expandedTask, setExpandedTask] = useState<ArticleTaskId>()
	const docked = hasTask && wide && !collapsed
	const expanded = docked || (!wide && drawerOpen)
	useEffect(() => { if (wide) setDrawerOpen(false) }, [wide])
	useEffect(() => {
		if (!hasTask) { setCollapsed(false); setDrawerOpen(false) }
	}, [hasTask])
	const articleId = hasTask && !personal?.usageOpen ? article?.id : undefined
	useEffect(() => setExpandedTask(undefined), [articleId])
	useEffect(() => {
		if (!articleId) return
		const openSync = (event: Event) => {
			if ((event as CustomEvent<{ jobId?: string }>).detail?.jobId !== articleId) return
			setExpandedTask('cloud-sync')
			setCollapsed(false)
			if (!wide) setDrawerOpen(true)
		}
		window.addEventListener('sonatario:show-cloud-sync', openSync)
		return () => window.removeEventListener('sonatario:show-cloud-sync', openSync)
	}, [articleId, wide])
	const panelName = article ? '本篇任务' : '处理流程'
	const label = `${expanded ? '收起' : '展开'}${panelName}`
	const toggle = hasTask ? <Button
		type="button" variant="outline" size="icon"
		className="h-9 w-9 rounded-full border-border/65 bg-background text-muted-foreground shadow-sm hover:text-foreground"
		aria-label={label} title={label} aria-expanded={expanded} aria-pressed={expanded}
		aria-controls={wide ? 'process-flow-sidebar' : 'process-flow-drawer'}
		onClick={() => wide ? setCollapsed((value) => !value) : setDrawerOpen((value) => !value)}>
		<PanelRight strokeWidth={1.6} aria-hidden="true" />
	</Button> : null

	const panel = article ? <ArticleTaskBoard key={article.id} job={article} flow={flow} expanded={expandedTask}
		onToggle={(id) => setExpandedTask((previous) => previous === id ? undefined : id)} /> : <ProcessFlowPanel flow={flow} />
	const content = <div className="flex h-full min-h-0 min-w-0" style={{ direction: 'ltr' }}>
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
		{docked && <aside id="process-flow-sidebar" aria-label="任务进度" className="h-full w-[280px] shrink-0 border-l border-border/65">
			{panel}
		</aside>}
		<Dialog open={hasTask && !wide && drawerOpen} onOpenChange={setDrawerOpen}>
			<DialogContent id="process-flow-drawer" className="start-auto end-3 top-3 flex h-[calc(100dvh-1.5rem)] max-h-none w-[300px] max-w-[calc(100vw-1.5rem)] translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-xl p-0 rtl:translate-x-0">
				<DialogTitle className="sr-only">{article ? '本篇任务' : '任务处理流程'}</DialogTitle>
				<DialogDescription className="sr-only">查看当前任务各步骤的进度，按 Escape 关闭。</DialogDescription>
				{panel}
			</DialogContent>
		</Dialog>
	</div>
	return renderLayout(content, toggle)
}
