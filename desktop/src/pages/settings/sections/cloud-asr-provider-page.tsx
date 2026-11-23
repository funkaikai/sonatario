import { HardDrive, RefreshCw } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { CloudProviderMark } from '~/components/cloud-provider-marks'
import { CLOUD_PROVIDER_LABELS, DEFAULT_CLOUD_CONFIGS, type CloudProvider } from '~/lib/cloud-asr'
import { CloudAsrProviderForm } from './cloud-asr-provider'
import { ActionRow, SettingsGroup } from './shared'
import { useCloudAsrSettings } from './use-cloud-asr-settings'

export function CloudAsrProviderPage({ provider, onOpenStorage }: { provider: CloudProvider; onOpenStorage: () => void }) {
	const { settings, busy, error, refresh, saveProvider } = useCloudAsrSettings()
	return <div className="space-y-5">
		<div className="flex items-center gap-3 px-1">
			<CloudProviderMark provider={provider} className="h-7 w-7 shrink-0" />
			<div className="text-sm text-muted-foreground">{CLOUD_PROVIDER_LABELS[provider]} · 文件转录</div>
		</div>
		<SettingsGroup>
			{settings ? <CloudAsrProviderForm value={settings.providers.find((entry) => entry.config.provider === provider) ?? { config: DEFAULT_CLOUD_CONFIGS[provider], hasCredentials: false }}
				disabled={busy} onSave={saveProvider} /> : busy ? <p className="px-4 py-3 text-xs text-muted-foreground">正在读取配置…</p> : null}
			{error && <div className="space-y-2 px-4 py-3">
				<p role="alert" className="text-xs text-destructive">{error}</p>
				{!settings && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void refresh()}><RefreshCw className="h-3.5 w-3.5" />重新检查</Button>}
			</div>}
		</SettingsGroup>
		{provider !== 'iflytek' && <SettingsGroup>
			<ActionRow label="音频对象存储" description={provider === 'tencent' ? '较大的录音文件需要配置 OSS 或 TOS。' : '配置转录所需的 OSS 或 TOS 临时音频存储。'}
				icon={<HardDrive className="h-4 w-4" />} onClick={onOpenStorage} activateOnClick />
		</SettingsGroup>}
	</div>
}
