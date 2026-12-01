// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI, type AiSettings } from '~/lib/ai/config'
import { m } from '~/paraglide/messages.js'
import { AiPromptSection } from './ai-prompt'
import type { SettingsViewModel } from './shared'

const { ask, createClient } = vi.hoisted(() => ({ ask: vi.fn(), createClient: vi.fn() }))
vi.mock('~/lib/ai', async (importOriginal) => ({ ...(await importOriginal<typeof import('~/lib/ai')>()), createClient }))

beforeEach(() => {
	createClient.mockReturnValue({ ask })
	ask.mockResolvedValue('Corrected sample')
})

afterEach(() => {
	cleanup()
	vi.resetAllMocks()
})

function openPrompt() {
	const initial = structuredClone(DEFAULT_AI)
	initial.connection.agent = 'claude'
	initial.tasks.dictation.prompt = 'Fix {text}'
	function Harness() {
		const [ai, setAi] = useState<AiSettings>(initial)
		const vm = { preference: { ai, setAi } } as unknown as SettingsViewModel
		return (
			<>
				<button onClick={() => setAi({ ...ai, connection: { ...ai.connection, agent: 'codex' } })}>选择 Codex</button>
				<AiPromptSection vm={vm} task="dictation" />
			</>
		)
	}
	return render(<Harness />)
}

function start() {
	fireEvent.click(screen.getByRole('button', { name: m.aiTryIt() }))
	return ask.mock.lastCall?.[1] as AbortSignal
}

function pending() {
	let resolve!: (text: string) => void
	let reject!: (error: Error) => void
	ask.mockImplementationOnce(
		() =>
			new Promise<string>((done, fail) => {
				resolve = done
				reject = fail
			}),
	)
	return { resolve: (text: string) => resolve(text), reject: (error: Error) => reject(error) }
}

describe('dictation prompt trial', () => {
	it('uses a cancellable request and displays its result', async () => {
		openPrompt()
		fireEvent.change(screen.getByLabelText('听写测试文本'), { target: { value: 'my sample' } })
		const signal = start()
		expect(signal).toBeInstanceOf(AbortSignal)
		expect(ask).toHaveBeenLastCalledWith('Fix my sample', signal)
		await act(async () => {})
		expect(screen.getByText('Corrected sample')).toBeTruthy()
	})

	it('aborts an old sample request and ignores its result even after a new trial starts', async () => {
		const old = pending()
		openPrompt()
		const signal = start()
		fireEvent.change(screen.getByLabelText('听写测试文本'), { target: { value: 'new sample' } })
		expect(signal.aborted).toBe(true)
		start()
		await act(async () => {})
		expect(screen.getByText('Corrected sample')).toBeTruthy()
		await act(async () => old.resolve('Outdated result'))
		expect(screen.queryByText('Outdated result')).toBeNull()
		expect(screen.getByText('Corrected sample')).toBeTruthy()
	})

	it('aborts when the prompt changes and discards a late error', async () => {
		const old = pending()
		openPrompt()
		const signal = start()
		fireEvent.change(screen.getByLabelText('任务提示词'), { target: { value: 'Translate {text}' } })
		expect(signal.aborted).toBe(true)
		await act(async () => old.reject(new Error('Outdated error')))
		expect(screen.queryByText('Outdated error')).toBeNull()
		expect(screen.getByRole('button', { name: m.aiTryIt() }).hasAttribute('disabled')).toBe(false)
	})

	it('aborts when the selected CLI changes and does not show its late result', async () => {
		const old = pending()
		openPrompt()
		const signal = start()
		fireEvent.click(screen.getByRole('button', { name: '选择 Codex' }))
		expect(signal.aborted).toBe(true)
		await act(async () => old.resolve('Old CLI result'))
		expect(screen.queryByText('Old CLI result')).toBeNull()
	})

	it.each(['听写测试文本', '任务提示词', 'CLI'])('clears a completed result when %s changes', async (field) => {
		openPrompt()
		start()
		await act(async () => {})
		expect(screen.getByText('Corrected sample')).toBeTruthy()
		if (field === 'CLI') fireEvent.click(screen.getByRole('button', { name: '选择 Codex' }))
		else fireEvent.change(screen.getByLabelText(field), { target: { value: field === '任务提示词' ? 'Rewrite {text}' : 'another sample' } })
		expect(screen.queryByText('Corrected sample')).toBeNull()
	})

	it('aborts on unmount and safely ignores late completion', async () => {
		const old = pending()
		const { unmount } = openPrompt()
		const signal = start()
		unmount()
		expect(signal.aborted).toBe(true)
		await act(async () => old.resolve('After unmount'))
	})
})
