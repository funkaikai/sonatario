// Browser-only simulation of native CLI commands. No process or remote AI call is made.
import { AGENTS, type AgentId, type AgentStatus } from '~/lib/ai'
import type { CommandHandlerMap } from '../types'

const IDS: AgentId[] = AGENTS.map(({ id }) => id)
let dshConfigured = false
const pending = new Map<string, () => void>()

function channelSender(channel: unknown) {
	const value = channel as { id?: number } | undefined
	const id = typeof channel === 'string' && channel.startsWith('__CHANNEL__:') ? Number(channel.slice('__CHANNEL__:'.length)) : value?.id
	let index = 0
	function send(payload: unknown) {
		if (!Number.isInteger(id)) return
		const internals = (window as Window & { __TAURI_INTERNALS__?: { runCallback?: (id: number, data: unknown) => void } }).__TAURI_INTERNALS__
		internals?.runCallback?.(id!, payload)
	}
	return {
		text: (text: string) => send({ index: index++, message: { type: 'text', text } }),
		end: () => send({ index, end: true }),
	}
}

function replyTo(prompt: string) {
	if (prompt.includes('\n文稿数据（JSON）：\n')) {
		try {
			const data = JSON.parse(prompt.split('\n文稿数据（JSON）：\n')[1]) as { article?: string; articleNotes?: string; articlePart?: string; notesPart?: string }
			const text = data.article ?? data.articleNotes ?? data.articlePart ?? data.notesPart ?? ''
			return `根据当前文稿，主要内容如下：\n\n${text}\n\n（浏览器演示回复，未调用真实 Codex）`
		} catch { return '文稿演示数据无效，请重试。' }
	}
	if (prompt.startsWith('你是 Sonatario 音视频转文字软件的 Agent Harness。')) {
		// Preview-only routing fixture; never presented as a real CLI classification.
		try {
			const lines = prompt.trim().split('\n')
			const data = JSON.parse(lines[lines.length - 1] ?? '{}') as { mode?: string; text?: unknown; hasFiles?: unknown; urls?: string[]; catalog?: { entries: { index: number }[] } }
			if (data.mode === 'select') return JSON.stringify({ indices: data.catalog?.entries.slice(0, 20).map((entry) => entry.index) ?? [] })
			const text = typeof data.text === 'string' ? data.text : ''
			const transcribe = /转录|转写|字幕|转成文字|转为文字|转文字|transcrib|transcription/i.test(text)
			const unrelated = /你是谁|写代码|天气|为什么|解释|write.*code|who are you/i.test(text)
			const intent = unrelated ? 'out_of_scope' : /https?:\/\//i.test(text) || transcribe && data.hasFiles === true ? 'transcribe' : transcribe ? 'missing_source' : 'unclear'
			return JSON.stringify(intent === 'transcribe' ? { intent, plan: { summary: '转录媒体（浏览器演示）', includeFiles: data.hasFiles === true,
				sources: (data.urls ?? []).map((url) => ({ url, scope: url.includes('space.bilibili.com') ? 'collection' : 'single', instruction: '' })) } } : { intent })
		} catch { return '{"intent":"unclear"}' }
	}
	if (prompt.includes('\n转录数据（JSON）：\n')) {
		try {
			const lines = prompt.trim().split('\n')
			const data = JSON.parse(lines[lines.length - 1] ?? '{}') as { target?: string; before?: string; part?: number }
			return JSON.stringify({ text: data.target ?? '', continuesPrevious: (data.part ?? 1) > 1 && !/[。！？.!?；;\n]\s*$/u.test(data.before ?? '') })
		} catch {
			return '{}'
		}
	}
	if (/Reply with the single word OK/i.test(prompt)) return 'OK'
	if (/dictated speech/i.test(prompt)) return '我想我们应该把会议调整到周四，大家觉得怎么样？'
	if (/Question:/.test(prompt)) return '**周四。** 转写内容中提到将会议调整到周四。'
	if (/你是谁|你是誰/.test(prompt)) return '当前 Sonatario 功能只支持音视频转录。请粘贴视频链接、选择音视频文件或开始录音。\n\n（浏览器演示回复）'
	if (prompt.includes('"links"') && prompt.includes('候选')) {
		try {
			const lines = prompt.trim().split('\n')
			const data = JSON.parse(lines[lines.length - 1] ?? '{}') as { urls?: string[] }
			return JSON.stringify({ links: (data.urls ?? []).map((url) => ({ url, platform: 'direct' })) })
		} catch {
			return '{"links":[]}'
		}
	}
	if (/transcript/i.test(prompt))
		return '## 摘要\n\n团队讨论了本季度进展，决定将发布安排在**周四**。\n\n## 行动项\n\n- [ ] 准备发布说明\n- [ ] 核对更新内容\n'
	return '当前 Sonatario 功能只支持音视频转录。请粘贴视频链接、选择音视频文件或开始录音。\n\n（浏览器演示回复）'
}

export const agentHandlers: CommandHandlerMap = {
	get_dsh_api_settings: () => ({ available: true, hasApiKey: dshConfigured }),
	save_dsh_api_settings: (args) => {
		if (typeof args.apiKey !== 'string' || !args.apiKey.trim()) throw new Error('Missing API key')
		dshConfigured = true
		return { available: true, hasApiKey: dshConfigured }
	},
	clear_dsh_api_settings: () => {
		dshConfigured = false
		return { available: true, hasApiKey: dshConfigured }
	},
	detect_agents: (args): AgentStatus[] => {
		const configs = (args.configs ?? {}) as Partial<Record<AgentId, { executable?: string }>>
		return IDS.map((id) => ({
			id,
			available: id !== 'gemini',
			compatible: id !== 'gemini',
			executable: id === 'gemini' ? null : id === 'dsh' ? '/mock/bin/dsh' : configs[id]?.executable || `/mock/bin/${id}`,
			version: id === 'gemini' ? null : '浏览器演示版本',
			error: id === 'gemini' ? '未检测到（浏览器演示）' : null,
		}))
	},

	execute_agent: (args) => {
		const request = (args.request ?? {}) as { requestId?: string; agent?: AgentId; prompt?: string; timeoutMs?: number }
		const channel = channelSender(args.onEvent)
		if (!request.requestId || !request.agent || !IDS.includes(request.agent) || typeof request.prompt !== 'string' || !request.prompt.trim()) {
			channel.end()
			throw { code: 'invalid_request', message: 'Agent 请求无效。' }
		}
		if (request.agent === 'gemini') {
			channel.end()
			throw { code: 'not_installed', message: 'Gemini CLI 未安装（浏览器演示）。' }
		}
		if (request.agent === 'dsh' && !dshConfigured) {
			channel.end()
			throw { code: 'dsh_auth_required', message: '请先配置 DeepSeek API Key。' }
		}
		if (pending.has(request.requestId)) {
			channel.end()
			throw { code: 'invalid_request', message: 'Agent 请求已存在。' }
		}
		const requestId = request.requestId
		const reply = replyTo(request.prompt)
		return new Promise<string>((resolve, reject) => {
			const finish = () => {
				clearTimeout(timer)
				clearTimeout(timeout)
				pending.delete(requestId)
				channel.end()
			}
			const timer = setTimeout(() => {
				channel.text(reply)
				finish()
				resolve(reply)
			}, 160)
			const timeout = setTimeout(
				() => {
					finish()
					reject({ code: 'timeout', message: 'Agent 请求超时。' })
				},
				Math.max(1, Math.min(request.timeoutMs ?? 120_000, 600_000)),
			)
			pending.set(requestId, () => {
				finish()
				reject({ code: 'cancelled', message: '已取消 Agent 请求。' })
			})
		})
	},

	cancel_agent: (args) => {
		pending.get(String(args.requestId ?? ''))?.()
		return null
	},
}
