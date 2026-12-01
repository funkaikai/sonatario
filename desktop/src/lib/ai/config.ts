/** The pre-3.2 shape of `summarize.llm`, kept only for migration. */
export interface LegacyLlmConfig {
	platform?: string
	enabled?: boolean
	model?: string
	prompt?: string
	contextTokens?: number
	maxTokens?: number
	claudeApiKey?: string
	ollamaBaseUrl?: string
	openaiBaseUrl?: string
	openaiApiKey?: string
}

export type AgentId = 'dsh' | 'claude' | 'codex' | 'gemini' | 'opencode'

export const BUNDLED_DSH = 'bundled:dsh'

/** 安装、登录与模型服务配置由各 CLI 管理；这里仅保存应用的选择和覆盖值。 */
export interface AgentConfig {
	executable: string
	model: string
}

export const AGENTS = [
	{
		id: 'dsh',
		name: 'DeepSeek Harness (DSH)',
		command: 'dsh',
		installUrl: 'https://github.com/deepseek-ai/deepseek-harness',
		loginHint: '填写 DeepSeek API Key 后使用。',
	},
	{
		id: 'claude',
		name: 'Claude Code',
		command: 'claude',
		installUrl: 'https://code.claude.com/docs/en/setup',
		loginHint: '在终端运行 claude，按提示完成登录。',
	},
	{ id: 'codex', name: 'Codex', command: 'codex', installUrl: 'https://developers.openai.com/codex/cli/', loginHint: '在终端运行 codex login，完成登录。' },
	{
		id: 'gemini',
		name: 'Gemini CLI',
		command: 'gemini',
		installUrl: 'https://geminicli.com/docs/get-started/installation/',
		loginHint: '在终端运行 gemini，按提示完成登录。',
	},
	{
		id: 'opencode',
		name: 'OpenCode',
		command: 'opencode',
		installUrl: 'https://opencode.ai/docs/',
		loginHint: '在终端运行 opencode auth login，配置服务商。',
	},
] as const satisfies ReadonlyArray<{ id: AgentId; name: string; command: string; installUrl: string; loginHint: string }>

export function isAgentId(value: unknown): value is AgentId {
	return AGENTS.some((agent) => agent.id === value)
}

export interface AiConnection {
	agent: AgentId | null
	contextTokens: number
	agents: Record<AgentId, AgentConfig>
}

/** A preferred/default CLI or an installation probe alone does not opt into automatic text processing. */
export function hasConfiguredAgent(connection?: {
	agent?: string | null
	agents?: Partial<Record<AgentId, Partial<AgentConfig>>>
} | null): boolean {
	if (!isAgentId(connection?.agent)) return false
	const executable = connection.agents?.[connection.agent]?.executable
	if (connection.agent === 'dsh') return executable === BUNDLED_DSH
	return typeof executable === 'string' && Boolean(executable.trim())
}

export interface AiTask {
	enabled: boolean
	/** A preset id from `presets`, or `custom` once the prompt was edited. */
	preset: string
	prompt: string
}

export interface AiSettings {
	version: 2
	connection: AiConnection
	tasks: {
		summary: AiTask & { autoOnFinish: boolean }
		dictation: AiTask
	}
}

export const PLACEHOLDERS = {
	transcript: '{transcript}',
	text: '{text}',
	language: '{language}',
	speakers: '{speakers}',
} as const

const RULE = 'Output only the requested content. No introductions, explanations, or commentary.'

export interface Preset {
	id: string
	task: 'summary' | 'dictation'
	prompt: string
}

/** Starting points. Picking one fills the prompt; editing the prompt makes it "custom". */
export const presets: Preset[] = [
	{
		id: 'summary',
		task: 'summary',
		prompt: `${RULE}\n\nWrite a concise summary of this transcript in {language} using markdown. Include:\n- A short overview paragraph\n- 3-5 key takeaways as bullet points\n- Action items as a checklist if there are any\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'meeting-notes',
		task: 'summary',
		prompt: `${RULE}\n\nTurn this transcript into structured meeting notes in {language} using markdown. Include:\n- **Topics discussed** as headings\n- Key points under each topic\n- **Decisions** highlighted in bold\n- **Action items** as a checklist at the end\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'tldr',
		task: 'summary',
		prompt: `${RULE}\n\nWrite a TL;DR of this transcript in {language} using markdown. Start with a one-paragraph overview, then list the 3-5 most important takeaways as bold bullet points.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'translate',
		task: 'summary',
		prompt: `${RULE}\n\nTranslate this transcript into {language} (the current app language). Preserve the original structure and formatting. Use markdown headings and paragraphs. Do not wrap the output in fenced code blocks.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'article',
		task: 'summary',
		prompt: `${RULE}\n\nRewrite this transcript as a clean, well-structured article in {language}. Use markdown headings and paragraphs.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'punctuation',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Fix punctuation, capitalization and obvious speech-to-text mistakes. Keep every word and the original language; do not add, remove, translate, summarize or rephrase anything. Return the corrected text only.\n\n"""\n{text}\n"""`,
	},
	{
		id: 'formal',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Rewrite it as polished, formal prose in the same language, keeping the meaning and every fact. Return the text only.\n\n"""\n{text}\n"""`,
	},
	{
		id: 'casual',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Make it read like a relaxed chat message in the same language, keeping the meaning. Return the text only.\n\n"""\n{text}\n"""`,
	},
]

export function presetPrompt(id: string) {
	return presets.find((preset) => preset.id === id)?.prompt ?? ''
}

export const DEFAULT_AI: AiSettings = {
	version: 2,
	connection: {
		agent: 'dsh',
		contextTokens: 65_536,
		agents: {
			dsh: { executable: '', model: '' },
			claude: { executable: '', model: '' },
			codex: { executable: '', model: '' },
			gemini: { executable: '', model: '' },
			opencode: { executable: '', model: '' },
		},
	},
	tasks: {
		summary: { enabled: false, autoOnFinish: false, preset: 'summary', prompt: presetPrompt('summary') },
		dictation: { enabled: false, preset: 'punctuation', prompt: presetPrompt('punctuation') },
	},
}

/** Old `%s` prompts become `{transcript}` or `{text}`; anything else is left alone. */
export function modernizePrompt(prompt: string, task: 'summary' | 'dictation') {
	return prompt.replace(/%s/g, task === 'summary' ? PLACEHOLDERS.transcript : PLACEHOLDERS.text)
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function contextBudget(value: unknown) {
	return typeof value === 'number' && Number.isFinite(value) && value >= 4_096 && value <= 1_048_576 ? Math.floor(value) : DEFAULT_AI.connection.contextTokens
}

function normalizeTask(value: unknown, fallback: AiTask): AiTask {
	const task = record(value)
	return {
		enabled: typeof task.enabled === 'boolean' ? task.enabled : fallback.enabled,
		preset: typeof task.preset === 'string' && task.preset ? task.preset : fallback.preset,
		prompt: typeof task.prompt === 'string' ? task.prompt : fallback.prompt,
	}
}

/** 旧配置仅迁移任务和预算；HTTP 凭据和模型名称不能成为 CLI 配置。 */
export function migrateLegacy(legacy: unknown, autoSummarizeOnFinish = false): AiSettings {
	const old = record(legacy)
	const prompt = typeof old.prompt === 'string' && old.prompt.trim() ? modernizePrompt(old.prompt, 'summary') : presetPrompt('summary')
	const isDefault = presets.some((preset) => preset.task === 'summary' && preset.prompt === prompt)
	return {
		version: 2,
		connection: {
			...DEFAULT_AI.connection,
			contextTokens: contextBudget(old.contextTokens),
			agents: structuredClone(DEFAULT_AI.connection.agents),
		},
		tasks: {
			summary: {
				enabled: old.enabled === true,
				autoOnFinish: old.enabled === true && autoSummarizeOnFinish,
				preset: isDefault ? 'summary' : 'custom',
				prompt,
			},
			dictation: { ...DEFAULT_AI.tasks.dictation, enabled: old.enabled === true },
		},
	}
}

/** Normalize every read, including already-persisted `ai` values and external config edits. */
export function normalizeAiSettings(value: unknown, legacy?: unknown, autoSummarizeOnFinish = false): AiSettings {
	const current = record(value)
	if (!Object.keys(current).length) return migrateLegacy(legacy, autoSummarizeOnFinish)
	const connection = record(current.connection)
	const tasks = record(current.tasks)
	const summary = normalizeTask(tasks.summary, DEFAULT_AI.tasks.summary)
	const summaryOptions = record(tasks.summary)
	const savedAgents = current.version === 2 ? record(connection.agents) : {}
	const agents = Object.fromEntries(
		AGENTS.map(({ id }) => {
			const saved = record(savedAgents[id])
			if (id === 'dsh') return [id, { executable: saved.executable === BUNDLED_DSH ? BUNDLED_DSH : '', model: '' }]
			return [
				id,
				{
					executable: typeof saved.executable === 'string' ? saved.executable : '',
					model: typeof saved.model === 'string' ? saved.model : '',
				},
			]
		}),
	) as Record<AgentId, AgentConfig>
	return {
		version: 2,
		connection: {
			// 保留已保存的选择或明确清除；首次配置、旧 HTTP 配置和无效值使用默认 CLI。
			agent: current.version === 2 && (isAgentId(connection.agent) || connection.agent === null) ? connection.agent : DEFAULT_AI.connection.agent,
			contextTokens: contextBudget(connection.contextTokens),
			agents,
		},
		tasks: {
			summary: { ...summary, autoOnFinish: typeof summaryOptions.autoOnFinish === 'boolean' ? summaryOptions.autoOnFinish : false },
			dictation: normalizeTask(tasks.dictation, DEFAULT_AI.tasks.dictation),
		},
	}
}
