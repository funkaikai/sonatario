import { ArrowLeft } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { useId, useState } from 'react'
import { AgentUsagePanel, summarizeAgentUsage, useAgentUsage } from '~/components/agent-usage'
import { AGENTS, isAgentId, type AgentId } from '~/lib/ai/config'

export default function UsageOverview({ onBack }: { onBack: () => void }) {
	const state = useAgentUsage()
	const [selection, setSelection] = useState<AgentId | 'all'>('all')
	const filterId = useId()
	const summary = summarizeAgentUsage(state.records)
	const visible = AGENTS.filter(({ id }) => selection === 'all' || selection === id)
	return <section aria-label="Token 用量" className="h-full min-h-0 overflow-y-auto px-5 py-8 sm:px-8">
		<div className="mx-auto max-w-4xl space-y-5">
			<header className="space-y-1">
				<div className="flex items-center gap-2">
					<Button type="button" size="sm" variant="ghost" onClick={onBack}>
						<ArrowLeft aria-hidden="true" className="h-4 w-4 rtl:rotate-180" />返回
					</Button>
					<h1 className="text-2xl font-semibold">Token 用量</h1>
				</div>
				<p className="text-sm text-muted-foreground">Sonatario 在本机发起的 CLI Agent 请求。</p>
			</header>
			<section aria-label="总览" className="grid grid-cols-2 gap-3 rounded-xl border border-border/60 px-4 py-4 sm:grid-cols-3">
				<div><p className="text-xs text-muted-foreground">累计已报告</p><p className="mt-1 text-xl font-semibold tabular-nums" title={summary.tokens && `${summary.tokens.exact} tokens`}>{summary.tokens?.display ?? '—'}{summary.tokens && <span className="ms-1 text-xs font-normal text-muted-foreground">tokens</span>}</p></div>
				<div><p className="text-xs text-muted-foreground">已报告请求</p><p className="mt-1 text-xl font-semibold tabular-nums">{state.loading || state.unavailable ? '—' : summary.recorded}</p></div>
				<div><p className="text-xs text-muted-foreground">未报告请求</p><p className="mt-1 text-xl font-semibold tabular-nums">{state.loading || state.unavailable ? '—' : summary.unreported.toLocaleString('zh-CN')}</p></div>
				{summary.partial && <p className="col-span-full text-xs text-muted-foreground">部分请求或 Agent 没有提供完整的总量。</p>}
			</section>
			{state.unavailable && <p role="status" className="text-sm text-muted-foreground">暂时无法读取最新用量。</p>}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-base font-medium">按 Agent 查看</h2>
				<div className="flex items-center gap-2">
					<label htmlFor={filterId} className="text-xs text-muted-foreground">Agent</label>
					<select id={filterId} value={selection} className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
						onChange={(event) => setSelection(isAgentId(event.target.value) ? event.target.value : 'all')}>
						<option value="all">全部</option>
						{AGENTS.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
					</select>
				</div>
			</div>
			<div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3">
				{visible.map(({ id, name }) => <AgentUsagePanel key={id} agent={id} name={name} state={state} unavailableMessage={false} />)}
			</div>
		</div>
	</section>
}
