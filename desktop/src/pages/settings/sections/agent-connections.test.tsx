// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { DEFAULT_AI, AGENTS, type AiConnection } from '~/lib/ai/config'
import type { AgentStatus } from '~/lib/ai/client'
import { privateCodexApiSettings, savePrivateCodexApiSettings } from '~/lib/private-codex'
import { AgentConnections } from './agent-connections'

const { detectAgents, testConnection } = vi.hoisted(() => ({ detectAgents: vi.fn(), testConnection: vi.fn() }))
vi.mock('~/lib/ai', async (importOriginal) => ({ ...(await importOriginal<typeof import('~/lib/ai')>()), detectAgents, testConnection }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
vi.mock('~/lib/private-codex', () => ({ privateCodexApiSettings: vi.fn(), savePrivateCodexApiSettings: vi.fn() }))

const detected = (): AgentStatus[] => AGENTS.map(({ id }) => ({ id, available: true, compatible: true, executable: `/bin/${id}`, version: '1.0', error: null }))
const connection = (): AiConnection => structuredClone(DEFAULT_AI.connection)

beforeEach(() => {
	detectAgents.mockResolvedValue(detected())
	vi.mocked(privateCodexApiSettings).mockResolvedValue({ available: true, executable: '/vibe/codex', baseUrl: 'https://example.com/v1', hasApiKey: true })
	vi.mocked(savePrivateCodexApiSettings).mockResolvedValue({ available: true, executable: '/vibe/codex', baseUrl: 'https://example.com/v1', hasApiKey: true })
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

async function checked() {
	await waitFor(() => expect(screen.getByRole('status', { name: 'Codex状态' }).textContent).toBe('已检测到，尚未测试'))
}

it('opens Agent settings from either side without changing the default Agent', async () => {
	detectAgents.mockResolvedValue(detected().map((item) => item.id === 'claude'
		? { ...item, available: false, compatible: false, executable: null, version: null }
		: item))
	const onChange = vi.fn()
	render(<AgentConnections connection={{ ...connection(), agent: 'codex' }} onChange={onChange} />)
	await checked()

	const codexHeader = screen.getByRole('button', { name: '展开 Codex 配置' })
	const codexManage = screen.getByRole('button', { name: '配置 Codex' })
	fireEvent.click(codexHeader)
	const codexPanel = screen.getByLabelText('Codex配置')
	for (const button of [codexHeader, codexManage]) {
		expect(button.getAttribute('aria-expanded')).toBe('true')
		expect(button.getAttribute('aria-controls')).toBe(codexPanel.id)
	}
	fireEvent.click(codexManage)
	expect(codexHeader.getAttribute('aria-expanded')).toBe('false')
	expect(screen.queryByLabelText('Codex配置')).toBeNull()

	fireEvent.click(codexHeader)
	fireEvent.click(screen.getByRole('button', { name: '展开 Claude Code 配置' }))
	expect(codexManage.getAttribute('aria-expanded')).toBe('false')
	expect(screen.queryByLabelText('Codex配置')).toBeNull()
	expect(screen.getByLabelText('Claude Code配置')).toBeTruthy()
	expect(screen.getByRole('button', { name: '将 Codex 设为默认' }).getAttribute('aria-pressed')).toBe('true')
	expect(onChange).not.toHaveBeenCalled()
})

describe('CLI installation check lifecycle', () => {
	it('checks once while equivalent config objects, callbacks, models and budgets rerender', async () => {
		const { rerender } = render(<AgentConnections connection={connection()} onChange={vi.fn()} />)
		await checked()
		for (let i = 0; i < 5; i++) {
			const next = connection()
			next.contextTokens += i * 4096
			next.agents.codex.model = `model-${i}`
			rerender(<AgentConnections connection={next} onChange={vi.fn()} />)
		}
		await act(async () => { await Promise.resolve() })
		expect(detectAgents).toHaveBeenCalledTimes(1)
	})

	it('never opts into text processing merely because installed CLIs were detected', async () => {
		const onChange = vi.fn()
		render(<AgentConnections connection={connection()} onChange={onChange} />)
		await checked()
		expect(onChange).not.toHaveBeenCalled()
		expect(screen.getByText('尚未配置 CLI Agent，转录完成后仅展示原文。')).toBeTruthy()
		expect(screen.getByRole('button', { name: '将 Codex 设为默认' }).hasAttribute('disabled')).toBe(false)
		fireEvent.click(screen.getByRole('button', { name: '重新检查' }))
		await checked()
		expect(onChange).not.toHaveBeenCalled()
	})

	it.each([null, 'claude'] as const)('enables the private Codex on explicit API save when the previous Agent is %s', async (agent) => {
		const onChange = vi.fn()
		function Settings() {
			const [value, setValue] = useState<AiConnection>({ ...connection(), agent })
			return <AgentConnections connection={value} onChange={(next) => { onChange(next); setValue(next) }} />
		}
		render(<Settings />)
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Codex' }))
		await waitFor(() => expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('https://example.com/v1'))
		// Reading saved credentials alone must preserve the user's current selection.
		expect(onChange).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '保存并启用 Codex' }))
		await screen.findByText(/API 配置已保存并启用 Codex/)
		expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...connection(), agent: 'codex',
			agents: { ...connection().agents, codex: { executable: '/vibe/codex', model: '' } } })
		expect(screen.getByRole('button', { name: '将 Codex 设为默认' }).getAttribute('aria-pressed')).toBe('true')
		expect(screen.getByRole('button', { name: '不使用 CLI Agent' }).getAttribute('aria-pressed')).toBe('false')
		expect(screen.queryByText('尚未选择默认 Agent。')).toBeNull()
		await waitFor(() => expect(detectAgents).toHaveBeenCalledTimes(2))
		expect(detectAgents.mock.calls[1][0].codex.executable).toBe('/vibe/codex')
	})

	it('clears a previous connection test after saving new API credentials at the same executable path', async () => {
		testConnection.mockResolvedValue({ ok: false, error: 'synthetic failed test' })
		const initial = connection()
		initial.agents.codex.executable = '/vibe/codex'
		detectAgents.mockResolvedValue(detected().map((item) => item.id === 'codex' ? { ...item, executable: '/vibe/codex' } : item))
		function Settings() {
			const [value, setValue] = useState(initial)
			return <AgentConnections connection={value} onChange={setValue} />
		}
		render(<Settings />)
		await checked()
		fireEvent.click(screen.getByRole('button', { name: '配置 Codex' }))
		await waitFor(() => expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('https://example.com/v1'))
		fireEvent.click(screen.getByRole('button', { name: '测试 Codex' }))
		await screen.findByText('synthetic failed test')
		fireEvent.click(screen.getByRole('button', { name: '保存并启用 Codex' }))
		await screen.findByText(/API 配置已保存并启用 Codex/)
		expect(screen.queryByText('synthetic failed test')).toBeNull()
		await checked()
	})

	it('checks again only for a new executable path or the explicit refresh action', async () => {
		const initial = connection()
		const { rerender } = render(<AgentConnections connection={initial} onChange={vi.fn()} />)
		await checked()
		const next = connection()
		next.agents.codex.executable = '/private/codex'
		rerender(<AgentConnections connection={next} onChange={vi.fn()} />)
		await checked()
		expect(detectAgents).toHaveBeenCalledTimes(2)
		fireEvent.click(screen.getByRole('button', { name: '重新检查' }))
		await checked()
		expect(detectAgents).toHaveBeenCalledTimes(3)
	})

	it('discards an old installation check that finishes after the path changes', async () => {
		let finishOld!: (items: AgentStatus[]) => void
		detectAgents.mockImplementationOnce(() => new Promise<AgentStatus[]>((resolve) => { finishOld = resolve }))
		const { rerender } = render(<AgentConnections connection={connection()} onChange={vi.fn()} />)
		const next = connection()
		next.agents.codex.executable = '/private/codex'
		rerender(<AgentConnections connection={next} onChange={vi.fn()} />)
		await checked()
		await act(async () => finishOld(detected().map((item) => ({ ...item, available: false, error: 'obsolete probe' }))))
		expect(screen.getByRole('status', { name: 'Codex状态' }).textContent).toBe('已检测到，尚未测试')
		expect(screen.queryByText('obsolete probe')).toBeNull()
	})
})
