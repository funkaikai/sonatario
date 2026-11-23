import { useEffect, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import type { CloudStorageConfig, CloudStorageSecrets, CloudStorageUpdate, CloudStorageView } from '~/lib/cloud-asr'

const DEFAULT_STORAGE: CloudStorageConfig = {
	kind: 'oss', region: 'cn-hangzhou', endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', bucket: '', prefix: 'vibe-cloud-asr/',
}

export function CloudAsrStorageForm({ value, disabled, onSave }: {
	value: CloudStorageView
	disabled: boolean
	onSave: (update: CloudStorageUpdate) => Promise<boolean>
}) {
	const [config, setConfig] = useState(value.config ?? DEFAULT_STORAGE)
	const [secrets, setSecrets] = useState<CloudStorageSecrets>({})
	const [confirmation, setConfirmation] = useState<'credentials' | 'token' | 'remove' | null>(null)
	const [saved, setSaved] = useState(false)
	const serialized = JSON.stringify(value.config)
	useEffect(() => { setConfig(JSON.parse(serialized) ?? DEFAULT_STORAGE); setSaved(false) }, [serialized])
	const edit = (key: keyof CloudStorageConfig, next: string) => {
		setConfig((previous) => ({ ...previous, [key]: next })); setSaved(false); setConfirmation(null)
	}
	async function save(action: 'save' | 'credentials' | 'token' | 'remove' = 'save') {
		if (disabled) return
		const next = Object.fromEntries(Object.entries(config).map(([key, val]) => [key, val.trim()])) as unknown as CloudStorageConfig
		if (await onSave({
			config: action === 'remove' ? null : action === 'save' ? next : value.config,
			secrets: action === 'save' ? secrets : {},
			clearCredentials: action === 'credentials', clearSecurityToken: action === 'token',
		})) {
			setSecrets({}); setConfirmation(null); setSaved(action === 'save')
		}
	}
	return (
		<div className="space-y-3 p-4" aria-label="临时对象存储配置">
			<div className="flex items-center justify-between gap-3">
				<h4 className="text-sm font-medium">临时音频对象存储</h4>
				<span className="text-xs text-muted-foreground">{value.config && value.hasCredentials ? '凭据已保存 · 未验证连接' : '尚未完成配置'}</span>
			</div>
			<p className="text-xs text-muted-foreground">阿里云百炼、火山引擎，以及较大的腾讯云转录文件需要可读取的音频地址。使用你自己的 OSS 或 TOS 私有桶上传临时音频，并生成有时效的签名地址。</p>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="space-y-1">
					<label className="text-xs" htmlFor="cloud-storage-kind">存储服务</label>
					<Select value={config.kind} disabled={disabled} onValueChange={(kind: 'oss' | 'tos') => {
						setConfig((previous) => ({ ...previous, kind, region: kind === 'oss' ? 'cn-hangzhou' : 'cn-beijing',
							endpoint: kind === 'oss' ? 'https://oss-cn-hangzhou.aliyuncs.com' : 'https://tos-cn-beijing.volces.com' }))
						setSaved(false); setConfirmation(null)
					}}>
						<SelectTrigger id="cloud-storage-kind"><SelectValue /></SelectTrigger>
						<SelectContent><SelectItem value="oss">阿里云 OSS</SelectItem><SelectItem value="tos">火山引擎 TOS</SelectItem></SelectContent>
					</Select>
				</div>
				{([
					['region', '存储地域', config.kind === 'oss' ? 'cn-hangzhou' : 'cn-beijing'],
					['endpoint', '存储 Endpoint', '官方 HTTPS Endpoint，不包含桶名'],
					['bucket', 'Bucket 名称', '填写私有桶名称'],
					['prefix', '对象前缀', 'vibe-cloud-asr/'],
				] as Array<[keyof CloudStorageConfig, string, string]>).map(([key, label, placeholder]) => (
					<div className="space-y-1" key={key}>
						<label className="text-xs" htmlFor={`cloud-storage-${key}`}>{label}</label>
						<Input id={`cloud-storage-${key}`} value={config[key]} disabled={disabled} placeholder={placeholder} maxLength={1024}
							autoComplete="off" spellCheck={false} onChange={(event) => edit(key, event.target.value)} />
					</div>
				))}
				{([['accessKeyId', 'Access Key ID'], ['accessKeySecret', 'Access Key Secret'], ['securityToken', 'Security Token（可选）']] as const).map(([key, label]) => (
					<div className="space-y-1" key={key}>
						<label className="text-xs" htmlFor={`cloud-storage-${key}`}>{label}</label>
						<Input id={`cloud-storage-${key}`} type="password" value={secrets[key] ?? ''} disabled={disabled} maxLength={8192}
							placeholder={value.credentialHints?.[key] || ((key === 'securityToken' ? value.hasSecurityToken : value.hasCredentials) ? '已保存，留空保留' : `填写 ${label}`)}
							aria-describedby="cloud-storage-credential-note"
							autoComplete="new-password" spellCheck={false} onChange={(event) => {
								setSecrets((previous) => ({ ...previous, [key]: event.target.value })); setSaved(false); setConfirmation(null)
							}} />
					</div>
				))}
			</div>
			<p id="cloud-storage-credential-note" className="text-xs text-muted-foreground">已保存的凭据仅显示首尾摘要；留空保留，填写新值并保存即可替换。</p>
			<p className="text-xs text-muted-foreground">Endpoint 请填写云厂商公开的 HTTPS 服务地址，不能使用本机、内网、自定义域名或包含桶名的地址。</p>
			<p className="text-xs text-muted-foreground">建议在云控制台为 <code>vibe-cloud-asr/</code> 前缀设置 2 天自动删除的生命周期规则，作为应用临时文件清理失败时的保障。保存此配置不会自动创建规则。</p>
			<div className="flex flex-wrap items-center gap-2">
				<Button type="button" variant="outline" size="sm" disabled={disabled || !config.bucket.trim() || !config.endpoint.trim()} onClick={() => void save()}>保存存储配置</Button>
				{value.hasCredentials && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirmation('credentials')}>清除存储凭据</Button>}
				{value.hasSecurityToken && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirmation('token')}>清除 Security Token</Button>}
				{value.config && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirmation('remove')}>移除存储配置</Button>}
			</div>
			{confirmation && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted p-2">
				<p className="text-xs">{confirmation === 'remove' ? '移除本机保存的存储配置及凭据？不会删除桶内已有对象。' : confirmation === 'token' ? '清除本机保存的 Security Token？' : '清除本机保存的存储访问凭据？'}</p>
				<Button type="button" variant="destructive" size="sm" disabled={disabled} onClick={() => void save(confirmation)}>确认清除</Button>
				<Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirmation(null)}>保留配置</Button>
			</div>}
			{saved && <p role="status" className="text-xs text-muted-foreground">存储配置已保存，尚未验证连接及上传权限。</p>}
		</div>
	)
}
