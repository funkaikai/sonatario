import { ChartNoAxesColumnIncreasing } from 'lucide-react'
import { AgentUsagePanel, summarizeAgentUsage, useAgentUsage } from '~/components/agent-usage'
import { Button } from '~/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { AGENTS } from '~/lib/ai/config'

export default function ArticleAgentUsage({ articleId }: { articleId?: string }) {
	const state = useAgentUsage(articleId || null)
	const summary = summarizeAgentUsage(state.records)
	const entries = AGENTS.filter(({ id }) => state.records[id])
	const total = summary.tokens === undefined ? '' : `${summary.partial ? '已报告 ' : ''}${summary.tokens.display} tokens`
	return <Popover>
		<PopoverTrigger asChild>
			<Button type="button" variant="ghost" size="sm" aria-label={total ? `本篇用量 ${total}` : '本篇用量'} title={summary.tokens && `${summary.tokens.exact} tokens`}
				className="ms-auto h-7 shrink-0 gap-1.5 rounded-full border border-border/50 bg-muted/40 px-2.5 text-xs font-normal text-foreground/75 hover:bg-muted data-[state=open]:bg-muted">
				<ChartNoAxesColumnIncreasing aria-hidden className="h-3.5 w-3.5" />本篇用量
				{total && <span className="tabular-nums text-muted-foreground">{total}</span>}
			</Button>
		</PopoverTrigger>
		<PopoverContent align="end" aria-label="本篇 Token 用量" className="max-h-[70dvh] w-[390px] max-w-[calc(100vw-2rem)] space-y-3 overflow-y-auto rounded-2xl p-5">
			<h3 className="text-sm font-semibold">本篇 Token 用量</h3>
			{state.unavailable && <p role="status" className="text-xs text-muted-foreground">暂时无法读取最新用量。</p>}
			{entries.length ? <>
				<p className="text-xs text-muted-foreground">{summary.recorded} 次有用量记录{summary.unreported > 0 && <> · {summary.unreported.toLocaleString('zh-CN')} 次未报告</>}</p>
				{entries.map(({ id, name }) => <AgentUsagePanel key={id} agent={id} name={name} state={state} unavailableMessage={false} />)}
			</> : !state.unavailable && <p className="text-xs text-muted-foreground">{state.loading ? '正在读取…' : '本篇暂无 Agent 用量记录。'}</p>}
		</PopoverContent>
	</Popover>
}
