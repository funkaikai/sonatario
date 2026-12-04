import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useEffect, useState } from 'react'
import type { AgentId } from '~/lib/ai/config'

const countLabels = {
	totalTokens: '总量', inputTokens: '输入', outputTokens: '输出', cacheReadTokens: '缓存读取',
	cacheWriteTokens: '缓存写入', reasoningTokens: '推理', candidateOutputTokens: '候选输出',
} as const
type CountKey = keyof typeof countLabels
type UsageCounts = Partial<Record<CountKey, number | null>>

export interface AgentUsageRecord {
	recordedRequests: number
	unreportedRequests: number
	totals: UsageCounts
	latest: { at: number; model?: string | null; counts?: UsageCounts | null; outcome: 'reported' | 'unreported' } | null
}

type UsageByAgent = Partial<Record<AgentId, AgentUsageRecord>>
interface UsageState { records: UsageByAgent; unavailable: boolean; loading: boolean }
const pendingState: UsageState = { records: {}, unavailable: false, loading: true }
const emptyState: UsageState = { ...pendingState, loading: false }

const breakdowns: Record<AgentId, CountKey[]> = {
	dsh: ['cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'],
	claude: ['cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'],
	codex: ['cacheReadTokens', 'reasoningTokens', 'cacheWriteTokens'],
	gemini: ['candidateOutputTokens', 'cacheReadTokens', 'reasoningTokens', 'cacheWriteTokens'],
	opencode: ['cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'],
}
const formatCount = new Intl.NumberFormat('zh-CN').format
const formatCompact = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, useGrouping: false }).format
const formatTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format
const tokenUnits = [[1_000_000_000, 'B'], [1_000_000, 'M'], [1_000, 'K']] as const

function knownCount(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }

export function formatTokenCount(value: number) {
	const unit = tokenUnits.find(([size]) => value >= size)
	if (!unit) return { display: formatCount(value), exact: formatCount(value) }
	const [size, suffix] = unit
	// Keep the unit tied to the exact threshold even just below a larger unit.
	const truncated = Math.floor(value / (size / 100)) / 100
	return { display: `${formatCompact(truncated)}${suffix}`, exact: formatCount(value) }
}

/** null requests no article usage, while undefined reads the whole Sonatario ledger. */
export function useAgentUsage(articleId?: string | null): UsageState {
	const [snapshot, setSnapshot] = useState<{ articleId: typeof articleId; data: UsageState }>()
	useEffect(() => {
		if (articleId === null) return
		let active = true
		let sequence = 0
		let unlisten: UnlistenFn | undefined
		async function read() {
			const request = ++sequence
			try {
				const data = await invoke<UsageByAgent>('read_agent_usage', articleId ? { articleId } : undefined)
				if (active && request === sequence) setSnapshot({ articleId, data: { records: data ?? {}, unavailable: false, loading: false } })
			} catch {
				if (active && request === sequence) setSnapshot((last) => ({ articleId, data: {
					records: last?.articleId === articleId ? last?.data.records ?? {} : {}, unavailable: true, loading: false,
				} }))
			}
		}
		async function start() {
			try {
				const remove = await listen('agent-usage-changed', () => { if (active) void read() })
				if (!active) { remove(); return }
				unlisten = remove
			} catch { /* An initial snapshot is still available without an event listener. */ }
			if (active && sequence === 1) await read()
		}
		void read()
		void start()
		return () => { active = false; unlisten?.() }
	}, [articleId])
	if (articleId === null) return emptyState
	return snapshot && snapshot.articleId === articleId ? snapshot.data : pendingState
}

export function summarizeAgentUsage(records: UsageByAgent) {
	const entries = Object.values(records)
	const sum = entries.reduce((amount, entry) => amount + (knownCount(entry.totals.totalTokens) ? entry.totals.totalTokens : 0), 0)
	const hasTotal = entries.some((entry) => knownCount(entry.totals.totalTokens)) && knownCount(sum)
	return {
		tokens: hasTotal ? formatTokenCount(sum) : undefined,
		recorded: formatCount(entries.reduce((amount, entry) => amount + entry.recordedRequests, 0)),
		unreported: entries.reduce((amount, entry) => amount + entry.unreportedRequests, 0),
		partial: entries.some((entry) => (entry.recordedRequests > 0 && !knownCount(entry.totals.totalTokens)) || entry.unreportedRequests > 0),
	}
}

function CountList({ agent, counts }: { agent: AgentId; counts: UsageCounts }) {
	const keys: CountKey[] = ['totalTokens', 'inputTokens', 'outputTokens', ...breakdowns[agent]]
	const entries = keys.flatMap((key) => {
		const value = counts[key]
		if (key === 'candidateOutputTokens' && value === counts.outputTokens) return []
		const label = agent === 'gemini' && key === 'reasoningTokens' ? '思考' : countLabels[key]
		return knownCount(value) ? [{ key, label, ...formatTokenCount(value) }] : []
	})
	if (!entries.length) return <p className="text-muted-foreground">未报告用量</p>
	return <dl className="flex flex-wrap gap-x-4 gap-y-1">
		{entries.map(({ key, label, display, exact }) => <div key={key} className="inline-flex items-baseline gap-1.5">
			<dt className="text-muted-foreground">{label}</dt>
			<dd title={display === exact ? undefined : `${exact} tokens`} className="tabular-nums">{display}</dd>
		</div>)}
	</dl>
}

function usageTime(value: number) {
	if (!knownCount(value)) return undefined
	const date = new Date(value)
	if (!Number.isFinite(date.valueOf())) return undefined
	return { iso: date.toISOString(), display: formatTime(date) }
}

export function AgentUsagePanel({ agent, name, state, unavailableMessage = true }: { agent: AgentId; name: string; state: UsageState; unavailableMessage?: boolean }) {
	const record = state.records[agent]
	const latest = record?.latest
	const time = latest ? usageTime(latest.at) : undefined
	return <section aria-label={`${name}用量`} className="space-y-2 rounded-lg border border-border/60 p-3 text-xs">
		<h3 className="text-sm font-medium">{name}</h3>
		{state.unavailable && unavailableMessage && <p role="status" className="text-muted-foreground">暂时无法读取最新用量。</p>}
		{record ? <>
			<div className="space-y-1">
				<p className="font-medium">最近一次</p>
				{(time || latest?.model) && <p className="flex flex-wrap gap-x-2 break-all text-muted-foreground">
					{time && <time dateTime={time.iso}>{time.display}</time>}
					{latest?.model && <span>{latest.model}</span>}
				</p>}
				{latest?.outcome === 'reported' && latest.counts ? <CountList agent={agent} counts={latest.counts} />
					: <p className="text-muted-foreground">{latest ? '此请求未报告用量' : '暂无请求'}</p>}
			</div>
			<div className="space-y-1 border-t border-border/45 pt-2">
				<p className="font-medium">累计已报告用量</p>
				<CountList agent={agent} counts={record.totals} />
				<p className="text-muted-foreground">{formatCount(record.recordedRequests)} 次有用量记录{record.unreportedRequests > 0 && <> · {formatCount(record.unreportedRequests)} 次未报告</>}</p>
			</div>
		</> : !state.unavailable && <p className="text-muted-foreground">{state.loading ? '正在读取…' : '暂无 Sonatario 用量记录'}</p>}
	</section>
}
