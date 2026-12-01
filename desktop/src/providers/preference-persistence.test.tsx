// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI, normalizeAiSettings } from '~/lib/ai/config'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { configValuesEqual, loadConfigStore } from '~/lib/config-store'
import { lockModel } from '~/lib/model-lock'
import { PreferenceProvider, usePreferenceProvider } from './preference'

const storeState = vi.hoisted(() => ({
	values: new Map<string, unknown>(),
	change: (_key: string, _value: unknown) => {},
	external: (_payload: { payload: Record<string, unknown> }) => {},
	set: vi.fn(),
}))

// Match serde_json::Map's sorted object keys, including nested objects in store events.
function sorted(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sorted)
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item)]))
	}
	return value
}

vi.mock('@tauri-apps/plugin-store', () => ({
	load: vi.fn(async () => ({
		entries: async () => [...storeState.values],
		onChange: async (callback: typeof storeState.change) => { storeState.change = callback },
		get: async (key: string) => storeState.values.get(key),
		set: (...args: unknown[]) => storeState.set(...args),
	})),
}))
vi.mock('@tauri-apps/api/event', () => ({
	listen: vi.fn(async (_name: string, callback: typeof storeState.external) => { storeState.external = callback }),
}))
vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: () => ({ setTheme: vi.fn() }) }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn() }))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: { background: 'background' }, startKeepAwake: vi.fn(), stopKeepAwake: vi.fn() }))

function Harness() {
	const { ai, setAi, cloudConcurrency, setCloudConcurrency, modelPath, setModelPath, subtitlePolicy, setSubtitlePolicy } = usePreferenceProvider()
	return <>
		<output aria-label="Codex path">{ai.connection.agents.codex.executable}</output>
		<output aria-label="Cloud concurrency">{cloudConcurrency}</output>
		<output aria-label="Model path">{modelPath}</output>
		<output aria-label="Subtitle policy">{subtitlePolicy}</output>
		<button onClick={() => setCloudConcurrency?.(2)}>Set cloud concurrency</button>
		<button onClick={() => setModelPath('/models/next')}>Select next model</button>
		<button onClick={() => setSubtitlePolicy?.('asr')}>Always use speech</button>
		<button onClick={() => setAi({ ...ai, connection: { ...ai.connection, agents: { ...ai.connection.agents, codex: { executable: '/vibe/codex', model: '' } } } })}>Select private Codex</button>
	</>
}

beforeEach(async () => {
	storeState.values.clear()
	storeState.external({ payload: {} })
	storeState.set.mockReset().mockImplementation(async (key: string, value: unknown) => {
		storeState.values.set(key, sorted(value))
		// Bound an accidental migration loop so the regression fails without hanging the suite.
		if (storeState.set.mock.calls.length < 20) storeState.change(key, sorted(value))
	})
})

afterEach(cleanup)

async function start(ai: unknown) {
	storeState.values.set(CONFIG_KEYS.ai, sorted(ai))
	await loadConfigStore()
	render(<PreferenceProvider><Harness /></PreferenceProvider>)
	await act(async () => { await Promise.resolve() })
}

const aiWrites = () => storeState.set.mock.calls.filter(([key]) => key === CONFIG_KEYS.ai)

describe('AI preference persistence', () => {
	it('ignores object key order while preserving arrays, removed keys and scalar changes', () => {
		expect(configValuesEqual({ a: { b: 1, c: 2 } }, { a: { c: 2, b: 1 } })).toBe(true)
		expect(configValuesEqual({ a: [1, 2] }, { a: [2, 1] })).toBe(false)
		expect(configValuesEqual({ a: '' }, {})).toBe(false)
		expect(configValuesEqual({ a: false }, { a: null })).toBe(false)
	})

	it('does not rewrite valid AI settings just because native JSON keys are sorted', async () => {
		await start(DEFAULT_AI)
		expect(aiWrites()).toHaveLength(0)
	})

	it('saves a new private CLI path once and keeps it after the native store echo', async () => {
		await start(DEFAULT_AI)
		fireEvent.click(screen.getByRole('button', { name: 'Select private Codex' }))
		await waitFor(() => expect(screen.getByLabelText('Codex path').textContent).toBe('/vibe/codex'))
		expect(aiWrites()).toHaveLength(1)
		expect(normalizeAiSettings(storeState.values.get(CONFIG_KEYS.ai)).connection.agents.codex.executable).toBe('/vibe/codex')
	})

	it('still migrates incomplete AI settings exactly once', async () => {
		await start({ version: 2, connection: { agent: 'codex' } })
		expect(aiWrites()).toHaveLength(1)
		expect(aiWrites()[0][1]).toEqual({ ...DEFAULT_AI, connection: { ...DEFAULT_AI.connection, agent: 'codex' } })
	})

	it('applies a real external AI configuration without writing it back', async () => {
		await start(DEFAULT_AI)
		const ai = structuredClone(DEFAULT_AI)
		ai.connection.agents.codex.executable = '/external/codex'
		await act(async () => storeState.external({ payload: { [CONFIG_KEYS.ai]: sorted(ai) } }))
		expect(screen.getByLabelText('Codex path').textContent).toBe('/external/codex')
		expect(aiWrites()).toHaveLength(0)
	})

	it('keeps a chosen cloud concurrency after native storage echoes and an external update', async () => {
		await start(DEFAULT_AI)
		expect(screen.getByLabelText('Cloud concurrency').textContent).toBe('3')
		fireEvent.click(screen.getByRole('button', { name: 'Set cloud concurrency' }))
		await waitFor(() => expect(storeState.values.get(CONFIG_KEYS.cloudConcurrency)).toBe(2))
		expect(screen.getByLabelText('Cloud concurrency').textContent).toBe('2')
		await act(async () => storeState.external({ payload: { [CONFIG_KEYS.cloudConcurrency]: 4 } }))
		expect(screen.getByLabelText('Cloud concurrency').textContent).toBe('4')
	})

	it('allows choosing the next model while the current inference model is locked', async () => {
		await start(DEFAULT_AI)
		const unlock = lockModel()
		try {
			fireEvent.click(screen.getByRole('button', { name: 'Select next model' }))
			await waitFor(() => expect(screen.getByLabelText('Model path').textContent).toBe('/models/next'))
			expect(storeState.values.get(CONFIG_KEYS.modelPath)).toBe('/models/next')
		} finally { unlock() }
	})

	it('defaults to manual subtitles and retains ASR selection after a restart', async () => {
		await start(DEFAULT_AI)
		expect(screen.getByLabelText('Subtitle policy').textContent).toBe('manual-first')
		fireEvent.click(screen.getByRole('button', { name: 'Always use speech' }))
		await waitFor(() => expect(storeState.values.get(CONFIG_KEYS.subtitlePolicy)).toBe('asr'))
		cleanup()
		await start(DEFAULT_AI)
		expect(screen.getByLabelText('Subtitle policy').textContent).toBe('asr')
	})

	it('does not enable subtitles for an unrecognized stored policy', async () => {
		storeState.values.set(CONFIG_KEYS.subtitlePolicy, 'unrecognized-value')
		await start(DEFAULT_AI)
		expect(screen.getByLabelText('Subtitle policy').textContent).toBe('asr')
		expect(storeState.set.mock.calls.filter(([key]) => key === CONFIG_KEYS.subtitlePolicy)).toHaveLength(0)
	})
})
