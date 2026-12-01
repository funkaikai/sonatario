import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

interface DshApiStatus {
	available: boolean
	hasApiKey: boolean
}

export function DshApiSettings({ onConfigured }: { onConfigured: (configured: boolean, credentialsChanged?: boolean) => void }) {
	const [status, setStatus] = useState<DshApiStatus | null>(null)
	const [apiKey, setApiKey] = useState('')
	const [busy, setBusy] = useState(true)
	const [error, setError] = useState('')
	const [feedback, setFeedback] = useState('')
	const revision = useRef(0)
	const latestConfigured = useRef(onConfigured)
	latestConfigured.current = onConfigured

	useEffect(() => {
		const current = ++revision.current
		void invoke<DshApiStatus>('get_dsh_api_settings')
			.then((next) => {
				if (current !== revision.current) return
				setStatus(next)
				if (next.available) latestConfigured.current(next.hasApiKey)
			})
			.catch(() => { if (current === revision.current) setError('无法读取 DSH 配置，请关闭此面板后重试。') })
			.finally(() => { if (current === revision.current) setBusy(false) })
		return () => { revision.current += 1 }
	}, [])

	async function update(clear: boolean) {
		if (busy || !status?.available) return
		const current = ++revision.current
		setBusy(true)
		setError('')
		setFeedback('')
		try {
			const next = clear
				? await invoke<DshApiStatus>('clear_dsh_api_settings')
				: await invoke<DshApiStatus>('save_dsh_api_settings', { apiKey: apiKey.trim() })
			latestConfigured.current(next.hasApiKey, true)
			if (current !== revision.current) return
			setStatus(next)
			setApiKey('')
			setFeedback(clear ? '已清除 DeepSeek API Key。' : 'API Key 已保存，已将 DSH 设为默认 Agent。')
		} catch {
			if (current === revision.current) setError(clear ? '清除失败，请重试。' : '保存失败，请检查 API Key 后重试。')
		} finally {
			if (current === revision.current) setBusy(false)
		}
	}

	return (
		<div className="space-y-3 rounded-lg border border-border/60 p-3" aria-label="DSH API 认证" aria-busy={busy}>
			<p className="text-xs font-medium">Sonatario 内置 DSH CLI</p>
			<p className="text-xs text-muted-foreground">填写 DeepSeek API Key 后保存并设为默认 Agent。密钥保存在本机，AI 请求由 DeepSeek 服务处理。</p>
			{status && !status.available ? (
				<p className="text-xs text-muted-foreground">当前安装包未提供 DSH CLI。</p>
			) : (
				<>
					<div className="space-y-1.5">
						<label htmlFor="dsh-api-key" className="text-xs font-medium">DeepSeek API Key</label>
						<Input id="dsh-api-key" type="password" value={apiKey} disabled={busy || !status} maxLength={8192}
							placeholder={status?.hasApiKey ? '已保存密钥' : '填写 API Key'} autoComplete="new-password" spellCheck={false}
							onChange={(event) => { setApiKey(event.target.value); setFeedback('') }} className="rounded-lg text-xs" />
					</div>
					<div className="flex flex-wrap gap-2">
						<Button variant="outline" size="sm" className="rounded-lg" disabled={busy || !status || !apiKey.trim()} onClick={() => void update(false)}>
							保存并启用 DSH
						</Button>
						{status?.hasApiKey && (
							<Button variant="ghost" size="sm" className="rounded-lg" disabled={busy} onClick={() => void update(true)}>
								清除 DeepSeek API Key
							</Button>
						)}
					</div>
				</>
			)}
			{feedback && <p role="status" className="text-xs text-success">{feedback}</p>}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		</div>
	)
}
