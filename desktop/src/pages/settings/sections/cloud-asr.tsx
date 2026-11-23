import { RefreshCw } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { CloudProviderMark } from '~/components/cloud-provider-marks'
import {
	CLOUD_PROVIDERS, CLOUD_PROVIDER_LABELS, useCloudTranscriptionSelection,
	type CloudProvider, type TranscriptionService,
} from '~/lib/cloud-asr'
import { CloudAsrRecovery } from './cloud-asr-recovery'
import { SettingsGroup, SettingsNote, SettingsRow } from './shared'
import { useCloudAsrSettings } from './use-cloud-asr-settings'

export function CloudAsrSection({ onOpenProvider }: { onOpenProvider: (provider: CloudProvider) => void }) {
	const [service, setService] = useCloudTranscriptionSelection()
	const { settings, busy, error, refresh } = useCloudAsrSettings()
	return (
		<div className="space-y-5">
			<SettingsGroup title="文件转录服务">
				<SettingsRow label="文件转录引擎" description="下次新建文件转录任务时生效。" clampDescription={false}>
					<Select value={service} onValueChange={(value: TranscriptionService) => setService(value)}>
						<SelectTrigger aria-label="文件转录引擎" className="w-44"><SelectValue /></SelectTrigger>
						<SelectContent>
							<SelectItem value="local">本地模型</SelectItem>
							{CLOUD_PROVIDERS.map((provider) => <SelectItem key={provider} value={provider}>{CLOUD_PROVIDER_LABELS[provider]}</SelectItem>)}
						</SelectContent>
					</Select>
				</SettingsRow>
				<SettingsNote>文件转录完成后统一返回正文。使用云转录时，音频会上传到所选厂商，并按其规则计费。</SettingsNote>
			</SettingsGroup>
			<SettingsGroup title={<span className="flex items-center justify-between gap-3">
				<span>云转录服务</span>
				<Button type="button" size="sm" variant="ghost" className="h-7 gap-1.5 px-1 text-xs font-normal text-muted-foreground" disabled={busy} onClick={() => void refresh()}>
					<RefreshCw aria-hidden className="h-3.5 w-3.5" />重新检查
				</Button>
			</span>} className="divide-y-0 py-1">
				<div aria-busy={busy}>
					{CLOUD_PROVIDERS.map((provider) => {
						const configured = settings?.providers.find((entry) => entry.config.provider === provider)?.hasCredentials
						return <div key={provider} className="flex min-h-[76px] items-center gap-3 px-4 py-3">
							<CloudProviderMark provider={provider} className="h-5 w-5 shrink-0" />
							<div className="min-w-0 flex-1">
								<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
									<span>{CLOUD_PROVIDER_LABELS[provider]}</span>
									{service === provider && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">当前使用</span>}
								</div>
								<p className="mt-1 text-xs text-muted-foreground" role="status" aria-label={`${CLOUD_PROVIDER_LABELS[provider]}配置状态`}>
									{settings ? configured ? '已配置 · 未验证连接' : '需要设置' : busy ? '正在读取配置…' : '暂时无法读取'}
								</p>
							</div>
							<Button type="button" size="sm" variant="secondary" className="h-8 shrink-0 rounded-full px-4 text-xs font-normal" disabled={busy || !settings}
								aria-label={`配置${CLOUD_PROVIDER_LABELS[provider]}`} onClick={() => onOpenProvider(provider)}>
								{configured ? '管理' : '设置'}
							</Button>
						</div>
					})}
					{error && <p role="alert" className="px-4 pb-3 text-xs text-destructive">{error}</p>}
				</div>
			</SettingsGroup>
			<SettingsGroup><CloudAsrRecovery /></SettingsGroup>
		</div>
	)
}
