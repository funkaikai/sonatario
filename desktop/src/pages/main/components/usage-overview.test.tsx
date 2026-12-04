// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatTokenCount } from '~/components/agent-usage'
import UsageOverview from './usage-overview'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))

const at = Date.UTC(2026, 10, 30)
const codex = { recordedRequests: 1, unreportedRequests: 0, totals: { totalTokens: 37, cacheReadTokens: 0, reasoningTokens: 8, cacheWriteTokens: null },
	latest: { at, model: 'codex-model', outcome: 'reported', counts: { totalTokens: 37, cacheReadTokens: 0, reasoningTokens: 8, cacheWriteTokens: null } } }
const claude = { recordedRequests: 1, unreportedRequests: 1, totals: { totalTokens: 71, cacheWriteTokens: 9 },
	latest: { at, model: 'claude-model', outcome: 'unreported', counts: null } }

beforeEach(() => {
	vi.resetAllMocks()
	mocks.invoke.mockResolvedValue({ codex, claude })
	mocks.listen.mockResolvedValue(mocks.unlisten)
})
afterEach(cleanup)

describe('Agent usage overview', () => {
	it.each([
		[0, '0'], [999, '999'], [1_000, '1K'], [1_234, '1.23K'], [999_999, '999.99K'],
		[1_000_000, '1M'], [999_999_999, '999.99M'], [1_000_000_000, '1B'],
	])('formats %i at the correct token threshold', (count, display) => {
		expect(formatTokenCount(count)).toEqual({ display, exact: count.toLocaleString('zh-CN') })
	})

	it('shows Gemini candidate output when inclusive output is missing and omits duplicate output', async () => {
		mocks.invoke.mockResolvedValue({
			gemini: { recordedRequests: 1, unreportedRequests: 0, totals: { candidateOutputTokens: 19, outputTokens: 19 },
				latest: { at, outcome: 'reported', counts: { candidateOutputTokens: 19, outputTokens: null, reasoningTokens: 7 } } },
			codex: { ...codex, totals: { totalTokens: 37, candidateOutputTokens: 7 } },
		})
		render(<UsageOverview onBack={vi.fn()} />)
		fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'gemini' } })
		const gemini = within(screen.getByRole('region', { name: 'Gemini CLI用量' }))
		await waitFor(() => expect(gemini.getAllByText('候选输出')).toHaveLength(1))
		expect(gemini.getAllByText('输出')).toHaveLength(1)
		expect(gemini.getByText('思考')).toBeTruthy()
		fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'codex' } })
		expect(within(screen.getByRole('region', { name: 'Codex用量' })).queryByText('候选输出')).toBeNull()
	})

	it('keeps independent histories across the overview filter and distinguishes zero from unknown', async () => {
		render(<UsageOverview onBack={vi.fn()} />)
		fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'codex' } })
		const codexUsage = within(await screen.findByRole('region', { name: 'Codex用量' }))
		await waitFor(() => expect(codexUsage.getByText('codex-model')).toBeTruthy())
		expect(codexUsage.getAllByText('0')).toHaveLength(2)
		expect(codexUsage.getAllByText('推理')).toHaveLength(2)
		expect(codexUsage.queryByText('缓存写入')).toBeNull()
		fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'claude' } })
		const claudeUsage = within(screen.getByRole('region', { name: 'Claude Code用量' }))
		expect(claudeUsage.getByText('此请求未报告用量')).toBeTruthy()
		expect(claudeUsage.getByText('缓存写入')).toBeTruthy()
		expect(claudeUsage.getByText('71')).toBeTruthy()
		expect(claudeUsage.queryByText('37')).toBeNull()
		expect(within(screen.getByRole('region', { name: '总览' })).getByText('108')).toBeTruthy()
	})

	it('refreshes on a saved usage event and releases the listener on close', async () => {
		const view = render(<UsageOverview onBack={vi.fn()} />)
		const overview = within(screen.getByRole('region', { name: '总览' }))
		await overview.findByText('108')
		await waitFor(() => expect(mocks.listen).toHaveBeenCalledExactlyOnceWith('agent-usage-changed', expect.any(Function)))
		mocks.invoke.mockResolvedValue({ codex: { ...codex, totals: { totalTokens: 999 } }, claude })
		await act(async () => { mocks.listen.mock.calls[0][1]() })
		await overview.findByText('1.07K')
		expect(overview.getByTitle('1,070 tokens')).toBeTruthy()
		view.unmount()
		expect(mocks.unlisten).toHaveBeenCalledOnce()
	})
})
