import * as dialog from '@tauri-apps/plugin-dialog'
import { Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { describeAutoExport } from './auto-export'
import { CloudAsrSection } from './cloud-asr'
import type { CloudProvider } from '~/lib/cloud-asr'
import { usesCloud } from '~/lib/transcription-source'
import { cloudConcurrency } from '~/lib/transcription-concurrency'
import LanguageInput from '~/components/language-input'
import { Button } from '~/components/ui/button'
import { Switch } from '~/components/ui/switch'
import { deleteAllTranscripts, listTranscripts, notifyTranscriptsChanged, TRANSCRIPTS_CHANGED_EVENT } from '~/lib/transcripts-store'
import { ActionRow, SettingsGroup, SettingsRow, type SettingsViewModel } from './shared'

/** Bulk cleanup for the projects folder: one row, one confirmation, everything Sonatario saved goes. */
function DeleteAllProjectsRow({ projectsPath }: { projectsPath: string | null }) {
	const [count, setCount] = useState<number | null>(null)
	const [deleting, setDeleting] = useState(false)

	const refresh = useCallback(() => {
		void listTranscripts(projectsPath).then((entries) => setCount(entries.length))
	}, [projectsPath])

	useEffect(() => {
		refresh()
		// Saves and single-row deletes happen in the main window; both announce themselves.
		window.addEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
		return () => window.removeEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
	}, [refresh])

	async function deleteAll() {
		if (!count) return
		const confirmed = await dialog.ask(m.deleteAllProjectsBody({ count: String(count) }), { title: m.deleteAllProjects(), kind: 'warning' })
		if (!confirmed) return
		setDeleting(true)
		try {
			const { deleted, failed } = await deleteAllTranscripts(projectsPath)
			// The sidebar in the main window is listening — it drops the rows as soon as this fires.
			notifyTranscriptsChanged()
			refresh()
			toast.success(m.deleteAllProjectsDone({ count: String(deleted) }))
			if (failed) toast.error(m.deleteAllProjectsFailed({ count: String(failed) }))
		} finally {
			setDeleting(false)
		}
	}

	return (
		<ActionRow
			label={m.deleteAllProjects()}
			description={count ? m.deleteAllProjectsInfo({ count: String(count) }) : m.noProjectsYet()}
			icon={<Trash2 className="h-4 w-4" />}
			onClick={() => void deleteAll()}
			disabled={deleting || !count}
			destructive
			activateOnClick
		/>
	)
}

export function TranscriptionSection({ vm, onOpenAutoExport, onOpenProvider }: {
	vm: SettingsViewModel
	onOpenAutoExport: () => void
	onOpenProvider: (provider: CloudProvider) => void
}) {
	const projectsPath = vm.preference.projectsPath ?? vm.defaultProjectsPath
	const autoExport = vm.preference.autoExport

	return (
		<div className="space-y-6">
			<CloudAsrSection onOpenProvider={onOpenProvider} />
			<SettingsGroup>
				<SettingsRow label="云端同时转录任务数" description="本地模型依次执行，云端任务可同时处理；超过上限的任务会排队。">
					<select aria-label="云端同时转录任务数" value={cloudConcurrency(vm.preference.cloudConcurrency)}
						onChange={(event) => vm.preference.setCloudConcurrency?.(Number(event.target.value))}
						className="h-9 rounded-lg border border-border bg-background px-3 text-sm">
						{[1, 2, 3, 4, 5, 6, 7, 8].map((count) => <option key={count} value={count}>{count} 个任务</option>)}
					</select>
				</SettingsRow>
				{/* LanguageInput lives outside this page; reflow it into a settings row. */}
				{usesCloud(vm.preference) ? <SettingsRow label="云端识别语言" description="语种由所选云端模型控制；下方本地语音选项不会传给云服务。" /> : <div className="[&>div]:flex [&>div]:min-h-[52px] [&>div]:items-center [&>div]:justify-between [&>div]:gap-4 [&>div]:space-y-0 [&>div]:px-4 [&>div]:py-2.5 [&_label]:text-sm [&_label]:font-normal [&_button]:h-9 [&_button]:w-52 [&_button]:rounded-lg"><LanguageInput /></div>}
				<SettingsRow label={m.autoExport()} description={autoExport.enabled ? describeAutoExport(autoExport) : m.autoExportInfo()}>
					<div className="flex items-center gap-3">
						<Button variant="outline" size="sm" className="rounded-lg" onClick={onOpenAutoExport}>
							{m.autoExportChange()}
						</Button>
						<Switch checked={autoExport.enabled} onCheckedChange={(enabled) => vm.preference.setAutoExport({ ...autoExport, enabled })} />
					</div>
				</SettingsRow>
				<SettingsRow label={m.playSoundOnFinish()}>
					<Switch checked={vm.preference.soundOnFinish} onCheckedChange={vm.preference.setSoundOnFinish} />
				</SettingsRow>
				<SettingsRow label={m.focusWindowOnFinish()}>
					<Switch checked={vm.preference.focusOnFinish} onCheckedChange={vm.preference.setFocusOnFinish} />
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup title={m.projectsFolder()}>
				<SettingsRow
					label={
						<span title={projectsPath} className="block truncate font-mono text-xs text-muted-foreground">
							{projectsPath}
						</span>
					}>
					{vm.preference.projectsPath && (
						<Button variant="ghost" size="sm" onMouseDown={vm.resetProjectsPath}>
							{m.resetToDefault()}
						</Button>
					)}
					<Button variant="outline" size="sm" onMouseDown={vm.changeProjectsPath}>
						{m.changeProjectsFolder()}
					</Button>
				</SettingsRow>
				<DeleteAllProjectsRow projectsPath={vm.preference.projectsPath} />
			</SettingsGroup>
		</div>
	)
}
