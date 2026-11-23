import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Switch } from '~/components/ui/switch'
import { DEFAULT_MEDIA_PROXY, mediaProxySettings, normalizeMediaProxyConfig, saveMediaProxy, validateMediaProxyConfig, type MediaProxyConfig, type MediaProxyValidation } from '~/lib/media-proxy'
import { SettingsGroup, SettingsNote, SettingsRow } from './shared'

function sameConfig(first: MediaProxyConfig, second: MediaProxyConfig) {
	return first.enabled === second.enabled && first.protocol === second.protocol && first.host === second.host && first.port === second.port
}

export function NetworkProxySection() {
	const [saved, setSaved] = useState<MediaProxyConfig | null>(null)
	const [draft, setDraft] = useState<MediaProxyConfig>({ ...DEFAULT_MEDIA_PROXY })
	const [busy, setBusy] = useState<'read' | 'save' | null>('read')
	const [error, setError] = useState('')
	const [validation, setValidation] = useState<MediaProxyValidation>({})
	const active = useRef(false)
	const pending = useRef(false)
	const generation = useRef(0)
	const id = useId()
	const changed = saved !== null && !sameConfig(normalizeMediaProxyConfig(draft), saved)

	function update(changes: Partial<MediaProxyConfig>) {
		setDraft((value) => ({ ...value, ...changes }))
		setValidation({})
		setError('')
	}

	async function run(operation: 'read' | 'save') {
		if (!active.current || pending.current) return
		if (operation === 'save') {
			const errors = validateMediaProxyConfig(draft)
			setValidation(errors)
			if (Object.keys(errors).length > 0) return
		}
		pending.current = true
		const request = ++generation.current
		setBusy(operation)
		setError('')
		try {
			const next = await (operation === 'read' ? mediaProxySettings() : saveMediaProxy(draft))
			if (active.current && generation.current === request) {
				setSaved(next)
				setDraft(next)
			}
		} catch {
			// Native failures may include private paths or process output; show fixed guidance only.
			if (active.current && generation.current === request) {
				setError(operation === 'read' ? '无法读取代理配置，请重试。' : '代理配置未能保存，请检查填写内容后重试。')
			}
		} finally {
			if (active.current && generation.current === request) {
				pending.current = false
				setBusy(null)
			}
		}
	}

	useEffect(() => {
		active.current = true
		void run('read')
		return () => {
			active.current = false
			pending.current = false
			generation.current += 1
		}
	}, [])

	return (
		<SettingsGroup title="媒体下载代理" description="为视频、音频链接的处理与下载设置网络代理。">
			<div aria-busy={busy !== null}>
				{saved ? (
					<form onSubmit={(event) => { event.preventDefault(); void run('save') }}>
						<SettingsRow label={<label htmlFor={`${id}-enabled`}>使用网络代理</label>} description="保存后用于新开始的媒体下载；关闭时直接连接。" clampDescription={false}>
							<Switch id={`${id}-enabled`} checked={draft.enabled} disabled={busy !== null} onCheckedChange={(enabled) => update({ enabled })} />
						</SettingsRow>
						<div className="grid gap-4 px-4 py-4 sm:grid-cols-2">
							<div className="space-y-1.5 sm:col-span-2">
								<label className="text-xs" htmlFor={`${id}-protocol`}>协议</label>
								<Select value={draft.protocol} disabled={busy !== null} onValueChange={(protocol: MediaProxyConfig['protocol']) => update({ protocol })}>
									<SelectTrigger id={`${id}-protocol`} aria-invalid={!!validation.protocol} aria-describedby={validation.protocol ? `${id}-protocol-error` : undefined} className="h-10 w-full sm:w-1/2"><SelectValue /></SelectTrigger>
									<SelectContent><SelectItem value="http">HTTP</SelectItem><SelectItem value="socks5">SOCKS5</SelectItem></SelectContent>
								</Select>
								{validation.protocol && <p id={`${id}-protocol-error`} className="text-xs text-destructive">{validation.protocol}</p>}
							</div>
							<div className="space-y-1.5">
								<label className="text-xs" htmlFor={`${id}-host`}>IP 地址</label>
								<Input id={`${id}-host`} value={draft.host} disabled={busy !== null} placeholder="填写 IPv4 或 IPv6 地址" autoComplete="off" spellCheck={false} aria-invalid={!!validation.host} aria-describedby={`${id}-host-note${validation.host ? ` ${id}-host-error` : ''}`} onChange={(event) => update({ host: event.target.value })} />
								<p id={`${id}-host-note`} className="text-xs text-muted-foreground">只填写 IP，不包含 http://、方括号或账号。</p>
								{validation.host && <p id={`${id}-host-error`} className="text-xs text-destructive">{validation.host}</p>}
							</div>
							<div className="space-y-1.5">
								<label className="text-xs" htmlFor={`${id}-port`}>端口</label>
								<Input id={`${id}-port`} value={draft.port} disabled={busy !== null} placeholder="1–65535" inputMode="numeric" autoComplete="off" aria-invalid={!!validation.port} aria-describedby={validation.port ? `${id}-port-error` : undefined} onChange={(event) => update({ port: event.target.value })} />
								{validation.port && <p id={`${id}-port-error`} className="text-xs text-destructive">{validation.port}</p>}
							</div>
						</div>
						<div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-4">
							<p role="status" className="text-xs text-muted-foreground">{busy === 'save' ? '正在保存…' : changed ? '有未保存的更改' : saved.enabled ? '已保存 · 使用网络代理' : '已保存 · 直接连接'}</p>
							<Button type="submit" variant="outline" size="sm" disabled={busy !== null || !changed}>保存代理配置</Button>
						</div>
					</form>
				) : (
					<div className="flex items-center justify-between gap-3 px-4 py-4">
						<p role="status" className="text-xs text-muted-foreground">{busy === 'read' ? '正在读取代理配置…' : '代理配置暂不可用'}</p>
						{busy === null && <Button type="button" variant="outline" size="sm" onClick={() => void run('read')}>重新读取</Button>}
					</div>
				)}
				{error && <p role="alert" className="px-4 pb-4 text-xs text-destructive">{error}</p>}
			</div>
			<SettingsNote>未配置或关闭时，媒体下载直接连接，不继承系统、环境变量或下载器中的代理。关闭后可保留地址，也可清空后保存。</SettingsNote>
			<SettingsNote>启用后，链接安全检查通过同一代理向 Cloudflare 查询域名，不发送视频路径或参数。关闭时使用系统 DNS；关闭 Sonatario 代理不会改变系统 DNS 设置。</SettingsNote>
			<SettingsNote>此配置仅用于媒体链接处理与 yt-dlp 下载；云端识别、OSS/TOS、CLI Agent、模型下载及下载器安装更新各自使用原有网络方式。</SettingsNote>
			<SettingsNote>请自行启动代理服务。Sonatario 不会启动代理服务或修改系统代理；保存配置不会发起网络连接测试。</SettingsNote>
		</SettingsGroup>
	)
}
