import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Check, ChevronDown, ExternalLink, FileText, FolderOpen, RefreshCw, Terminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AGENTS, detectAgents, hasConfiguredAgent, testConnection, type AgentConfig, type AgentId, type AgentStatus, type AiConnection } from '~/lib/ai'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Spinner } from '~/components/ui/spinner'
import { SettingsGroup, SettingsNote } from './shared'
import { CodexApiSettings } from './codex-api'

type Trial = { key: string } & ({ status: 'testing' } | { status: 'ok'; ms: number } | { status: 'error'; error: string })

function configKey(id: AgentId, config: AgentConfig) {
	return JSON.stringify([id, config.executable, config.model])
}

/** Installation probes never imply an authenticated, usable model connection. */
export function AgentConnections({ connection, onChange }: { connection: AiConnection; onChange: (connection: AiConnection) => void }) {
	const [expanded, setExpanded] = useState<AgentId | null>(null)
	const [statuses, setStatuses] = useState<{ paths: string; items: AgentStatus[] } | null>(null)
	const [checking, setChecking] = useState(false)
	const [checkError, setCheckError] = useState<string | null>(null)
	const [trials, setTrials] = useState<Partial<Record<AgentId, Trial>>>({})
	const [fileError, setFileError] = useState<string | null>(null)
	const latest = useRef(connection)
	latest.current = connection
	const changeConnection = useRef(onChange)
	changeConnection.current = onChange
	const mounted = useRef(true)
	const probeRevision = useRef(0)
	const running = useRef(new Map<AgentId, AbortController>())
	const paths = JSON.stringify(AGENTS.map(({ id }) => connection.agents[id].executable))

	useEffect(() => {
		mounted.current = true
		return () => {
			mounted.current = false
			probeRevision.current += 1
			for (const controller of running.current.values()) controller.abort()
			running.current.clear()
		}
	}, [])

	useEffect(() => {
		for (const [id, controller] of running.current) {
			if (trials[id]?.key !== configKey(id, connection.agents[id])) {
				controller.abort()
				running.current.delete(id)
			}
		}
	}, [connection, trials])

	useEffect(() => {
		for (const controller of running.current.values()) controller.abort()
		running.current.clear()
		setTrials({})
	}, [connection.agent])

	async function check() {
		const revision = ++probeRevision.current
		for (const controller of running.current.values()) controller.abort()
		running.current.clear()
		setTrials({})
		const configs = latest.current.agents
		const snapshot = JSON.stringify(AGENTS.map(({ id }) => configs[id].executable))
		setChecking(true)
		setCheckError(null)
		try {
			const items = await detectAgents(configs)
			if (mounted.current && revision === probeRevision.current) setStatuses({ paths: snapshot, items })
		} catch {
			if (mounted.current && revision === probeRevision.current) {
				setStatuses(null)
				setCheckError('无法检查本机 CLI，请稍后重新检查。')
			}
		} finally {
			if (mounted.current && revision === probeRevision.current) setChecking(false)
		}
	}

	useEffect(() => {
		if (statuses?.paths !== paths) void check()
		// Model/task changes and binding an already-detected path do not need another probe.
	}, [paths])

	function bindExecutable(id: AgentId, executable: string, select = false) {
		const current = latest.current
		const next = { ...current, agent: select ? id : current.agent,
			agents: { ...current.agents, [id]: { ...current.agents[id], executable } } }
		const previousPaths = JSON.stringify(AGENTS.map(({ id }) => current.agents[id].executable))
		const nextPaths = JSON.stringify(AGENTS.map(({ id }) => next.agents[id].executable))
		setStatuses((previous) => previous?.paths === previousPaths && previous.items.some((item) => item.id === id && item.executable === executable)
			? { ...previous, paths: nextPaths } : previous)
		changeConnection.current(next)
	}

	function update(id: AgentId, patch: Partial<AgentConfig>) {
		const current = latest.current
		running.current.get(id)?.abort()
		running.current.delete(id)
		setTrials((all) => ({ ...all, [id]: undefined }))
		onChange({ ...current, agents: { ...current.agents, [id]: { ...current.agents[id], ...patch } } })
	}

	function enablePrivateCodex(executable: string) {
		running.current.get('codex')?.abort()
		running.current.delete('codex')
		setTrials((all) => ({ ...all, codex: undefined }))
		bindExecutable('codex', executable, true)
	}

	async function chooseExecutable(id: AgentId) {
		setFileError(null)
		try {
			const selected = await open({ title: '选择 CLI 可执行文件', directory: false, multiple: false })
			if (mounted.current && typeof selected === 'string') update(id, { executable: selected })
		} catch {
			if (mounted.current) setFileError('未能打开文件选择器，请重试。')
		}
	}

	async function test(id: AgentId) {
		if (running.current.has(id)) return
		const snapshot = latest.current
		const snapshotPaths = JSON.stringify(AGENTS.map(({ id }) => snapshot.agents[id].executable))
		const detected = statuses?.paths === snapshotPaths ? statuses.items.find((item) => item.id === id) : undefined
		if (!detected?.available || !detected.compatible || !detected.executable) return
		const key = configKey(id, snapshot.agents[id])
		const controller = new AbortController()
		running.current.set(id, controller)
		setTrials((all) => ({ ...all, [id]: { key, status: 'testing' } }))
		try {
			const tested = { ...snapshot, agent: id, agents: { ...snapshot.agents, [id]: { ...snapshot.agents[id], executable: detected.executable } } }
			const result = await testConnection(tested, controller.signal)
			if (!mounted.current || controller.signal.aborted || configKey(id, latest.current.agents[id]) !== key) return
			const bind = result.ok && snapshot.agent === id && latest.current.agent === id
			const resultKey = bind ? configKey(id, tested.agents[id]) : key
			setTrials((all) => ({ ...all, [id]: result.ok ? { key: resultKey, status: 'ok', ms: result.ms } : { key, status: 'error', error: result.error } }))
			if (bind && latest.current.agents[id].executable !== detected.executable) bindExecutable(id, detected.executable)
		} catch {
			if (mounted.current && !controller.signal.aborted && configKey(id, latest.current.agents[id]) === key) {
				setTrials((all) => ({ ...all, [id]: { key, status: 'error', error: '测试调用失败，请检查 CLI 登录与模型配置。' } }))
			}
		} finally {
			if (running.current.get(id) === controller) running.current.delete(id)
		}
	}

	return (
		<SettingsGroup
			title={
				<span className="flex items-center justify-between gap-3">
					<span>你的 CLI Agent</span>
					<Button
						variant="ghost"
						size="sm"
						className="h-7 gap-1.5 px-1.5 text-xs text-muted-foreground"
						onClick={() => void check()}
						disabled={checking}>
						{checking ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
						重新检查
					</Button>
				</span>
			}
			description="CLI Agent 为可选配置，链接、分享文案、本地文件和录音均可直接转录。配置后启用意图判断和校对整理。Codex 可在这里配置 API Key 和 Base URL；其他 CLI 使用各自的认证与模型配置。">
			{AGENTS.map((agent) => {
				const config = connection.agents[agent.id]
				const detected = statuses?.paths === paths ? statuses.items.find(({ id }) => id === agent.id) : undefined
				const trial = trials[agent.id]?.key === configKey(agent.id, config) ? trials[agent.id] : undefined
				const usable = Boolean(detected?.available && detected.compatible && detected.executable && !checking)
				const selected = connection.agent === agent.id
				const detail =
					trial?.status === 'testing'
						? '正在测试调用…'
						: !detected
							? checking
								? '正在检查…'
								: '尚未检查'
							: !detected.available
								? detected.error || '未检测到'
								: !detected.compatible
									? detected.error || '当前版本不兼容'
									: trial?.status === 'ok'
										? `测试通过 · ${trial.ms} ms`
										: trial?.status === 'error'
											? '测试失败'
											: '已检测到，尚未测试'
				return (
					<div key={agent.id}>
						<div className="flex min-h-[76px] items-center gap-3 px-4 py-3">
							<Terminal className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
							<div className="min-w-0 flex-1">
								<div className="flex items-center gap-2 text-sm">
									<span>{agent.name}</span>
									{selected && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">默认</span>}
								</div>
								<p
									className={`mt-0.5 text-xs ${trial?.status === 'ok' && usable ? 'text-success' : 'text-muted-foreground'}`}
									role="status"
									aria-label={`${agent.name}状态`}>
									{detail}
								</p>
							</div>
							<Button
								variant={selected ? 'secondary' : 'ghost'}
								size="sm"
								className="rounded-full text-xs"
								aria-label={`将 ${agent.name} 设为默认`}
								aria-pressed={selected}
								disabled={!usable || selected && Boolean(config.executable.trim())}
								onClick={() => { if (detected?.executable) bindExecutable(agent.id, detected.executable, true) }}>
								{selected && config.executable.trim() ? <Check className="h-3.5 w-3.5" /> : selected ? '启用' : '设为默认'}
							</Button>
							<Button
								variant="outline"
								size="sm"
								className="rounded-full text-xs"
								aria-label={`配置 ${agent.name}`}
								aria-expanded={expanded === agent.id}
								onClick={() => {
									setExpanded(expanded === agent.id ? null : agent.id)
									setFileError(null)
								}}>
								{detected?.available ? '管理' : '设置'}
								<ChevronDown className="h-3.5 w-3.5" />
							</Button>
						</div>
						{expanded === agent.id && (
							<div className="space-y-3 border-t border-border/40 bg-muted/20 px-4 py-4" aria-label={`${agent.name}配置`}>
								<div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
									<span>{detected?.version || '版本待检测'}</span>
									<Button variant="link" size="sm" className="h-6 px-0 text-xs" onClick={() => void openUrl(agent.installUrl)}>
										安装与登录说明
										<ExternalLink className="h-3 w-3" />
									</Button>
								</div>
								{agent.id === 'codex' ? (
									<CodexApiSettings onSaved={enablePrivateCodex} />
								) : (
									<p className="text-xs text-muted-foreground">{agent.loginHint}</p>
								)}
								<div className="space-y-1.5">
									<label htmlFor={`agent-path-${agent.id}`} className="text-xs font-medium">
										CLI 可执行文件
									</label>
									<div className="flex gap-2">
										<Input
											id={`agent-path-${agent.id}`}
											value={config.executable}
											readOnly
											placeholder={detected?.executable || `自动查找 ${agent.command}`}
											className="min-w-0 rounded-lg text-xs"
										/>
										<Button
											variant="outline"
											size="sm"
											aria-label={`选择 ${agent.name} 可执行文件`}
											onClick={() => void chooseExecutable(agent.id)}>
											<FolderOpen className="h-3.5 w-3.5" />
											选择
										</Button>
										{config.executable && (
											<Button variant="ghost" size="sm" onClick={() => update(agent.id, { executable: '' })}>
												自动检测
											</Button>
										)}
									</div>
								</div>
								<div className="space-y-1.5">
									<label htmlFor={`agent-model-${agent.id}`} className="text-xs font-medium">
										模型（可选）
									</label>
									<Input
										id={`agent-model-${agent.id}`}
										value={config.model}
										onChange={(event) => update(agent.id, { model: event.target.value })}
										maxLength={256}
										placeholder="沿用 CLI 默认模型"
										className="rounded-lg text-xs"
									/>
								</div>
								<div className="flex items-center gap-3">
									<Button
										variant="outline"
										size="sm"
										className="rounded-lg"
										onClick={() => void test(agent.id)}
										disabled={!usable || trial?.status === 'testing'}>
										{trial?.status === 'testing' && <Spinner className="h-3.5 w-3.5" />}测试 {agent.name}
									</Button>
									<span className="text-[11px] text-muted-foreground">发送一条简短测试，可能使用 CLI 账号额度。</span>
								</div>
								{trial?.status === 'error' && (
									<p role="alert" className="text-xs break-words text-destructive">
										{trial.error}
									</p>
								)}
								{fileError && (
									<p role="alert" className="text-xs text-destructive">
										{fileError}
									</p>
								)}
							</div>
						)}
					</div>
				)
			})}
			<div className="flex min-h-[76px] items-center gap-3 px-4 py-3">
				<FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
				<div className="min-w-0 flex-1">
					<p className="text-sm">不使用 CLI Agent</p>
					<p className="mt-0.5 text-xs text-muted-foreground">跳过校对整理，直接阅读原始转录。</p>
				</div>
				<Button variant={!connection.agent ? 'secondary' : 'ghost'} size="sm" className="rounded-full text-xs"
					aria-label="不使用 CLI Agent" aria-pressed={!connection.agent} disabled={!connection.agent}
					onClick={() => onChange({ ...latest.current, agent: null })}>
					{!connection.agent ? <Check className="h-3.5 w-3.5" /> : '选择'}
				</Button>
			</div>
			{checkError && (
				<p role="alert" className="px-4 py-3 text-xs text-destructive">
					{checkError}
				</p>
			)}
			<SettingsNote>
				{!connection.agent && <span className="mb-1 block text-foreground">尚未选择默认 Agent。</span>}
				{connection.agent && !hasConfiguredAgent(connection) && <span className="mb-1 block text-foreground">尚未配置 CLI Agent，转录完成后仅展示原文。</span>}
				链接、文件与录音的语音识别无需配置 Agent。绑定默认 Agent 后才会使用 CLI 进行意图判断和自动校对整理，CLI 仍可能连接远端模型。
			</SettingsNote>
		</SettingsGroup>
	)
}
