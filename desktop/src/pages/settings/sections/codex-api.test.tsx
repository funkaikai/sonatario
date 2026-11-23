// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { privateCodexApiSettings, savePrivateCodexApiSettings } from '~/lib/private-codex'
import { CodexApiSettings } from './codex-api'

vi.mock('~/lib/private-codex', () => ({ privateCodexApiSettings: vi.fn(), savePrivateCodexApiSettings: vi.fn() }))
const settings = { available: true, executable: '/vibe/codex', baseUrl: 'https://api.openai.com/v1', hasApiKey: false }

beforeEach(() => {
	vi.mocked(privateCodexApiSettings).mockResolvedValue(settings)
	vi.mocked(savePrivateCodexApiSettings).mockResolvedValue({ ...settings, baseUrl: 'https://example.com/v1', hasApiKey: true })
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

async function ready() {
	await waitFor(() => expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe(settings.baseUrl))
}

describe('Codex API configuration', () => {
	it('saves to the native credential command, clears the input and binds the private executable', async () => {
		const onSaved = vi.fn()
		render(<CodexApiSettings onSaved={onSaved} />)
		await ready()
		fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://example.com/v1' } })
		fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-test-key' } })
		fireEvent.click(screen.getByRole('button', { name: '保存并启用 Codex' }))
		await screen.findByText(/API 配置已保存/)
		expect(savePrivateCodexApiSettings).toHaveBeenCalledExactlyOnceWith('https://example.com/v1', 'synthetic-test-key')
		expect(onSaved).toHaveBeenCalledExactlyOnceWith('/vibe/codex')
		expect((screen.getByLabelText('API Key') as HTMLInputElement).value).toBe('')
		expect(screen.getByLabelText('API Key').getAttribute('placeholder')).toBe('已保存密钥，留空可保留')
		expect(screen.queryByText('synthetic-test-key')).toBeNull()
	})
	it('preserves an existing key when only the service address is updated', async () => {
		vi.mocked(privateCodexApiSettings).mockResolvedValue({ ...settings, hasApiKey: true })
		render(<CodexApiSettings onSaved={vi.fn()} />)
		await ready()
		fireEvent.click(screen.getByRole('button', { name: '保存并启用 Codex' }))
		await screen.findByText(/API 配置已保存/)
		expect(savePrivateCodexApiSettings).toHaveBeenCalledExactlyOnceWith(settings.baseUrl, null)
	})
	it('does not echo native errors and keeps the form available for retry', async () => {
		vi.mocked(savePrivateCodexApiSettings).mockRejectedValue(new Error('sensitive-native-detail'))
		render(<CodexApiSettings onSaved={vi.fn()} />)
		await ready()
		fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-test-key' } })
		fireEvent.click(screen.getByRole('button', { name: '保存并启用 Codex' }))
		await screen.findByRole('alert')
		expect(screen.getByRole('alert').textContent).not.toContain('sensitive-native-detail')
		expect(screen.getByRole('button', { name: '保存并启用 Codex' }).hasAttribute('disabled')).toBe(false)
	})
	it('ignores late save results after the panel closes', async () => {
		let finish!: (value: typeof settings) => void
		vi.mocked(savePrivateCodexApiSettings).mockImplementation(() => new Promise((resolve) => { finish = resolve }))
		const onSaved = vi.fn()
		const view = render(<CodexApiSettings onSaved={onSaved} />)
		await ready()
		fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-test-key' } })
		fireEvent.click(screen.getByRole('button', { name: '保存并启用 Codex' }))
		view.unmount()
		await act(async () => finish({ ...settings, hasApiKey: true }))
		expect(onSaved).not.toHaveBeenCalled()
	})
	it('shows a missing private installation without offering a usable save action', async () => {
		vi.mocked(privateCodexApiSettings).mockResolvedValue({ ...settings, available: false })
		render(<CodexApiSettings onSaved={vi.fn()} />)
		await screen.findByText(/尚未安装 Sonatario 专用 Codex/)
		expect(screen.queryByRole('button', { name: '保存并启用 Codex' })).toBeNull()
		expect(savePrivateCodexApiSettings).not.toHaveBeenCalled()
	})
})
