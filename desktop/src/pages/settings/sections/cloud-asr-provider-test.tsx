import { useEffect, useRef, useState } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import { FlaskConical, Loader2 } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { Textarea } from '~/components/ui/textarea'
import { audioExtensions, videoExtensions } from '~/lib/config'
import {
	acknowledgeCloudTranscription, cancelCloudTranscription, CLOUD_PROVIDER_LABELS, CLOUD_STAGE_LABELS,
	transcribeCloud, type CloudProgress, type CloudProviderConfig,
} from '~/lib/cloud-asr'

interface TestRun {
	requestId: string | null
	unlisten: UnlistenFn | null
	cancelled: boolean
	submitted: boolean
	consumed: boolean
}

const CANCELLED = '已停止本次测试；已受理的云端任务可能继续处理并计费，可在“恢复已提交的云转录”中查询。'
const TEST_ERRORS: Record<string, string> = {
	cloud_auth: '认证失败或服务未开通，请检查 API 凭据与服务权限。',
	cloud_not_configured: '该服务的凭据尚未完整保存，请先保存配置再测试。',
	cloud_region: '地域与服务不匹配，请检查已保存的地域及该地域的凭据。',
	cloud_workspace: '业务空间配置无效，请检查百炼业务空间 ID。',
	cloud_storage_required: '此测试需要临时音频存储，请先在“音频对象存储”中配置 OSS 或 TOS。',
	cloud_storage_config: '对象存储配置无效，请检查官方 Endpoint、地域及 Bucket 名称。',
	cloud_storage_auth: '对象存储凭据不可用，请检查 Access Key 与 Bucket 访问权限。',
	cloud_storage_key: '临时存储目录不匹配，请检查对象前缀配置。',
	cloud_network: '无法连接云服务，请检查网络或代理；任务可能已受理，请勿连续重复提交。',
	cloud_timeout: '测试等待超时；已受理任务可在“恢复已提交的云转录”中查询，请勿连续重复提交。',
	cloud_rate_limited: '云服务请求受到限制，请检查配额并稍后再试。',
	cloud_busy: '云转录任务正在运行或清理，请稍后再试。',
	cloud_invalid_audio: '无法读取有效音轨，请选择包含清晰语音的音视频文件。',
	cloud_audio_file: '无法读取待上传音频，请重新选择本机文件。',
	cloud_audio_read: '无法读取准备好的音频，请重新选择本机文件。',
	cloud_audio_size: '音频无效或超过服务大小限制，请选择一段较短的音频。',
	cloud_audio_changed: '音频文件发生变化，请重新选择后再试。',
	cloud_audio_rejected: '服务未能处理这段音频，请检查模型、音频格式和服务开通状态。',
	cloud_ffmpeg_missing: '未找到应用内的音频处理程序，请重新安装应用。',
	cloud_invalid_response: '服务返回了无法识别的结果，请检查模型配置或稍后重试。',
	cloud_task_failed: '云端识别任务失败，请在服务控制台检查模型权限、额度及任务状态。',
	cloud_service: '云服务请求失败，请核对模型、凭据及存储配置后稍后重试。',
	cancelled: CANCELLED,
}

function testError(error: unknown): string {
	const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
	return typeof code === 'string' && Object.prototype.hasOwnProperty.call(TEST_ERRORS, code) ? TEST_ERRORS[code]
		: '测试未完成，请检查凭据、模型、存储及网络；已受理任务可在“恢复已提交的云转录”中查询。'
}

function cancelledNotice(run: TestRun) {
	return run.submitted ? CANCELLED : '已取消测试，未提交音频。'
}

/** 使用真实文件转录链路验证保存的配置；不创建项目、不执行 CLI，也不自动重试提交。 */
export function CloudAsrProviderTest({ config, disabled, onBusyChange }: {
	config: CloudProviderConfig
	disabled: boolean
	onBusyChange?: (busy: boolean) => void
}) {
	const [busy, setBusy] = useState(false)
	const [cancelling, setCancelling] = useState(false)
	const [stage, setStage] = useState('')
	const [notice, setNotice] = useState('')
	const [error, setError] = useState('')
	const [text, setText] = useState('')
	const current = useRef<TestRun | null>(null)
	const active = useRef(false)
	const onBusy = useRef(onBusyChange)
	onBusy.current = onBusyChange
	const configKey = JSON.stringify(config)
	const resultId = `cloud-${config.provider}-test-result`

	function releaseListener(run: TestRun) {
		run.unlisten?.(); run.unlisten = null
	}
	function visible(run: TestRun) { return active.current && current.current === run }
	function finish(run: TestRun) {
		releaseListener(run)
		if (current.current !== run) return
		current.current = null
		if (active.current) { setBusy(false); setCancelling(false); setStage(''); onBusy.current?.(false) }
	}
	useEffect(() => {
		active.current = true
		setBusy(false); setCancelling(false); setStage(''); setNotice(''); setError(''); setText('')
		return () => {
			active.current = false
			const run = current.current
			current.current = null
			if (!run) return
			run.cancelled = true
			releaseListener(run)
			if (run.requestId && !run.consumed) void cancelCloudTranscription(run.requestId).catch(() => {})
			onBusy.current?.(false)
		}
	}, [configKey])
	useEffect(() => {
		// 新编辑或保存使上次结果失效；当前任务由配置快照及独立取消控制。
		if (disabled && !current.current) { setNotice(''); setError(''); setText('') }
	}, [disabled])

	async function test() {
		if (!active.current || disabled || current.current) return
		const run: TestRun = { requestId: null, unlisten: null, cancelled: false, submitted: false, consumed: false }
		current.current = run
		setBusy(true); setCancelling(false); setStage('请选择测试音频…'); setNotice(''); setError(''); setText('')
		onBusy.current?.(true)
		const selectedConfig: CloudProviderConfig = JSON.parse(configKey)
		try {
			const path = await open({
				title: '选择一段短音频测试转录', multiple: false, directory: false,
				filters: [{ name: '音视频文件', extensions: [...audioExtensions, ...videoExtensions] }],
			})
			if (!visible(run) || run.cancelled || typeof path !== 'string' || !path) return
			run.requestId = `cloud-${crypto.randomUUID()}`
			run.unlisten = await listen<CloudProgress>('cloud_asr_progress', ({ payload }) => {
				if (!visible(run) || run.cancelled || run.consumed || payload.requestId !== run.requestId || payload.provider !== selectedConfig.provider) return
				const label = CLOUD_STAGE_LABELS[payload.stage as keyof typeof CLOUD_STAGE_LABELS]
				if (!label) return
				const progress = payload.progress
				setStage(`${label}${typeof progress === 'number' && Number.isFinite(progress) ? ` · ${Math.round(Math.max(0, Math.min(100, progress)))}%` : ''}`)
			})
			if (!visible(run) || run.cancelled) return
			setStage('正在准备测试音频…')
			run.submitted = true
			const transcript = await transcribeCloud({ requestId: run.requestId, path, config: selectedConfig })
			if (!visible(run) || run.cancelled) return // 未消费的迟到结果保留在现有恢复机制中。
			const recognized = transcript.segments.map((segment) => segment.text.trim()).filter(Boolean).join('\n\n')
			run.consumed = true
			releaseListener(run)
			setText(recognized); setStage('正在完成测试…')
			// 结果已经展示，即使此时离开页面也完成确认；确认失败不重新提交音频。
			try {
				await acknowledgeCloudTranscription(run.requestId)
				if (visible(run)) setNotice(recognized ? '测试通过，已收到云端转录结果。' : '服务已返回结果，但未识别到文字；请换一段清晰语音再试。')
			} catch {
				if (visible(run)) setNotice('已收到云端结果，但任务确认未完成；可在“恢复已提交的云转录”中查询。')
			}
		} catch (reason) {
			if (visible(run)) {
				if (run.cancelled) setNotice(cancelledNotice(run))
				else setError(run.submitted ? testError(reason) : run.requestId
					? '无法监听测试进度，尚未提交转录。请关闭此页面后重试。'
					: '未能打开文件选择窗口，请稍后重试。')
			}
		} finally {
			if (visible(run) && run.cancelled) setNotice(cancelledNotice(run))
			finish(run)
		}
	}
	async function cancel() {
		const run = current.current
		if (!run || run.cancelled || run.consumed) return
		run.cancelled = true
		setCancelling(true); setStage('正在取消测试…')
		if (!run.requestId) { setStage('请关闭文件选择窗口以结束测试。'); return }
		try {
			await cancelCloudTranscription(run.requestId)
		} catch {
			if (visible(run)) setError('未能确认取消，请等待本次测试返回；云端任务仍可能处理并计费。')
		}
	}
	return <div className="space-y-3 border-t border-border/45 pt-3" aria-label={`${CLOUD_PROVIDER_LABELS[config.provider]}转录测试`} aria-busy={busy}>
		<div className="flex flex-wrap items-center gap-2">
			<Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => void test()}>
				{busy ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical aria-hidden className="h-3.5 w-3.5" />}测试转录
			</Button>
			{busy && !current.current?.consumed && <Button type="button" size="sm" variant="ghost" disabled={cancelling} onClick={() => void cancel()}>{cancelling ? '正在取消…' : '取消测试'}</Button>}
		</div>
		<p className="text-xs text-muted-foreground">建议选择 5–10 秒的清晰语音，使用已保存配置测试。音频会上传至所选云服务或已配置的对象存储，并按厂商规则计费。结果仅在此临时展示。</p>
		{busy && <p role="status" className="text-xs text-muted-foreground">{stage}</p>}
		{notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
		{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		{text && <div className="space-y-1.5">
			<label className="text-xs font-medium" htmlFor={resultId}>测试识别结果</label>
			<Textarea id={resultId} value={text} readOnly rows={4} className="max-h-48 resize-y" />
		</div>}
	</div>
}
