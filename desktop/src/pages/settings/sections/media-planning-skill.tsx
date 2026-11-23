import { open } from '@tauri-apps/plugin-dialog'
import { FileText, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import {
	importMediaPlanningSkill, mediaPlanningSkillStatus, resetMediaPlanningSkill,
	type MediaPlanningSkillStatus,
} from '~/lib/media-planning-skill'
import { SettingsGroup, SettingsNote } from './shared'

type Operation = 'read' | 'import' | 'reset'
const errors: Record<Operation, string> = {
	read: '无法读取媒体任务规则，请刷新状态后重试。',
	import: '未能导入规则。请以默认 SKILL.md 为模板，保留模板中的 name、description 和 metadata.version，文件不超过 64 KB。',
	reset: '未能恢复默认规则，请重试。',
}

export function MediaPlanningSkillSettings() {
	const [status, setStatus] = useState<MediaPlanningSkillStatus | null>(null)
	const [busy, setBusy] = useState<Operation | null>('read')
	const [error, setError] = useState('')
	const [message, setMessage] = useState('')
	const active = useRef(false)
	const pending = useRef(false)
	const generation = useRef(0)

	async function run(operation: Operation) {
		if (!active.current || pending.current) return
		pending.current = true
		const request = ++generation.current
		const current = () => active.current && generation.current === request
		setBusy(operation); setError(''); setMessage('')
		try {
			let next: MediaPlanningSkillStatus
			if (operation === 'import') {
				const path = await open({ title: '选择媒体任务规划 SKILL.md', multiple: false, directory: false,
					filters: [{ name: 'Markdown Skill', extensions: ['md'] }] })
				if (!current() || !path || typeof path !== 'string') return
				next = await importMediaPlanningSkill(path)
			} else next = await (operation === 'reset' ? resetMediaPlanningSkill() : mediaPlanningSkillStatus())
			if (!current()) return
			setStatus(next)
			if (operation !== 'read') setMessage(operation === 'import' ? '本地规则已导入，新提交的任务将使用此版本。' : '已恢复软件默认规则。')
		} catch {
			// File content and native diagnostics are not suitable for settings error messages.
			if (current()) setError(errors[operation])
		} finally {
			if (current()) { pending.current = false; setBusy(null) }
		}
	}

	useEffect(() => {
		active.current = true
		void run('read')
		return () => { active.current = false; pending.current = false; generation.current += 1 }
	}, [])

	return <SettingsGroup title="媒体任务规划 Skill" description="由 CLI Agent 理解转录要求，选择要处理的视频与分集。">
		<div aria-busy={busy !== null} className="space-y-3 px-4 py-4">
			<div className="flex items-start justify-between gap-3">
				<div className="flex min-w-0 items-start gap-2.5">
					<FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
					<div className="min-w-0 space-y-1">
						<p role="status" className="text-sm">{status ? status.source === 'custom' ? '已导入本地规则' : '使用软件默认规则' : busy === 'read' ? '正在读取规则…' : '规则暂不可用'}</p>
						{status && <p className="text-xs text-muted-foreground">版本 {status.version} · 指纹 {status.sha256.slice(0, 12)}</p>}
					</div>
				</div>
				<Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" disabled={busy !== null} onClick={() => void run('read')}><RefreshCw className="h-3 w-3" />刷新状态</Button>
			</div>
			{status && <div className="space-y-1 rounded-lg bg-muted/40 px-3 py-2">
				<p className="text-xs text-muted-foreground">Sonatario 专用规则文件</p>
				<p className="select-text break-all font-mono text-[11px] leading-relaxed">{status.path}</p>
			</div>}
			<div className="flex flex-wrap gap-2">
				<Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void run('import')}>{busy === 'import' ? '正在导入…' : '选择本地 Skill'}</Button>
				<Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void run('reset')}>{busy === 'reset' ? '正在恢复…' : '恢复默认规则'}</Button>
			</div>
			{message && <p className="text-xs text-emerald-700 dark:text-emerald-400">{message}</p>}
			{error && <p role="alert" className="text-xs leading-relaxed text-destructive">{error}</p>}
		</div>
		<SettingsNote>规则由 Sonatario 在本机维护，不依赖全局 Skill 仓库。导入时会复制到 Sonatario 专用目录，只使用 SKILL.md，不加载附带脚本。</SettingsNote>
		<SettingsNote>更换规则只影响新提交的任务；进行中的任务使用提交时的固定版本，并记录规则版本与指纹。</SettingsNote>
	</SettingsGroup>
}
