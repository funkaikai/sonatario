import { useEffect, useRef, useState } from 'react'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { CLOUD_PROVIDER_LABELS, type CloudProviderConfig, type CloudProviderSecrets, type CloudProviderUpdate, type CloudProviderView } from '~/lib/cloud-asr'
import { CloudAsrProviderTest } from './cloud-asr-provider-test'

const NOTES = {
	aliyun: '支持北京地域的 Paraformer 和 Qwen-Audio 文件转录，共用百炼 API Key 与临时对象存储。请填写北京地域的百炼 API Key。',
	volcengine: '使用豆包录音文件识别与新版 API Key。文件将通过「音频对象存储」中的临时存储供服务读取。',
	tencent: '使用录音文件识别接口。较大文件需在「音频对象存储」中配置存储；SecretId / SecretKey 请从腾讯云访问管理获取。',
	iflytek: '使用录音文件转写大模型，最长 5 小时、500 MB。请先开通对应服务。',
}

const CONFIG_FIELDS: Record<string, Array<[keyof CloudProviderConfig, string, string]>> = {
	aliyun: [['region', '地域', 'cn-beijing'], ['workspaceId', '业务空间 ID（可选）', '留空使用默认业务空间']],
	volcengine: [['resourceId', '资源 ID', 'volc.seedasr.auc']],
	tencent: [['region', '地域（可选）', '留空使用服务默认地域']],
	iflytek: [['appId', 'App ID', '从录音文件转写大模型服务页获取']],
}
const SECRET_FIELDS: Record<string, Array<[keyof CloudProviderSecrets, string]>> = {
	aliyun: [['apiKey', 'API Key']],
	volcengine: [['apiKey', 'API Key']],
	tencent: [['secretId', 'SecretId'], ['secretKey', 'SecretKey']],
	iflytek: [['apiKey', 'API Key'], ['apiSecret', 'API Secret']],
}
const MODELS = {
	aliyun: ['paraformer-v2', 'qwen-audio-3.1-asr-flash-filetrans', 'paraformer-v1'], volcengine: ['bigmodel'],
	tencent: ['16k_zh_en_2.0', '16k_zh', '16k_en'], iflytek: ['autodialect'],
}
const DOCS = {
	aliyun: 'https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api',
	volcengine: 'https://www.volcengine.com/docs/6561/1354868',
	tencent: 'https://cloud.tencent.com/document/product/1093/37823',
	iflytek: 'https://www.xfyun.cn/doc/spark/asr_llm/Ifasr_llm.html',
}
const QWEN_FILETRANS = 'qwen-audio-3.1-asr-flash-filetrans'

export function CloudAsrProviderForm({ value, disabled, onSave }: {
	value: CloudProviderView
	disabled: boolean
	onSave: (update: CloudProviderUpdate) => Promise<boolean>
}) {
	const [config, setConfig] = useState(value.config)
	const [secrets, setSecrets] = useState<CloudProviderSecrets>({})
	const [confirmClear, setConfirmClear] = useState(false)
	const [saved, setSaved] = useState(false)
	const [testing, setTesting] = useState(false)
	const [testRevision, setTestRevision] = useState(0)
	const saving = useRef(false)
	const provider = value.config.provider
	const controlsDisabled = disabled || testing
	const dirty = (Object.keys(config) as Array<keyof CloudProviderConfig>).some((key) => config[key].trim() !== value.config[key])
		|| Object.values(secrets).some(Boolean)
	const qwenFiletrans = provider === 'aliyun' && config.model === QWEN_FILETRANS
	const serialized = JSON.stringify(value.config)
	useEffect(() => { setConfig(JSON.parse(serialized)); setSaved(false) }, [serialized])
	const editConfig = (key: keyof CloudProviderConfig, next: string) => {
		setConfig((previous) => ({ ...previous, [key]: next })); setSaved(false); setConfirmClear(false)
	}
	async function save(clearCredentials = false) {
		if (controlsDisabled || saving.current) return false
		saving.current = true
		const next = Object.fromEntries(Object.entries(config).map(([key, val]) => [key, val.trim()])) as unknown as CloudProviderConfig
		try {
			if (!await onSave({ config: clearCredentials ? value.config : next, secrets: clearCredentials ? {} : secrets, clearCredentials })) return false
			setSecrets({}); setSaved(!clearCredentials); setConfirmClear(false)
			// A new key can leave config unchanged; never retain a previous key's successful test.
			setTestRevision((revision) => revision + 1)
			return true
		} finally { saving.current = false }
	}
	return (
		<div className="space-y-3 p-4" aria-label={`${CLOUD_PROVIDER_LABELS[provider]}文件转录配置`}>
			<div className="flex items-center justify-between gap-3">
				<h4 className="text-sm font-medium">{CLOUD_PROVIDER_LABELS[provider]}</h4>
				<span className="text-xs text-muted-foreground">{value.hasCredentials ? '凭据已保存' : '尚未配置凭据'}</span>
			</div>
			<p className="text-xs text-muted-foreground">{NOTES[provider]} <a className="underline" href={qwenFiletrans ? 'https://help.aliyun.com/zh/model-studio/qwen-audio-asr-filetrans-http-api' : DOCS[provider]} target="_blank" rel="noreferrer">官方文档</a></p>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="min-w-0 space-y-1">
					<label className="text-xs" htmlFor={`cloud-${provider}-model`}>{provider === 'iflytek' ? '识别语言模式' : '模型'}</label>
					<Select value={config.model} disabled={controlsDisabled} onValueChange={(value) => editConfig('model', value)}>
						<SelectTrigger id={`cloud-${provider}-model`} title={config.model}><SelectValue /></SelectTrigger>
						<SelectContent>{MODELS[provider].map((model) => <SelectItem key={model} value={model}>{model === QWEN_FILETRANS ? 'Qwen-Audio 3.1 ASR' : model}</SelectItem>)}</SelectContent>
					</Select>
					{qwenFiletrans && <p className="break-all text-xs text-muted-foreground">文件转录 · {QWEN_FILETRANS}</p>}
				</div>
				{CONFIG_FIELDS[provider].map(([key, label, placeholder]) => (
					<div className="space-y-1" key={key}>
						<label className="text-xs" htmlFor={`cloud-${provider}-${key}`}>{label}</label>
						<Input id={`cloud-${provider}-${key}`} value={config[key]} placeholder={placeholder} maxLength={256} disabled={controlsDisabled}
							autoComplete="off" spellCheck={false} onChange={(event) => editConfig(key, event.target.value)} />
					</div>
				))}
				{SECRET_FIELDS[provider].map(([key, label]) => (
					<div className="space-y-1" key={key}>
						<label className="text-xs" htmlFor={`cloud-${provider}-${key}`}>{label}</label>
						<Input id={`cloud-${provider}-${key}`} type="password" value={secrets[key] ?? ''} maxLength={8192} disabled={controlsDisabled}
							placeholder={value.credentialHints?.[key] || (value.hasCredentials ? '已保存，留空保留' : `填写 ${label}`)}
							aria-describedby={`cloud-${provider}-credential-note`} autoComplete="new-password" spellCheck={false}
							onChange={(event) => { setSecrets((old) => ({ ...old, [key]: event.target.value })); setSaved(false); setConfirmClear(false) }} />
					</div>
				))}
			</div>
			<p id={`cloud-${provider}-credential-note`} className="text-xs text-muted-foreground">已保存的密钥仅显示首尾摘要；留空保留，填写新值并保存即可替换。</p>
			<div className="flex flex-wrap items-center gap-2">
				<Button type="button" variant="outline" size="sm" disabled={controlsDisabled || !config.model.trim()} onClick={() => { void save() }}>保存{CLOUD_PROVIDER_LABELS[provider]}配置</Button>
				{value.hasCredentials && (confirmClear ? <>
					<span className="text-xs">清除该服务在本机保存的凭据？</span>
					<Button type="button" variant="destructive" size="sm" disabled={controlsDisabled} onClick={() => { void save(true) }}>确认清除凭据</Button>
					<Button type="button" variant="ghost" size="sm" disabled={controlsDisabled} onClick={() => setConfirmClear(false)}>保留</Button>
				</> : <Button type="button" variant="ghost" size="sm" disabled={controlsDisabled} onClick={() => setConfirmClear(true)}>清除{CLOUD_PROVIDER_LABELS[provider]}凭据</Button>)}
			</div>
			{saved && <p role="status" className="text-xs text-muted-foreground">配置已保存，可点击“测试转录”检查实际识别流程。</p>}
			{!value.hasCredentials ? <p className="text-xs text-muted-foreground">请先填写并保存凭据，再进行测试转录。</p>
				: dirty && <p className="text-xs text-muted-foreground">配置或凭据有未保存的修改，请先保存后再测试。</p>}
			<CloudAsrProviderTest key={`${provider}-${testRevision}`} config={value.config}
				disabled={disabled || !value.hasCredentials || dirty} onBusyChange={setTesting} />
		</div>
	)
}
