// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENTS, BUNDLED_DSH, DEFAULT_AI, hasConfiguredAgent, type AiSettings } from '~/lib/ai/config'
import type { AgentStatus } from '~/lib/ai/client'
import { AiSection } from './ai'
import type { SettingsViewModel } from './shared'
import { privateCodexApiSettings } from '~/lib/private-codex'
import { getCloudAsrSettings, DEFAULT_CLOUD_CONFIGS } from '~/lib/cloud-asr'

vi.mock('./media-planning-skill', () => ({ MediaPlanningSkillSettings: () => <div>媒体任务规划 Skill</div> }))

vi.mock('~/lib/cloud-asr', async (importOriginal) => ({
	...(await importOriginal<typeof import('~/lib/cloud-asr')>()), getCloudAsrSettings: vi.fn(),
}))

vi.mock('~/lib/private-codex', () => ({
	privateCodexApiSettings: vi.fn().mockResolvedValue({ available: true, executable: '/vibe/codex', baseUrl: 'https://api.openai.com/v1', hasApiKey: false }),
	savePrivateCodexApiSettings: vi.fn(),
}))

const { detectAgents, testConnection, invoke } = vi.hoisted(() => ({ detectAgents: vi.fn(), testConnection: vi.fn(), invoke: vi.fn() }))
vi.mock('~/lib/ai', async (importOriginal) => ({ ...(await importOriginal<typeof import('~/lib/ai')>()), detectAgents, testConnection }))
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({ ...(await importOriginal<typeof import('@tauri-apps/api/core')>()), invoke }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))

function detected(): AgentStatus[] {
	return AGENTS.map(({ id }) => ({
		id,
		available: id !== 'gemini',
		compatible: id !== 'gemini',
		executable: id === 'gemini' ? null : `/bin/${id}`,
		version: id === 'gemini' ? null : '1.2.3',
		error: null,
	}))
}

beforeEach(() => {
	vi.mocked(getCloudAsrSettings).mockResolvedValue({ providers: [{ config: DEFAULT_CLOUD_CONFIGS.aliyun, hasCredentials: false }],
		storage: { config: null, hasCredentials: false, hasSecurityToken: false } })
	vi.mocked(privateCodexApiSettings).mockResolvedValue({ available: true, executable: '/vibe/codex', baseUrl: 'https://api.openai.com/v1', hasApiKey: false })
	detectAgents.mockResolvedValue(detected())
	testConnection.mockResolvedValue({ ok: true, ms: 16, reply: 'OK' })
})

afterEach(() => {
	cleanup()
	vi.resetAllMocks()
})

function openSettings(initial: AiSettings = structuredClone(DEFAULT_AI)) {
	const onChange = vi.fn()
	const onOpenPrompt = vi.fn()
	function Harness() {
		const [ai, setAi] = useState(initial)
		const vm = {
			preference: {
				ai,
				setAi: (next: AiSettings) => {
					onChange(next)
					setAi(next)
				},
			},
		} as unknown as SettingsViewModel
		return <AiSection vm={vm} onOpenPrompt={onOpenPrompt} />
	}
	return { ...render(<Harness />), onChange, onOpenPrompt }
}

function status(name: string) {
	return screen.getByRole('status', { name: `${name}状态` }).textContent
}

async function checked() {
	await waitFor(() => expect(status('Claude Code')).toBe('已检测到，尚未测试'))
}

describe('CLI Agent settings', () => {
	it('shows DSH as the default without treating installation as API setup', async () => {
		const { onChange, container } = openSettings()
		await checked()
		expect(status('Gemini CLI')).toBe('未检测到')
		expect(onChange).not.toHaveBeenCalled()
		expect(testConnection).not.toHaveBeenCalled()
		const current = screen.getByRole('button', { name: '将 DeepSeek Harness (DSH) 设为默认' })
		expect(current.getAttribute('aria-pressed')).toBe('true')
		expect(current.hasAttribute('disabled')).toBe(true)
		expect(status('DeepSeek Harness (DSH)')).toBe('已内置，待配置 API Key')
		expect(hasConfiguredAgent(DEFAULT_AI.connection)).toBe(false)
		expect(screen.queryByText('尚未选择默认 Agent。')).toBeNull()
		expect(screen.getByRole('button', { name: '将 Gemini CLI 设为默认' }).hasAttribute('disabled')).toBe(true)
		expect(container.querySelector('input[type="password"]')).toBeNull()
		expect(screen.queryByText('Base URL')).toBeNull()
		expect(screen.getByText(/CLI Agent 为可选配置，链接、分享文案、本地文件和录音均可直接转录/)).toBeTruthy()
		expect(screen.queryByText(/链接解析仍需 CLI Agent/)).toBeNull()
	})

	it('enables DSH on explicit API save and tests the saved credentials only when requested', async () => {
		invoke.mockImplementation(async (command: string) => ({ available: true, hasApiKey: command !== 'clear_dsh_api_settings' }))
		const initial = structuredClone(DEFAULT_AI)
		initial.connection.agent = 'codex'
		initial.connection.agents.codex.executable = '/configured/codex'
		const { onChange } = openSettings(initial)
		await checked()
		expect(screen.getByRole('button', { name: '将 DeepSeek Harness (DSH) 设为默认' }).hasAttribute('disabled')).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '配置 DeepSeek Harness (DSH)' }))
		const keyInput = await screen.findByLabelText('DeepSeek API Key') as HTMLInputElement
		await waitFor(() => expect(keyInput.disabled).toBe(false))
		expect(screen.queryByLabelText('CLI 可执行文件')).toBeNull()
		expect(screen.queryByLabelText('模型（可选）')).toBeNull()
		const test = screen.getByRole('button', { name: '测试 DSH 连接' }) as HTMLButtonElement
		expect(test.disabled).toBe(false)
		expect(onChange.mock.lastCall?.[0].connection.agent).toBe('codex')
		expect(status('DeepSeek Harness (DSH)')).toBe('API Key 已保存，尚未测试连接')
		expect(testConnection).not.toHaveBeenCalled()
		fireEvent.change(keyInput, { target: { value: 'test-api-key' } })
		fireEvent.click(screen.getByRole('button', { name: '保存并启用 DSH' }))
		await screen.findByText('API Key 已保存，已将 DSH 设为默认 Agent。')
		expect(invoke).toHaveBeenCalledWith('save_dsh_api_settings', { apiKey: 'test-api-key' })
		expect(keyInput.value).toBe('')
		const saved = onChange.mock.lastCall?.[0].connection
		expect(saved).toMatchObject({ agent: 'dsh', agents: { codex: initial.connection.agents.codex, dsh: { executable: BUNDLED_DSH, model: '' } } })
		expect(hasConfiguredAgent(saved)).toBe(true)
		expect(JSON.stringify(saved)).not.toContain('test-api-key')
		expect(detectAgents).toHaveBeenCalledOnce()
		expect(testConnection).not.toHaveBeenCalled()
		fireEvent.click(test)
		await waitFor(() => expect(status('DeepSeek Harness (DSH)')).toBe('测试通过 · 16 ms'))
		expect(testConnection).toHaveBeenCalledWith(saved, expect.any(AbortSignal))
		fireEvent.click(screen.getByRole('button', { name: '清除 DeepSeek API Key' }))
		await waitFor(() => expect(test.disabled).toBe(true))
		const cleared = onChange.mock.lastCall?.[0].connection
		expect(cleared.agent).toBe('dsh')
		expect(hasConfiguredAgent(cleared)).toBe(false)
		expect(status('DeepSeek Harness (DSH)')).toBe('已内置，待配置 API Key')
	})

	it('enables the preferred CLI only after explicitly binding its detected path', async () => {
		const { onChange } = openSettings()
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '将 Codex 设为默认' }))
		expect(onChange.mock.lastCall?.[0].connection.agents.codex.executable).toBe('/bin/codex')
		expect(hasConfiguredAgent(onChange.mock.lastCall?.[0].connection)).toBe(true)
		expect(screen.getByRole('button', { name: '将 Codex 设为默认' }).hasAttribute('disabled')).toBe(true)
		expect(detectAgents).toHaveBeenCalledOnce()
		expect(testConnection).not.toHaveBeenCalled()
	})

	it('lets the user opt out without removing saved paths, models or text tasks', async () => {
		const initial = structuredClone(DEFAULT_AI)
		initial.connection.agents.codex = { executable: '/configured/codex', model: 'saved-model' }
		initial.tasks.summary.enabled = true
		initial.tasks.summary.prompt = 'saved {transcript}'
		const { onChange } = openSettings(initial)
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '不使用 CLI Agent' }))
		expect(onChange).toHaveBeenLastCalledWith({ ...initial, connection: { ...initial.connection, agent: null } })
		expect(screen.getByRole('button', { name: '不使用 CLI Agent' }).getAttribute('aria-pressed')).toBe('true')
		expect(screen.getByText('跳过校对整理，直接阅读原始转录。')).toBeTruthy()
		expect(detectAgents).toHaveBeenCalledOnce()
		expect(testConnection).not.toHaveBeenCalled()
	})

	it('keeps an explicitly cleared default unselected after detecting installed CLIs', async () => {
		const initial = structuredClone(DEFAULT_AI)
		initial.connection.agent = null
		const { onChange } = openSettings(initial)
		await checked()
		expect(screen.getByText('尚未选择默认 Agent。')).toBeTruthy()
		expect(screen.getByRole('button', { name: '将 Codex 设为默认' }).getAttribute('aria-pressed')).toBe('false')
		expect(onChange).not.toHaveBeenCalled()
		expect(screen.getByText(/链接、文件与录音的语音识别无需配置 Agent/)).toBeTruthy()
	})

	it('offers API credentials for Codex without directing the user to account login', async () => {
		const initial = structuredClone(DEFAULT_AI)
		initial.connection.agents.codex.executable = "/Applications/Vibe's Codex/bin/codex"
		openSettings(initial)
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Codex' }))
		await screen.findByText('Sonatario 专用 Codex · API Key 认证')
		expect(screen.getByLabelText('Base URL')).toBeTruthy()
		expect(screen.getByLabelText('API Key').getAttribute('type')).toBe('password')
		expect(screen.queryByText(/codex.* login/)).toBeNull()
	})

	it('only changes the default after an explicit choice and keeps task settings', async () => {
		const initial = structuredClone(DEFAULT_AI)
		initial.connection.agent = 'claude'
		initial.tasks.summary.enabled = true
		initial.tasks.summary.prompt = 'custom {transcript}'
		const { onChange } = openSettings(initial)
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '将 Codex 设为默认' }))
		expect(onChange).toHaveBeenLastCalledWith({ ...initial, connection: { ...initial.connection, agent: 'codex',
			agents: { ...initial.connection.agents, codex: { ...initial.connection.agents.codex, executable: '/bin/codex' } } } })
		expect(screen.getByRole('button', { name: '将 Codex 设为默认' }).getAttribute('aria-pressed')).toBe('true')
		expect(testConnection).not.toHaveBeenCalled()
	})

	it('tests a specific CLI without switching the default and invalidates its result when model changes', async () => {
		const { onChange } = openSettings()
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Claude Code' }))
		fireEvent.click(screen.getByRole('button', { name: '测试 Claude Code' }))
		await waitFor(() => expect(status('Claude Code')).toBe('测试通过 · 16 ms'))
		expect(testConnection).toHaveBeenLastCalledWith({ ...DEFAULT_AI.connection, agent: 'claude',
			agents: { ...DEFAULT_AI.connection.agents, claude: { ...DEFAULT_AI.connection.agents.claude, executable: '/bin/claude' } } }, expect.any(AbortSignal))
		expect(onChange).not.toHaveBeenCalled()
		fireEvent.change(screen.getByLabelText('模型（可选）'), { target: { value: 'my-model' } })
		expect(status('Claude Code')).toBe('已检测到，尚未测试')
		expect(onChange.mock.lastCall?.[0].connection.agents.claude.model).toBe('my-model')
	})

	it('binds the selected CLI after a successful test and keeps the successful result visible', async () => {
		const initial = structuredClone(DEFAULT_AI)
		initial.connection.agent = 'codex'
		const { onChange } = openSettings(initial)
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Codex' }))
		fireEvent.click(screen.getByRole('button', { name: '测试 Codex' }))
		await waitFor(() => expect(status('Codex')).toBe('测试通过 · 16 ms'))
		expect(onChange.mock.lastCall?.[0].connection.agent).toBe('codex')
		expect(onChange.mock.lastCall?.[0].connection.agents.codex.executable).toBe('/bin/codex')
		expect(detectAgents).toHaveBeenCalledOnce()
	})

	it('does not bind a selected CLI when its explicit test fails', async () => {
		testConnection.mockResolvedValue({ ok: false, error: '测试失败' })
		const initial = structuredClone(DEFAULT_AI)
		initial.connection.agent = 'codex'
		const { onChange } = openSettings(initial)
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Codex' }))
		fireEvent.click(screen.getByRole('button', { name: '测试 Codex' }))
		await waitFor(() => expect(status('Codex')).toBe('测试失败'))
		expect(onChange).not.toHaveBeenCalled()
	})

	it('ignores a late successful test after opting out and selecting the CLI again', async () => {
		let complete!: (value: unknown) => void
		testConnection.mockImplementation(() => new Promise((resolve) => { complete = resolve }))
		const { onChange } = openSettings()
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Codex' }))
		fireEvent.click(screen.getByRole('button', { name: '测试 Codex' }))
		const signal = testConnection.mock.lastCall?.[1] as AbortSignal
		fireEvent.click(screen.getByRole('button', { name: '不使用 CLI Agent' }))
		expect(signal.aborted).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '将 Codex 设为默认' }))
		const count = onChange.mock.calls.length
		await act(async () => complete({ ok: true, ms: 8, reply: 'OK' }))
		expect(onChange).toHaveBeenCalledTimes(count)
		expect(status('Codex')).toBe('已检测到，尚未测试')
	})

	it('cancels a test on configuration changes and ignores its late result', async () => {
		let complete!: (value: unknown) => void
		testConnection.mockImplementation(
			() =>
				new Promise((resolve) => {
					complete = resolve
				}),
		)
		openSettings()
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Claude Code' }))
		fireEvent.click(screen.getByRole('button', { name: '测试 Claude Code' }))
		const signal = testConnection.mock.lastCall?.[1] as AbortSignal
		fireEvent.change(screen.getByLabelText('模型（可选）'), { target: { value: 'another-model' } })
		expect(signal.aborted).toBe(true)
		await act(async () => complete({ ok: true, ms: 8, reply: 'OK' }))
		expect(status('Claude Code')).toBe('已检测到，尚未测试')
	})

	it('selects a path with a file picker and clears it when automatic detection is requested', async () => {
		vi.mocked(open).mockResolvedValue('/custom/claude')
		const { onChange } = openSettings()
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Claude Code' }))
		fireEvent.click(screen.getByRole('button', { name: '选择 Claude Code 可执行文件' }))
		await waitFor(() => expect(screen.getByLabelText('CLI 可执行文件').getAttribute('value')).toBe('/custom/claude'))
		expect(open).toHaveBeenLastCalledWith({ title: '选择 CLI 可执行文件', directory: false, multiple: false })
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '自动检测' }))
		expect(onChange.mock.lastCall?.[0].connection.agents.claude.executable).toBe('')
	})

	it('uses fixed documentation links and displays test failures without claiming readiness', async () => {
		testConnection.mockResolvedValue({ ok: false, error: 'CLI 需要登录，请在终端完成登录后重试。' })
		openSettings()
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 OpenCode' }))
		fireEvent.click(screen.getByRole('button', { name: '安装与登录说明' }))
		expect(openUrl).toHaveBeenCalledWith(AGENTS.find(({ id }) => id === 'opencode')!.installUrl)
		fireEvent.click(screen.getByRole('button', { name: '测试 OpenCode' }))
		await waitFor(() => expect(status('OpenCode')).toBe('测试失败'))
		expect(screen.getByRole('alert').textContent).toContain('CLI 需要登录')
	})

	it('does not show old test success after detection finds an incompatible version', async () => {
		openSettings()
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Codex' }))
		fireEvent.click(screen.getByRole('button', { name: '测试 Codex' }))
		await waitFor(() => expect(status('Codex')).toBe('测试通过 · 16 ms'))
		detectAgents.mockResolvedValue(detected().map((item) => (item.id === 'codex' ? { ...item, compatible: false, error: '当前版本不兼容' } : item)))
		fireEvent.click(screen.getByRole('button', { name: '重新检查' }))
		await waitFor(() => expect(status('Codex')).toBe('当前版本不兼容'))
		expect(screen.getByRole('button', { name: '测试 Codex' }).hasAttribute('disabled')).toBe(true)
	})

	it('reports failed installation checks separately from model call errors', async () => {
		detectAgents.mockRejectedValue(new Error('not echoed native failure'))
		const { container } = openSettings()
		await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('无法检查本机 CLI，请稍后重新检查。'))
		expect(container.textContent).not.toContain('not echoed native failure')
		expect(status('Codex')).toBe('尚未检查')
	})
})
