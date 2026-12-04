import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENTS, BUNDLED_DSH, DEFAULT_AI, hasConfiguredAgent, migrateLegacy, modernizePrompt, normalizeAiSettings, presetPrompt, type AiConnection } from './config'
import {
	AgentError,
	chunkLines,
	countBodyPlaceholders,
	createClient,
	detectAgents,
	fillPrompt,
	inputBudgetBytes,
	testConnection,
	type AgentEvent,
} from './client'

const { invokeMock, channels } = vi.hoisted(() => ({
	invokeMock: vi.fn(),
	channels: [] as Array<{ onmessage: (event: AgentEvent) => void }>,
}))
vi.mock('@tauri-apps/api/core', () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
	Channel: class {
		onmessage = (_event: AgentEvent) => {}
		constructor() {
			channels.push(this)
		}
	},
}))

const connection: AiConnection = { ...DEFAULT_AI.connection, agent: 'claude' }
function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (cause: unknown) => void
	const promise = new Promise<T>((done, fail) => {
		resolve = done
		reject = fail
	})
	return { promise, resolve, reject }
}

afterEach(() => {
	invokeMock.mockReset()
	channels.length = 0
	vi.useRealTimers()
})

describe('CLI configuration migration', () => {
	it('requires an explicitly bound selected CLI before automatic text processing', () => {
		const settings = structuredClone(DEFAULT_AI)
		expect(hasConfiguredAgent(settings.connection)).toBe(false)
		settings.connection.agents.claude.executable = '/configured/claude'
		expect(hasConfiguredAgent(settings.connection)).toBe(false)
		settings.connection.agents.dsh.executable = BUNDLED_DSH
		expect(hasConfiguredAgent(settings.connection)).toBe(true)
		settings.connection.agent = null
		expect(hasConfiguredAgent(settings.connection)).toBe(false)
		expect(hasConfiguredAgent({ agent: 'unknown' })).toBe(false)
		expect(hasConfiguredAgent({ agent: 'codex', agents: { codex: { executable: ' ' } } })).toBe(false)
		expect(hasConfiguredAgent(undefined)).toBe(false)
	})

	it('defaults to the bundled DSH without enabling AI tasks or populating credentials', () => {
		expect(migrateLegacy(null)).toEqual(DEFAULT_AI)
		expect(normalizeAiSettings(undefined)).toEqual(DEFAULT_AI)
		expect(DEFAULT_AI.connection.agent).toBe('dsh')
		expect(DEFAULT_AI.connection.agents.dsh).toEqual({ executable: '', model: '' })
		expect(DEFAULT_AI.tasks.summary.enabled).toBe(false)
		expect(DEFAULT_AI.tasks.summary.autoOnFinish).toBe(false)
		expect(DEFAULT_AI.tasks.dictation.enabled).toBe(false)
		expect(AGENTS.map(({ id }) => id)).toEqual(['dsh', 'claude', 'codex', 'gemini', 'opencode'])
	})

	it('ignores DSH executable and model overrides and avoids submitting text before API setup', async () => {
		const settings = structuredClone(DEFAULT_AI)
		settings.connection.agents.dsh = { executable: '/custom/dsh', model: 'custom' }
		const normalized = normalizeAiSettings(settings)
		expect(normalized.connection.agents.dsh).toEqual(DEFAULT_AI.connection.agents.dsh)
		expect(hasConfiguredAgent(settings.connection)).toBe(false)
		await expect(createClient(normalized.connection).ask('Hello')).rejects.toMatchObject({ code: 'dsh_auth_required' })
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('keeps legacy task customizations and budget without copying HTTP credentials or models', () => {
		const migrated = migrateLegacy(
			{
				platform: 'ollama',
				enabled: true,
				model: 'llama3',
				prompt: 'Summarize: %s',
				ollamaBaseUrl: 'http://box:11434',
				openaiApiKey: 'private-placeholder',
				contextTokens: 8192,
			},
			true,
		)
		expect(migrated.version).toBe(2)
		expect(migrated.connection).toEqual({ ...DEFAULT_AI.connection, contextTokens: 8192 })
		expect(migrated.tasks.summary).toEqual({ enabled: true, autoOnFinish: true, preset: 'custom', prompt: 'Summarize: {transcript}' })
		expect(migrated.tasks.dictation).toEqual({ enabled: true, preset: 'punctuation', prompt: presetPrompt('punctuation') })
		expect(JSON.stringify(migrated)).not.toMatch(/private-placeholder|llama3|11434/)
	})

	it('normalizes the existing ai key rather than treating it as a new fallback', () => {
		const migrated = normalizeAiSettings({
			connection: { platform: 'claude', model: 'old-api-model', contextTokens: 32768, claudeApiKey: 'private-placeholder' },
			tasks: {
				summary: { enabled: true, autoOnFinish: true, preset: 'custom', prompt: 'My summary {transcript}' },
				dictation: { enabled: false, preset: 'custom', prompt: 'Fix {text}' },
			},
		})
		expect(migrated.connection.agent).toBe('dsh')
		expect(migrated.connection.contextTokens).toBe(32768)
		expect(migrated.tasks.summary.prompt).toBe('My summary {transcript}')
		expect(migrated.tasks.summary.autoOnFinish).toBe(true)
		expect(migrated.tasks.dictation.prompt).toBe('Fix {text}')
		expect(JSON.stringify(migrated)).not.toMatch(/private-placeholder|old-api-model/)
	})

	it('preserves valid CLI choices and separate config and drops unknown fields', () => {
		const original = {
			...DEFAULT_AI,
			connection: { ...connection, agents: { ...connection.agents, claude: { executable: '/opt/my claude', model: 'custom-model' } }, apiKey: 'discard' },
		}
		const normalized = normalizeAiSettings(original)
		expect(normalized.connection).toMatchObject({ agent: 'claude', agents: { claude: { executable: '/opt/my claude', model: 'custom-model' } } })
		expect(normalizeAiSettings(normalized)).toEqual(normalized)
		expect(JSON.stringify(normalized)).not.toContain('discard')
	})

	it('preserves every valid saved agent and an explicitly cleared selection', () => {
		for (const agent of ['dsh', 'claude', 'codex', 'gemini', 'opencode', null] as const) {
			const saved = { ...DEFAULT_AI, connection: { ...DEFAULT_AI.connection, agent } }
			expect(normalizeAiSettings(saved).connection.agent).toBe(agent)
		}
	})

	it('uses the default DSH choice for missing or invalid saved selections', () => {
		for (const agent of [undefined, 'unknown', 1, false]) {
			expect(normalizeAiSettings({ version: 2, connection: { agent } }).connection.agent).toBe('dsh')
		}
	})

	it('handles malformed/external configuration using defaults without enabling AI tasks', () => {
		const normalized = normalizeAiSettings({
			version: 2,
			connection: { agent: 'unknown', contextTokens: -1, agents: { codex: { model: 1, executable: false } } },
			tasks: { summary: { enabled: 'true', prompt: null }, dictation: [] },
		})
		expect(normalized).toEqual(DEFAULT_AI)
		expect(migrateLegacy({ platform: 'claude', enabled: false, prompt: '' }, true).tasks.summary.autoOnFinish).toBe(false)
		expect(modernizePrompt('a %s b', 'dictation')).toBe('a {text} b')
	})
})

describe('text budget and prompts', () => {
	it('fills placeholders and keeps old %s support', () => {
		expect(fillPrompt('{language}: {transcript} / {speakers}', { transcript: 'hi', language: 'Hebrew', speakers: 'A, B' })).toBe('Hebrew: hi / A, B')
		expect(fillPrompt('old %s', { text: 'hi' })).toBe('old hi')
		expect(fillPrompt('{text}', { transcript: 'hi' })).toBe('hi')
	})

	it('inserts transcript and metadata literally without re-expanding placeholders or dollar patterns', () => {
		const body = "$& $` $' %s {transcript} {text} {language} {speakers}"
		expect(
			fillPrompt('%s|{transcript}|{text}|{language}|{speakers}', {
				transcript: body,
				language: '{text}',
				speakers: '%s {language}',
			}),
		).toBe(`${body}|${body}|${body}|{text}|%s {language}`)
	})

	it('budgets every repeated body placeholder, including legacy and dictation aliases', () => {
		const template = 'Read {transcript}, compare {text}, revisit %s.'
		const chunks = chunkLines(['文字🙂'.repeat(5000)], template, 4096)
		expect(countBodyPlaceholders(template)).toBe(3)
		expect(chunks.length).toBeGreaterThan(1)
		for (const transcript of chunks) {
			expect(new TextEncoder().encode(fillPrompt(template, { transcript })).length).toBeLessThanOrEqual(inputBudgetBytes(4096))
		}
	})

	it('uses the original template count when an expanded frame contains literal speaker placeholders', () => {
		const template = '{speakers}: {transcript} / {transcript}'
		const values = { speakers: '{text} %s $&' }
		const frame = fillPrompt(template, { ...values, transcript: '' })
		const chunks = chunkLines(['🙂'.repeat(5000)], frame, 4096, countBodyPlaceholders(template))
		for (const transcript of chunks) {
			const prompt = fillPrompt(template, { ...values, transcript })
			expect(prompt).toContain('{text} %s $&')
			expect(new TextEncoder().encode(prompt).length).toBeLessThanOrEqual(inputBudgetBytes(4096))
		}
	})

	it('splits between lines and measures Chinese input as UTF-8', () => {
		expect(chunkLines(['one', 'two'], '{transcript}', 4096)).toEqual(['one\ntwo'])
		const lines = Array.from({ length: 200 }, (_, i) => `line ${i} ${'字'.repeat(100)}`)
		const chunks = chunkLines(lines, '', 4096)
		expect(chunks.length).toBeGreaterThan(1)
		expect(chunks.join('\n')).toBe(lines.join('\n'))
		for (const chunk of chunks) expect(new TextEncoder().encode(chunk).length).toBeLessThanOrEqual(inputBudgetBytes(4096))
	})

	it('caps the transport budget even when the CLI has a large context window', () => {
		expect(inputBudgetBytes(1_048_576)).toBeLessThan(1024 * 1024)
	})

	it('splits one oversized Chinese/emoji paragraph without breaking Unicode code points', () => {
		const line = '文字🧑🏽‍💻'.repeat(5000)
		const template = 'Summarize: '
		const chunks = chunkLines([line], template, 4096)
		expect(chunks.length).toBeGreaterThan(1)
		expect(chunks.join('')).toBe(line)
		for (const chunk of chunks) {
			expect(new TextEncoder().encode(template + chunk).length).toBeLessThanOrEqual(inputBudgetBytes(4096))
			expect(new TextDecoder().decode(new TextEncoder().encode(chunk))).toBe(chunk)
		}
	})

	it('keeps adjacent normal lines when a huge paragraph has to be split', () => {
		const line = '字'.repeat(8000)
		const chunks = chunkLines(['before', line, 'after'], '', 4096)
		expect(chunks[0]).toBe('before')
		expect(chunks.slice(1).join('')).toBe(line + '\nafter')
		for (const chunk of chunks) expect(new TextEncoder().encode(chunk).length).toBeLessThanOrEqual(inputBudgetBytes(4096))
	})

	it('rejects a prompt that leaves no room for transcript text', () => {
		expect(() => chunkLines(['hello'], 'x'.repeat(inputBudgetBytes(4096)), 4096)).toThrow('提示词过长')
	})
})

describe('CLI IPC client', () => {
	it('freezes article attribution per client and leaves global requests unattributed', async () => {
		const one = '11111111-1111-4111-8111-111111111111'
		const two = '22222222-2222-4222-8222-222222222222'
		invokeMock.mockResolvedValue('Answer')
		const first = createClient(connection, one)
		await Promise.all([first.ask('part 1'), createClient(connection, two).ask('other article')])
		await first.ask('part 2')
		await createClient(connection).ask('global test')
		expect(invokeMock.mock.calls.map(([, args]) => args.request.articleId)).toEqual([one, two, one, undefined])
		await expect(createClient(connection, '../private').ask('no')).rejects.toMatchObject({ code: 'invalid_request' })
		expect(invokeMock).toHaveBeenCalledTimes(4)
	})

	it('sends only the selected CLI snapshot and streams native text without duplicating the final result', async () => {
		const saved = structuredClone(connection)
		saved.agents.claude = { executable: '/opt/my claude', model: 'some/model' }
		const client = createClient(saved)
		saved.agent = 'codex'
		saved.agents.claude.model = 'changed'
		invokeMock.mockImplementation(async (_name, args) => {
			args.onEvent.onmessage({ type: 'text', text: 'Hel' })
			args.onEvent.onmessage({ type: 'text', text: 'lo' })
			return 'Hello'
		})
		const tokens: string[] = []
		expect(await client.stream('sensitive transcript', (text) => tokens.push(text))).toBe('Hello')
		expect(tokens).toEqual(['Hel', 'lo'])
		expect(invokeMock).toHaveBeenCalledOnce()
		expect(invokeMock.mock.calls[0][0]).toBe('execute_agent')
		expect(invokeMock.mock.calls[0][1].request).toEqual({
			requestId: expect.any(String),
			agent: 'claude',
			executable: '/opt/my claude',
			model: 'some/model',
			prompt: 'sensitive transcript',
			timeoutMs: 300_000,
		})
	})

	it('does not invoke an unselected/invalid CLI or empty prompt', async () => {
		await expect(createClient({ ...DEFAULT_AI.connection, agent: null }).ask('hello')).rejects.toMatchObject({ code: 'not_selected' })
		await expect(
			createClient({ ...connection, agents: { ...connection.agents, claude: { executable: 'bad\0path', model: '' } } }).ask('hello'),
		).rejects.toMatchObject({ code: 'invalid_path' })
		await expect(createClient(connection).ask(' ')).rejects.toMatchObject({ code: 'invalid_request' })
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('fails a partial response if the native invocation ultimately fails, without exposing raw stderr', async () => {
		invokeMock.mockImplementation(async (_name, args) => {
			args.onEvent.onmessage({ type: 'text', text: 'partial' })
			throw { code: 'execution_failed', message: 'secret-key and private transcript' }
		})
		const tokens: string[] = []
		const result = createClient(connection).stream('prompt', (text) => tokens.push(text))
		await expect(result).rejects.toMatchObject({ code: 'execution_failed' })
		await expect(result).rejects.not.toThrow('secret-key')
		expect(tokens).toEqual(['partial'])
	})

	it('cancels an unresponsive process immediately and ignores late output', async () => {
		const response = deferred<string>()
		invokeMock.mockImplementation((name) => (name === 'execute_agent' ? response.promise : Promise.resolve()))
		const controller = new AbortController()
		const tokens: string[] = []
		const task = createClient(connection).stream('prompt', (text) => tokens.push(text), controller.signal)
		const assertion = expect(task).rejects.toMatchObject({ code: 'cancelled' })
		const requestId = invokeMock.mock.calls[0][1].request.requestId
		controller.abort()
		await assertion
		expect(invokeMock).toHaveBeenLastCalledWith('cancel_agent', { requestId })
		channels[0].onmessage({ type: 'text', text: 'late' })
		response.resolve('late final')
		expect(tokens).toEqual([])
	})

	it('catches an abort dispatched synchronously by IPC startup', async () => {
		const controller = new AbortController()
		invokeMock.mockImplementation((name) => {
			if (name === 'execute_agent') {
				controller.abort()
				return new Promise(() => {})
			}
			return Promise.resolve()
		})
		await expect(createClient(connection).ask('prompt', controller.signal)).rejects.toMatchObject({ code: 'cancelled' })
		expect(invokeMock.mock.calls.map(([name]) => name)).toEqual(['execute_agent', 'cancel_agent'])
	})

	it('never starts an already cancelled request', async () => {
		const controller = new AbortController()
		controller.abort()
		await expect(createClient(connection).ask('prompt', controller.signal)).rejects.toMatchObject({ code: 'cancelled' })
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('cancels on timeout without waiting for native IPC to settle', async () => {
		vi.useFakeTimers()
		invokeMock.mockImplementation((name) => (name === 'execute_agent' ? new Promise(() => {}) : Promise.resolve()))
		const task = createClient(connection).ask('prompt')
		const assertion = expect(task).rejects.toMatchObject({ code: 'timeout' })
		await vi.advanceTimersByTimeAsync(300_000)
		await assertion
		expect(invokeMock.mock.calls[1][0]).toBe('cancel_agent')
	})

	it('rejects empty or malformed final responses', async () => {
		invokeMock.mockResolvedValue('  ')
		await expect(createClient(connection).ask('prompt')).rejects.toMatchObject({ code: 'empty_result' })
		invokeMock.mockResolvedValue({ text: 'not the contract' })
		await expect(createClient(connection).ask('prompt')).rejects.toMatchObject({ code: 'protocol_error' })
	})

	it('bounds UTF-8 input and native output before accepting a task result', async () => {
		await expect(createClient(connection).ask('字'.repeat(350_000))).rejects.toMatchObject({ code: 'invalid_request' })
		expect(invokeMock).not.toHaveBeenCalled()
		invokeMock.mockResolvedValue('字'.repeat(700_000))
		await expect(createClient(connection).ask('prompt')).rejects.toMatchObject({ code: 'output_limit' })
	})

	it('rejects arbitrary nonempty test replies instead of declaring the CLI ready', async () => {
		invokeMock.mockResolvedValue('Error: authentication failed')
		expect(await testConnection(connection)).toEqual({ ok: false, error: new AgentError('protocol_error').message })
	})

	it('tests through the same adapter and normalizes structured native errors', async () => {
		invokeMock.mockResolvedValue('OK')
		expect(await testConnection(connection)).toMatchObject({ ok: true, reply: 'OK' })
		expect(invokeMock.mock.calls[0][1].request.prompt).toBe('Reply with the single word OK.')
		invokeMock.mockRejectedValue(JSON.stringify({ code: 'auth_required', message: 'account and secret' }))
		expect(await testConnection(connection)).toEqual({ ok: false, error: new AgentError('auth_required').message })
	})

	it('treats unexpected/native prototype error codes as a safe generic failure', async () => {
		invokeMock.mockRejectedValue({ code: 'constructor', message: 'private diagnostic' })
		expect(await testConnection(connection)).toEqual({ ok: false, error: new AgentError('execution_failed').message })
	})

	it('installation detection is separate from any model call', async () => {
		invokeMock.mockResolvedValue([{ id: 'claude', available: true, compatible: true, executable: '/bin/claude', version: '2', error: null }])
		expect(await detectAgents(connection.agents)).toHaveLength(1)
		expect(invokeMock).toHaveBeenCalledExactlyOnceWith('detect_agents', { configs: connection.agents })
	})
})
