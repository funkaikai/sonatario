import { useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { privateCodexApiSettings, savePrivateCodexApiSettings, type PrivateCodexApiSettings } from '~/lib/private-codex'

export function CodexApiSettings({ onSaved }: { onSaved: (executable: string) => void }) {
	const [settings, setSettings] = useState<PrivateCodexApiSettings | null>(null)
	const [baseUrl, setBaseUrl] = useState('')
	const [apiKey, setApiKey] = useState('')
	const [busy, setBusy] = useState(true)
	const [error, setError] = useState('')
	const [saved, setSaved] = useState(false)
	const revision = useRef(0)
	const latestSaved = useRef(onSaved)
	latestSaved.current = onSaved

	useEffect(() => {
		const current = ++revision.current
		void privateCodexApiSettings()
			.then((next) => {
				if (current !== revision.current) return
				setSettings(next)
				setBaseUrl(next.baseUrl)
			})
			.catch(() => {
				if (current === revision.current) setError('无法读取专用 Codex 配置，请关闭此面板后重试。')
			})
			.finally(() => {
				if (current === revision.current) setBusy(false)
			})
		return () => { revision.current += 1 }
	}, [])

	async function save() {
		if (busy || !settings?.available) return
		const current = ++revision.current
		setBusy(true)
		setError('')
		setSaved(false)
		try {
			const next = await savePrivateCodexApiSettings(baseUrl.trim(), apiKey || null)
			if (current !== revision.current) return
			setSettings(next)
			setBaseUrl(next.baseUrl)
			setApiKey('')
			setSaved(true)
			latestSaved.current(next.executable)
		} catch {
			// Never display a raw IPC error: it may include native credential or provider details.
			if (current === revision.current) setError('保存失败。请填写 API Key 和有效的 Base URL（HTTPS，或本机 HTTP 地址），然后重试。')
		} finally {
			if (current === revision.current) setBusy(false)
		}
	}

	return (
		<div className="space-y-3 rounded-lg border border-border/60 p-3" aria-label="Codex API 认证" aria-busy={busy}>
			<p className="text-xs font-medium">Sonatario 专用 Codex · API Key 认证</p>
			<p className="text-xs text-muted-foreground">填写服务地址和密钥，保存并设为默认 Agent，启用新转录的自动校对，无需浏览器账号登录。</p>
			{settings && !settings.available ? (
				<p className="text-xs text-muted-foreground">尚未安装 Sonatario 专用 Codex，请先按项目使用说明完成安装。</p>
			) : (
				<>
					<div className="space-y-1.5">
						<label htmlFor="codex-base-url" className="text-xs font-medium">Base URL</label>
						<Input id="codex-base-url" value={baseUrl} disabled={busy || !settings} maxLength={2048}
							placeholder="https://api.openai.com/v1" spellCheck={false} autoComplete="off"
							onChange={(event) => { setBaseUrl(event.target.value); setSaved(false) }} className="rounded-lg text-xs" />
					</div>
					<div className="space-y-1.5">
						<label htmlFor="codex-api-key" className="text-xs font-medium">API Key</label>
						<Input id="codex-api-key" type="password" value={apiKey} disabled={busy || !settings} maxLength={8192}
							placeholder={settings?.hasApiKey ? '已保存密钥，留空可保留' : '填写 API Key'} autoComplete="new-password" spellCheck={false}
							onChange={(event) => { setApiKey(event.target.value); setSaved(false) }} className="rounded-lg text-xs" />
					</div>
					<p className="text-[11px] text-muted-foreground">接口需支持 Responses API。密钥保存在本机 Sonatario 专用凭据文件中；请求将发送到上方地址。</p>
					<Button variant="outline" size="sm" className="rounded-lg" disabled={busy || !settings || !baseUrl.trim() || (!settings.hasApiKey && !apiKey)} onClick={() => void save()}>
						{busy ? '正在读取或保存…' : '保存并启用 Codex'}
					</Button>
				</>
			)}
			{saved && <p role="status" className="text-xs text-success">API 配置已保存并启用 Codex，新转录将自动校对。连接尚未验证，可点击下方“测试 Codex”。</p>}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		</div>
	)
}
