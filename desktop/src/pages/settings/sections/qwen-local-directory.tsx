import { open } from '@tauri-apps/plugin-dialog'
import { FolderOpen, Save } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { getQwenModelStatus, isQwenModelPath } from '~/lib/qwen'
import { isModelLocked, useModelLocked } from '~/lib/model-lock'
import { SettingsGroup, type SettingsViewModel } from './shared'

/** Choosing a folder is a draft. Only an explicit save registers it as the active model. */
export function QwenLocalDirectory({ vm, disabled, onBusyChange }: { vm: SettingsViewModel; disabled: boolean; onBusyChange: (busy: boolean) => void }) {
	const [path, setPath] = useState('')
	const [valid, setValid] = useState(false)
	const [phase, setPhase] = useState<'choose' | 'check' | 'save' | null>(null)
	const [error, setError] = useState('')
	const [saved, setSaved] = useState('')
	const modelLocked = useModelLocked()
	const busy = useRef(false)
	const mounted = useRef(true)
	useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
	const blocked = disabled || modelLocked || phase !== null

	async function choose() {
		if (busy.current || disabled || isModelLocked()) return
		busy.current = true; onBusyChange(true); setPhase('choose'); setError(''); setSaved('')
		let timer: ReturnType<typeof setTimeout> | undefined
		try {
			const selected = await open({ title: '选择已有 Qwen 模型目录', directory: true, multiple: false })
			if (!mounted.current || !selected || Array.isArray(selected)) return
			setPath(selected); setValid(false); setPhase('check')
			const result = await Promise.race([getQwenModelStatus(selected), new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('模型目录检查超时，请重新选择后重试。')), 10_000)
			})])
			if (!mounted.current) return
			setPath(result.path); setValid(result.installed)
			if (!result.installed) setError(result.reason || '所选目录没有完整的 Qwen 模型。请选择包含 config.json 和模型权重分片的目录。')
		} catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause)) }
		finally { clearTimeout(timer); busy.current = false; onBusyChange(false); if (mounted.current) setPhase(null) }
	}

	async function save() {
		if (busy.current || disabled || isModelLocked() || !valid || !path) return
		busy.current = true; onBusyChange(true); setPhase('save'); setError(''); setSaved('')
		try {
			const result = await vm.saveQwenDirectory(path)
			if (mounted.current) { setPath(result.path); setSaved('模型目录已保存，当前使用本地 Qwen。') }
			// Reload is secondary: a catalog refresh failure must not report a successful disk save as failed.
			await vm.loadModels().catch(() => { if (mounted.current) setError('目录已保存，模型列表刷新失败。请重新打开设置检查。') })
		} catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : '保存模型目录失败，原模型配置已保留，请重试。') }
		finally { busy.current = false; onBusyChange(false); if (mounted.current) setPhase(null) }
	}

	return <SettingsGroup title="使用已有 Qwen 模型">
		<div className="space-y-3 px-4 py-3">
			<p className="text-xs leading-5 text-muted-foreground">选择已经下载完整的模型目录，校验后点击“保存并使用”。模型文件保留在原位置。</p>
			{!path && vm.preference.modelPath && isQwenModelPath(vm.preference.modelPath) && <p className="select-text break-all text-xs leading-5 text-muted-foreground">当前使用目录：{vm.preference.modelPath}</p>}
			{path && <div className="space-y-1"><p className="text-xs text-muted-foreground">{saved ? '已保存目录' : '待保存目录'}</p><p aria-label="所选 Qwen 模型目录" className="select-text break-all text-xs leading-5">{path}</p></div>}
			<div className="flex flex-wrap items-center gap-2">
				<Button type="button" variant="outline" size="sm" disabled={blocked} onClick={() => void choose()}><FolderOpen className="h-4 w-4" />{phase === 'choose' ? '正在选择…' : '选择模型目录'}</Button>
				{path && <Button type="button" size="sm" disabled={blocked || !valid || Boolean(saved)} onClick={() => void save()}>{phase === 'save' ? <Spinner className="h-4 w-4" /> : <Save className="h-4 w-4" />}{phase === 'save' ? '正在校验并保存…' : '保存并使用'}</Button>}
			</div>
			{phase === 'check' && <p role="status" className="text-xs text-muted-foreground">正在检查所选目录…</p>}
			{phase === 'save' && <p role="status" className="text-xs text-muted-foreground">正在完整校验模型权重并保存配置，可能需要一些时间。</p>}
			{valid && !saved && phase === null && <p role="status" className="text-xs text-muted-foreground">目录检查通过，点击“保存并使用”完成配置。</p>}
			{error && <p role="alert" className="break-words text-xs text-destructive">{error}</p>}
			{saved && <p role="status" className="text-xs text-primary">{saved}</p>}
		</div>
	</SettingsGroup>
}
