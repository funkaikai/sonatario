import { useEffect, useId, useRef, useState } from 'react'
import { Cloud, ExternalLink } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Spinner } from '~/components/ui/spinner'
import {
	authorizeCloudNotes,
	checkCloudNotes,
	getCloudNotesSettings,
	initializeCloudNotesCli,
	requestCloudNotesEnable,
	setCloudNotesPaused,
	useCloudNotesAuthorization,
	useCloudNotesSettings,
	type CloudNotesSettings,
} from '~/lib/cloud-notes'
import { SettingsField, SettingsGroup, SettingsNote } from './shared'

type Operation = 'read' | 'initialize' | 'authorize' | 'check' | 'enable' | 'pause'

const operationLabels: Record<Operation, string> = {
	read: '正在读取配置…',
	initialize: '请在飞书页面完成初始化…',
	authorize: '请在飞书页面完成授权…',
	check: '正在核对飞书身份和权限…',
	enable: '正在核对并创建知识库…',
	pause: '正在更新同步设置…',
}

function authorizationUrl(value?: string) {
	if (!value) return undefined
	try {
		const url = new URL(value)
		if (url.protocol === 'https:' && !url.username && !url.password && !url.port
			&& /^(?:[a-z0-9-]+\.)*(?:feishu\.cn|feishu\.com|larksuite\.com)$/iu.test(url.hostname)) return url.href
	} catch { /* The backend will report an invalid authorization request. */ }
	return undefined
}

export function CloudNotesSection() {
	const settings = useCloudNotesSettings()
	const authorization = useCloudNotesAuthorization()
	const [loaded, setLoaded] = useState<CloudNotesSettings>()
	const current = settings ?? loaded
	const [spaceName, setSpaceName] = useState('Sonatario')
	const [busy, setBusy] = useState<Operation | null>('read')
	const [error, setError] = useState('')
	const [feedback, setFeedback] = useState('')
	const active = useRef(false)
	const running = useRef(false)
	const id = useId()

	useEffect(() => {
		let cancelled = false
		active.current = true
		void getCloudNotesSettings().then((next) => {
			if (cancelled) return
			setLoaded(next)
			setSpaceName(next.spaceName ?? 'Sonatario')
		}, () => {
			if (!cancelled) setError('无法读取云笔记配置。请重新打开设置后重试。')
		}).finally(() => {
			if (!cancelled) setBusy(null)
		})
		return () => { cancelled = true; active.current = false }
	}, [])

	async function run(operation: Operation, action: () => Promise<void>) {
		if (running.current || busy) return
		running.current = true
		setBusy(operation)
		setError('')
		setFeedback('')
		try { await action() }
		catch (reason) {
			if (active.current) setError(reason instanceof Error ? reason.message : '云笔记操作失败，请重试。')
		} finally {
			running.current = false
			if (active.current) setBusy(null)
		}
	}

	async function initialize() {
		const next = await initializeCloudNotesCli()
		if (!active.current) return
		setLoaded(next)
		setFeedback('飞书连接已初始化，可以授权账号。')
	}

	async function verify() {
		const next = await checkCloudNotes()
		if (!active.current) return
		setLoaded(next)
		setFeedback('飞书身份和权限已通过检查。')
	}

	async function enableSync() {
		await requestCloudNotesEnable(spaceName.trim())
		const next = await getCloudNotesSettings()
		if (active.current) setLoaded(next)
	}

	async function openAuthorization(target: string) {
		try { await openUrl(target) }
		catch { if (active.current) setError('无法打开飞书页面。可使用二维码在飞书中继续。') }
	}

	const cliAvailable = Boolean(current && current.cliAvailable !== false)
	const locked = Boolean(busy || !cliAvailable || current?.initializing)
	const enableReady = Boolean(current?.configured && current.accountId && spaceName.trim()) || Boolean(current?.recoveryPending)
	const authorizationLink = authorizationUrl(authorization?.url)
	const qr = authorizationLink && authorization?.qrDataUrl?.startsWith('data:image/svg+xml;base64,') ? authorization.qrDataUrl : undefined
	return (
		<div className="space-y-5" aria-busy={Boolean(busy || current?.initializing)}>
			<SettingsGroup title="连接飞书" description="Sonatario 使用内置飞书 CLI。按飞书提示完成初始化和账号授权。">
				<div className="space-y-2 px-4 py-3">
					{current?.cliAvailable === false && <p role="status" className="text-xs text-muted-foreground">当前安装包未提供飞书 CLI。请更新 Sonatario 后重试。</p>}
					<div className="flex flex-wrap gap-2">
						{!current?.configured && <Button type="button" size="sm" variant="outline" disabled={locked}
							onClick={() => void run('initialize', initialize)}>初始化飞书连接</Button>}
						<Button type="button" size="sm" variant="outline" disabled={locked || !current?.configured}
							onClick={() => void run('authorize', async () => { await authorizeCloudNotes(); await verify() })}>
							<ExternalLink className="h-3.5 w-3.5" />{current?.accountId ? '重新授权飞书' : '授权飞书'}
						</Button>
						<Button type="button" size="sm" variant="ghost" disabled={locked || !current?.configured}
							onClick={() => void run('check', verify)}>检查连接</Button>
					</div>
					{current?.accountId && <p className="break-all text-xs text-muted-foreground">飞书身份 {current.accountId}{current.tenantId && <> · 租户 {current.tenantId}</>}</p>}
					{authorizationLink && <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border/60 p-3">
						{qr && <img src={qr} alt="飞书授权二维码" className="h-28 w-28 rounded-md bg-white p-1" />}
						<div className="min-w-0 space-y-2">
							<p className="text-xs text-muted-foreground">{qr ? '使用飞书扫码，或在浏览器中打开授权页面。' : '在浏览器中继续飞书授权。'}</p>
							<Button type="button" size="sm" variant="outline" onClick={() => void openAuthorization(authorizationLink)}>
								<ExternalLink className="h-3.5 w-3.5" />打开飞书授权页面
							</Button>
						</div>
					</div>}
				</div>
			</SettingsGroup>

			<SettingsGroup title="同步知识库">
				{current?.enabled ? (
					<SettingsField label={<span className="flex items-center gap-2"><Cloud className="h-4 w-4 text-muted-foreground" />{current.spaceName ?? 'Sonatario'}</span>}
						description={current.paused ? '已暂停同步' : '自动同步已启用'}>
						<Button type="button" size="sm" variant="outline" disabled={locked}
							onClick={() => void run('pause', async () => {
								const next = await setCloudNotesPaused(!current.paused)
							if (active.current) setLoaded(next)
							})}>{current.paused ? '恢复同步' : '暂停同步'}</Button>
					</SettingsField>
				) : <>
					<SettingsField label={<label htmlFor={`${id}-space`}>知识库名称</label>}>
						<Input id={`${id}-space`} disabled={locked || current?.recoveryPending} value={spaceName} maxLength={90}
							onChange={(event) => setSpaceName(event.target.value)} />
					</SettingsField>
					<SettingsNote>
						{current?.currentTranscript ? <>当前转录《{current.currentTranscript}》会作为第一篇文档。后续新转录保存后会自动加入。</>
							: '有选中的转录时先归档该条目，之后将新保存的转录自动加入。历史记录可逐篇同步。'}
					</SettingsNote>
					<div className="px-4 py-3">
						<Button type="button" size="sm" disabled={locked || !enableReady}
							onClick={() => void run('enable', enableSync)}>{current?.recoveryPending ? '核对建库结果' : '创建知识库并启用同步'}</Button>
					</div>
				</>}
			</SettingsGroup>
			{(busy || current?.initializing) && <p role="status" className="flex items-center gap-2 px-1 text-xs text-muted-foreground"><Spinner className="h-3.5 w-3.5" />{operationLabels[busy ?? 'enable']}</p>}
			{feedback && <p role="status" className="px-1 text-xs text-success">{feedback}</p>}
			{error && <p role="alert" className="px-1 text-xs text-destructive">{error}</p>}
		</div>
	)
}
