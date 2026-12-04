import { Channel, invoke } from '@tauri-apps/api/core'
import { BUNDLED_DSH, isAgentId, type AgentConfig, type AgentId, type AiConnection } from './config'
import { MAX_PROMPT_BYTES, utf8Bytes } from './text'
import { parseArticleId } from '../article-identity'

export { chunkLines, countBodyPlaceholders, fillPrompt, inputBudgetBytes, outputTokens, utf8Bytes } from './text'

export interface AgentStatus {
	id: AgentId
	available: boolean
	compatible: boolean
	executable: string | null
	version: string | null
	error: string | null
}

export interface AgentEvent {
	type: 'text'
	text: string
}

export interface AiClient {
	ask(prompt: string, signal?: AbortSignal): Promise<string>
	/** 由 CLI 提供文本增量或完整块，最终结果以命令完成为准。 */
	stream(prompt: string, onToken: (text: string) => void, signal?: AbortSignal): Promise<string>
}

const ERROR_MESSAGES: Record<string, string> = {
	not_selected: '请先在设置 → AI 中选择默认 CLI Agent。',
	not_installed: '未检测到 CLI，请先安装或选择正确的可执行文件。',
	invalid_path: 'CLI 路径无效，请重新选择可执行文件。',
	incompatible: '当前 CLI 版本不支持所需的受限运行方式，请查看设置。',
	auth_required: 'CLI 需要登录，请在终端完成登录后重试。',
	dsh_auth_required: '请在设置 → AI 中填写有效的 DeepSeek API Key。',
	permission_denied: 'CLI 拒绝了本次文本任务所需的权限，请检查 CLI 配置。',
	spawn_failed: 'CLI 启动失败，请检查可执行文件与运行环境。',
	execution_failed: 'CLI 调用失败，请检查登录状态、模型配置、账号额度与网络后重试。',
	timeout: 'CLI 请求超时，请稍后重试。',
	cancelled: '已取消 CLI 请求。',
	output_limit: 'CLI 返回内容过长，已停止请求。',
	protocol_error: 'CLI 返回格式无法识别，请检查版本后重试。',
	empty_result: 'CLI 未返回有效文本，请重试。',
	invalid_request: 'CLI 请求配置无效，请检查设置和输入。',
}

export class AgentError extends Error {
	constructor(public readonly code: string) {
		super(Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code] : ERROR_MESSAGES.execution_failed)
		this.name = 'AgentError'
	}
}

/** 原生错误的自由文本不回显，防止异常 stderr、凭据或任务正文进入界面和日志。 */
function nativeError(cause: unknown): AgentError {
	if (cause instanceof AgentError) return cause
	let value = cause
	if (typeof value === 'string') {
		try {
			value = JSON.parse(value)
		} catch {
			return new AgentError('execution_failed')
		}
	}
	const code = value && typeof value === 'object' && 'code' in value ? value.code : null
	return new AgentError(typeof code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, code) ? code : 'execution_failed')
}

export function validateConnection(connection: AiConnection): asserts connection is AiConnection & { agent: AgentId } {
	if (!isAgentId(connection?.agent)) throw new AgentError('not_selected')
	const config = connection.agents?.[connection.agent]
	if (!config || typeof config.executable !== 'string' || typeof config.model !== 'string') throw new AgentError('invalid_request')
	if (connection.agent === 'dsh' && config.executable !== BUNDLED_DSH) throw new AgentError('dsh_auth_required')
	if (config.executable.length > 4096 || config.executable.includes('\0')) throw new AgentError('invalid_path')
	if (config.model.length > 256 || /[\0\r\n]/.test(config.model)) throw new AgentError('invalid_request')
}

export async function detectAgents(configs: Record<AgentId, AgentConfig>): Promise<AgentStatus[]> {
	try {
		return await invoke<AgentStatus[]>('detect_agents', { configs })
	} catch (cause) {
		throw nativeError(cause)
	}
}

const REQUEST_TIMEOUT_MS = 300_000
const MAX_RESULT_BYTES = 2 * 1024 * 1024

class CliAgent implements AiClient {
	private readonly connection: AiConnection

	constructor(connection: AiConnection, private readonly articleId?: string) {
		// A submitted task keeps its selected CLI even if settings change while it is queued.
		this.connection = structuredClone(connection)
	}

	ask(prompt: string, signal?: AbortSignal) {
		return this.run(prompt, () => {}, signal)
	}

	stream(prompt: string, onToken: (text: string) => void, signal?: AbortSignal) {
		return this.run(prompt, onToken, signal)
	}

	private async run(prompt: string, onToken: (text: string) => void, signal?: AbortSignal): Promise<string> {
		if (signal?.aborted) throw new AgentError('cancelled')
		validateConnection(this.connection)
		if (this.articleId !== undefined && !parseArticleId(this.articleId)) throw new AgentError('invalid_request')
		if (typeof prompt !== 'string' || !prompt.trim() || utf8Bytes(prompt) > MAX_PROMPT_BYTES) {
			throw new AgentError('invalid_request')
		}
		const { agent, agents } = this.connection
		const { executable, model } = agents[agent]
		const requestId = crypto.randomUUID()
		const onEvent = new Channel<AgentEvent>()
		let active = true
		let submitted = false
		let cancelSent = false
		let received = 0
		let rejectInterrupted!: (error: AgentError) => void
		const interrupted = new Promise<never>((_, reject) => {
			rejectInterrupted = reject
		})
		// IPC can fail synchronously during dispatch, before it joins the race below.
		void interrupted.catch(() => {})
		const cancel = () => {
			if (submitted && !cancelSent) {
				cancelSent = true
				void invoke('cancel_agent', { requestId }).catch(() => {})
			}
		}
		const stop = (code: string) => {
			if (!active) return
			active = false
			cancel()
			rejectInterrupted(new AgentError(code))
		}
		const abort = () => stop('cancelled')
		onEvent.onmessage = (event) => {
			if (!active || signal?.aborted) return
			if (!event || event.type !== 'text' || typeof event.text !== 'string') return stop('protocol_error')
			received += utf8Bytes(event.text)
			if (received > MAX_RESULT_BYTES) return stop('output_limit')
			try {
				onToken(event.text)
			} catch {
				stop('protocol_error')
			}
		}
		signal?.addEventListener('abort', abort, { once: true })
		const timer = setTimeout(() => stop('timeout'), REQUEST_TIMEOUT_MS)
		try {
			if (signal?.aborted) throw new AgentError('cancelled')
			const execution = invoke<string>('execute_agent', {
				request: { requestId, agent, executable: executable.trim(), model: model.trim(), prompt, timeoutMs: REQUEST_TIMEOUT_MS,
					...(this.articleId ? { articleId: this.articleId } : {}) },
				onEvent,
			})
			submitted = true
			// Cancellation may occur synchronously while the IPC call is being dispatched.
			if (!active || signal?.aborted) {
				abort()
				cancel()
			}
			const result = await Promise.race([execution, interrupted])
			if (signal?.aborted) throw new AgentError('cancelled')
			if (typeof result !== 'string') throw new AgentError('protocol_error')
			if (utf8Bytes(result) > MAX_RESULT_BYTES) throw new AgentError('output_limit')
			if (!result.trim()) throw new AgentError('empty_result')
			return result
		} catch (cause) {
			throw nativeError(cause)
		} finally {
			active = false
			clearTimeout(timer)
			signal?.removeEventListener('abort', abort)
			onEvent.onmessage = () => {}
		}
	}
}

export function createClient(connection: AiConnection, articleId?: string): AiClient {
	return new CliAgent(connection, articleId)
}

/** 仅由用户主动触发；使用同一受限适配器发送固定短文本。 */
export async function testConnection(
	connection: AiConnection,
	signal?: AbortSignal,
): Promise<{ ok: true; ms: number; reply: string } | { ok: false; error: string }> {
	const started = performance.now()
	try {
		const reply = await createClient(connection).ask('Reply with the single word OK.', signal)
		if (!/^OK[.!。！]?$/i.test(reply.trim())) throw new AgentError('protocol_error')
		return { ok: true, ms: Math.round(performance.now() - started), reply: reply.trim().slice(0, 40) }
	} catch (cause) {
		return { ok: false, error: nativeError(cause).message }
	}
}
