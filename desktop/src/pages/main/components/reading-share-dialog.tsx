import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Check, ExternalLink, Pencil, Settings2, Share2 } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { SharePlatformIcon } from '~/components/share-platform-icon'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Textarea } from '~/components/ui/textarea'
import { Spinner } from '~/components/ui/spinner'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { openSettingsSection } from '~/lib/app'
import { checkPlatformAccount, SHARE_PLATFORMS, shareConnectionStatus, platformShareError, type ShareAccount, type ShareConnection, type SharePlatform } from '~/lib/content-share'
import { allowPlatformRetry, editShareArticle, shareBatch, shareEdit, shareVersionKey, startShareRevision, submitShareDrafts, subscribeShareBatches } from '~/lib/share-attempts'
import { projectDisplayName } from '~/lib/project-name'
import type { Job } from '../hooks/use-transcribe-queue'

export default function ReadingShareMenu({ job }: { job: Job }) {
	const [open, setOpen] = useState(false)
	return <>
		<Button variant="ghost" size="sm" className="rounded-full px-3 text-[13px] font-medium" onClick={() => setOpen(true)}><Share2 className="h-3.5 w-3.5" />转发</Button>
		{open && <ReadingShareDialog key={job.id} job={job} onClose={() => setOpen(false)} />}
	</>
}

export function ReadingShareDialog({ job, onClose }: { job: Job; onClose: () => void }) {
	const source = job.readingDraft!.text
	const baseKey = useMemo(() => `${job.id}:${source}`, [job.id, source])
	const edit = useSyncExternalStore(subscribeShareBatches, () => shareEdit(baseKey))
	const key = shareVersionKey(baseKey, edit?.version)
	const attempt = useSyncExternalStore(subscribeShareBatches, () => shareBatch(key))
	const article = attempt?.article ?? edit?.article ?? { title: projectDisplayName(job.name).slice(0, 100), text: source }
	const { title, text } = article
	const [selected, setSelected] = useState<SharePlatform[]>(SHARE_PLATFORMS.map((platform) => platform.id))
	const [connection, setConnection] = useState<ShareConnection>()
	const [accounts, setAccounts] = useState<Partial<Record<SharePlatform, ShareAccount>>>({})
	const [accountErrors, setAccountErrors] = useState<Partial<Record<SharePlatform, string>>>({})
	const [checking, setChecking] = useState(true)
	const [error, setError] = useState('')
	const active = useRef(false)
	const checkBusy = useRef(false)
	const pending = Boolean(attempt?.pending)
	const titleLength = Array.from(title.trim()).length
	const tooLarge = useMemo(() => new TextEncoder().encode(text).length > 1024 * 1024, [text])
	const destinations = selected.filter((platform) => accounts[platform]?.authenticated && !attempt?.results.some((result) => result.platform === platform && ['saved', 'uncertain'].includes(result.status)))
	const contentLocked = Boolean(attempt)
	const canRevise = contentLocked && !pending && !attempt?.results.some((result) => result.status === 'uncertain')

	async function check() {
		if (checkBusy.current) return
		checkBusy.current = true
		setChecking(true); setError('')
		try {
			const next = await shareConnectionStatus()
			if (!active.current) return
			setConnection(next)
			if (!next.hasToken || !next.connected) { setAccounts({}); setAccountErrors({}); return }
			const identities: Partial<Record<SharePlatform, ShareAccount>> = {}
			const errors: Partial<Record<SharePlatform, string>> = {}
			for (const platform of SHARE_PLATFORMS) {
				try { identities[platform.id] = await checkPlatformAccount(platform.id) }
				catch (error) { errors[platform.id] = platformShareError(error).message }
				if (!active.current) return
			}
			setAccounts(identities); setAccountErrors(errors)
		} catch (error) {
			if (active.current) { setConnection(undefined); setAccounts({}); setAccountErrors({}); setError(platformShareError(error).message) }
		}
		finally { checkBusy.current = false; if (active.current) setChecking(false) }
	}
	useEffect(() => {
		active.current = true
		void check()
		return () => { active.current = false }
	}, [])

	async function external(url: string) {
		try { await openUrl(url) } catch { if (active.current) setError('无法打开浏览器，请重试。') }
	}
	function settings() { onClose(); openSettingsSection('content-sharing') }

	return <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose() }}>
		<DialogContent className="flex max-w-2xl flex-col overflow-hidden rounded-2xl" onEscapeKeyDown={(event) => { if (pending) event.preventDefault() }} onPointerDownOutside={(event) => { if (pending) event.preventDefault() }}>
			<DialogHeader>
				<DialogTitle className="flex items-center gap-2"><Share2 className="h-5 w-5" />转发阅读稿</DialogTitle>
				<DialogDescription className="pt-2">一键保存到多个平台的草稿，检查分类、标签后，再到各平台手动发布。</DialogDescription>
			</DialogHeader>
			<div className="min-h-0 space-y-4 overflow-y-auto pr-1">
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/40 px-3 py-2 text-xs">
					<span role="status" className="flex items-center gap-1.5 text-muted-foreground">{checking ? <><Spinner className="h-3 w-3" />正在检查连接…</> : connection?.connected && connection.hasToken ? <><Check className="h-3.5 w-3.5 text-emerald-600" />浏览器扩展已连接</> : '请在设置中连接浏览器扩展，保存后会自动复用'}</span>
					<div className="flex gap-1"><Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={checking || pending} onClick={() => void check()}>检查连接</Button><Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={pending} onClick={settings}><Settings2 className="h-3 w-3" />内容转发设置</Button></div>
				</div>
				<fieldset className="space-y-2" disabled={pending}>
					<legend className="mb-2 text-sm font-medium">目标平台 · 可同时选择</legend>
					{SHARE_PLATFORMS.map((platform) => {
						const result = attempt?.results.find((item) => item.platform === platform.id)
						const saved = result?.status === 'saved'
						const uncertain = result?.status === 'uncertain'
						return <div key={platform.id} className="rounded-xl border border-border px-3 py-2.5">
							<div className="flex items-center gap-3">
								<label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"><input type="checkbox" aria-label={`选择${platform.name}`} className="h-4 w-4 accent-primary" checked={selected.includes(platform.id)} disabled={saved || uncertain} onChange={(event) => setSelected((value) => event.target.checked ? [...value, platform.id] : value.filter((id) => id !== platform.id))} /><SharePlatformIcon platform={platform.id} /><span className="text-sm font-medium">{platform.name}</span></label>
								<span className="text-xs text-muted-foreground">{result?.status === 'pending' ? '正在保存…' : saved ? '已保存草稿' : uncertain ? '结果待核对' : result?.status === 'failed' ? '保存失败' : accounts[platform.id]?.authenticated ? `已登录${accounts[platform.id]?.username ? ` · ${accounts[platform.id]!.username}` : ''}` : checking ? '正在检查…' : accountErrors[platform.id] ? '检查失败' : '未登录'}</span>
								{saved && result.draftUrl ? <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void external(result.draftUrl!)} aria-label={`打开${platform.name}草稿`}>打开草稿<ExternalLink className="h-3 w-3" /></Button> : !checking && !result && !accounts[platform.id]?.authenticated ? <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void external(platform.homepage)}>去登录<ExternalLink className="h-3 w-3" /></Button> : null}
							</div>
							{(result?.message || accountErrors[platform.id]) && <p role="alert" className="mt-2 text-xs leading-relaxed text-destructive">{result?.message || accountErrors[platform.id]}</p>}
							{uncertain && <div className="mt-2 flex flex-wrap gap-2"><Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => void external(platform.draftsUrl)}>查看{platform.name}草稿箱</Button><Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => allowPlatformRetry(key, platform.id)}>已核对未保存，允许重试{platform.name}</Button></div>}
						</div>
					})}
				</fieldset>
				<label className="block text-sm font-medium">文章标题<Input aria-label="文章标题" value={title} readOnly={contentLocked} onChange={(event) => editShareArticle(baseKey, { ...article, title: event.target.value })} className="mt-2" /></label>
				<p className={`-mt-2 text-xs ${titleLength > 100 ? 'text-destructive' : 'text-muted-foreground'}`}>{titleLength} / 100 字{contentLocked && ' · 后续补发沿用本次标题与正文'}</p>
				<section className="overflow-hidden rounded-xl border border-border">
					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-2">
						<label htmlFor="share-article-body" className="text-sm font-medium">文章正文</label>
						{contentLocked && <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={!canRevise} onClick={() => startShareRevision(baseKey)}><Pencil className="h-3 w-3" />编辑新版本</Button>}
					</div>
					<Textarea id="share-article-body" aria-label="文章正文" aria-describedby="share-edit-note" value={text} readOnly={contentLocked}
						onChange={(event) => editShareArticle(baseKey, { ...article, text: event.target.value })}
						className="h-56 min-h-40 max-h-[45vh] resize-y select-text rounded-none border-0 px-4 py-3 text-sm leading-7 shadow-none focus-visible:ring-inset" />
				</section>
				<p id="share-edit-note" className="text-xs leading-relaxed text-muted-foreground">{pending ? '正在保存，完成后可编辑新版本。' : contentLocked ? canRevise
					? '本次内容已提交。点击「编辑新版本」继续修改，再次保存会创建新草稿，已有草稿保留。'
					: '请先核对待确认平台的草稿结果，再编辑新版本。'
					: edit?.version ? '正在编辑新版本，再次保存会创建新草稿。修改仅用于转发，不影响原阅读稿。' : '可直接编辑标题和正文，仅用于本次转发，不影响原阅读稿。个人颜色与加粗标记仅在 Sonatario 内显示。'}</p>
				{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
				{tooLarge && <p role="alert" className="text-sm text-destructive">正文超过 1 MB，暂时无法转发。可先导出阅读稿。</p>}
			</div>
			<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
				<span className="text-xs text-muted-foreground">{attempt ? `${attempt.results.filter((item) => item.status === 'saved').length} 个平台已保存 · 成功的平台不会重复发送` : '仅发送标题和阅读稿正文'}</span>
				<div className="flex gap-2"><Button variant="outline" disabled={pending} onClick={onClose}>关闭</Button><Button disabled={pending || checking || !destinations.length || titleLength === 0 || titleLength > 100 || tooLarge || !text.trim()} onClick={() => void submitShareDrafts(key, destinations, { title: title.trim(), text })}>{pending ? <><Spinner className="h-3.5 w-3.5" />正在保存草稿…</> : `保存到 ${destinations.length} 个平台草稿`}</Button></div>
			</div>
		</DialogContent>
	</Dialog>
}
