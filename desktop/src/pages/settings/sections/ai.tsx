import { ChevronRight } from 'lucide-react'
import { m } from '~/paraglide/messages.js'
import type { AiSettings } from '~/lib/ai'
import NumberField from '~/components/number-field'
import { Button } from '~/components/ui/button'
import { Switch } from '~/components/ui/switch'
import { AgentConnections } from './agent-connections'
import { MediaPlanningSkillSettings } from './media-planning-skill'
import { ActionRow, SettingsGroup, SettingsRow, type SettingsViewModel } from './shared'

export type AiTaskId = keyof AiSettings['tasks']

/** Preset labels are shared with the prompt editor. */
export function presetLabel(preset: string) {
	const labels: Record<string, () => string> = {
		summary: m.presetSummary,
		'meeting-notes': m.presetMeetingNotes,
		tldr: m.presetTldr,
		translate: m.presetTranslate,
		article: m.presetArticle,
		punctuation: m.presetPunctuation,
		formal: m.presetFormal,
		casual: m.presetCasual,
	}
	return labels[preset]?.() ?? m.presetCustom()
}

export function AiSection({ vm, onOpenPrompt }: {
	vm: SettingsViewModel
	onOpenPrompt: (task: AiTaskId) => void
}) {
	const { ai, setAi } = vm.preference
	const { connection, tasks } = ai
	const setTask = <T extends AiTaskId>(task: T, patch: Partial<AiSettings['tasks'][T]>) =>
		setAi({ ...ai, tasks: { ...tasks, [task]: { ...tasks[task], ...patch } } })

	return (
		<div className="space-y-6">
			<AgentConnections connection={connection} onChange={(connection) => setAi({ ...ai, connection })} />
			<MediaPlanningSkillSettings />

			<SettingsGroup title="转录校对与阅读稿" description="配置默认 CLI Agent 后，新转录自动执行内置轻度校对；未配置时直接展示原始转录。">
				<SettingsRow label="内置规则 · 轻度整理" description="修正明确错字、标点和断句，按语义分段，保留观点、例子、语气和顺序。原始转录可随时对照。" clampDescription={false} />
				<SettingsRow label="随软件内置" description="不需要安装外部 Skill。校对只发送转录文本；CLI 可能使用远端服务。稍后配置 Agent 不会自动整理之前的文稿，可手动生成阅读稿。" clampDescription={false} />
			</SettingsGroup>

				<SettingsGroup title="AI 文本任务" description="配置后，默认 CLI Agent 供意图判断、链接解析、摘要和听写整理共用。任务开关与提示词独立保存。">
				<SettingsRow label={m.aiSummaryTask()} description={presetLabel(tasks.summary.preset)}>
					<Button variant="outline" size="sm" className="rounded-lg" onClick={() => onOpenPrompt('summary')}>
						{m.aiEditPrompt()}
					</Button>
					<Switch checked={tasks.summary.enabled} onCheckedChange={(enabled) => setTask('summary', { enabled })} />
				</SettingsRow>
				{tasks.summary.enabled && (
					<SettingsRow label={m.autoSummarizeOnFinish()} description={m.autoSummarizeOnFinishInfo()}>
						<Switch checked={tasks.summary.autoOnFinish} onCheckedChange={(autoOnFinish) => setTask('summary', { autoOnFinish })} />
					</SettingsRow>
				)}
				<SettingsRow label={m.aiDictationTask()} description={presetLabel(tasks.dictation.preset)}>
					<Button variant="outline" size="sm" className="rounded-lg" onClick={() => onOpenPrompt('dictation')}>
						{m.aiEditPrompt()}
					</Button>
					<Switch checked={tasks.dictation.enabled} onCheckedChange={(enabled) => setTask('dictation', { enabled })} />
				</SettingsRow>
				<SettingsRow label="文本分块预算" description="应用按此预算拆分长文本；它不代表 CLI 或模型的实际上下文大小。" clampDescription={false}>
					<NumberField
						aria-label="文本分块预算"
						value={connection.contextTokens}
						min={4096}
						max={1_048_576}
						step={4096}
						onChange={(contextTokens) => setAi({ ...ai, connection: { ...connection, contextTokens } })}
					/>
				</SettingsRow>
			</SettingsGroup>
		</div>
	)
}

export function AiTaskLink({ label, enabled, onClick }: { label: string; enabled: boolean; onClick: () => void }) {
	return (
		<ActionRow
			label={label}
			description={enabled ? m.on() : m.off()}
			icon={<ChevronRight className="h-4 w-4 rtl:rotate-180" />}
			onClick={onClick}
			activateOnClick
		/>
	)
}
