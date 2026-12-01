import { RefreshCw } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { CloudAsrStorageForm } from './cloud-asr-storage'
import { SettingsGroup } from './shared'
import { useCloudAsrSettings } from './use-cloud-asr-settings'

export function CloudStorageSection() {
	const { settings, busy, error, refresh, saveStorage } = useCloudAsrSettings()
	return <div className="space-y-5">
		<p className="px-1 text-xs leading-relaxed text-muted-foreground">管理云转录使用的临时音频存储。阿里云百炼、火山引擎豆包和较大的腾讯云录音文件可共用这里的私有存储配置。</p>
		<SettingsGroup>
			{settings ? <CloudAsrStorageForm value={settings.storage} disabled={busy} onSave={saveStorage} /> : busy ? <p className="px-4 py-3 text-xs text-muted-foreground">正在读取存储配置…</p> : null}
			{error && <p role="alert" className="px-4 py-3 text-xs text-destructive">{error}</p>}
			<div className="px-4 py-2.5"><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void refresh()}><RefreshCw aria-hidden className="h-3.5 w-3.5" />重新检查存储配置</Button></div>
		</SettingsGroup>
	</div>
}
