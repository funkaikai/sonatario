// @vitest-environment jsdom

import { Channel, invoke } from '@tauri-apps/api/core'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import { agentHandlers } from './agents'
import { runTranscriptionHarness } from '~/lib/transcription-harness'
import skillContent from '~/lib/ai/skills/vibe-media-planner/SKILL.md?raw'

beforeEach(() => {
	vi.useFakeTimers()
	mockIPC((cmd, args) => cmd === 'media_planning_skill_snapshot'
		? { name: 'vibe-media-planner', version: '1.0.0', sha256: 'a'.repeat(64), source: 'default', content: skillContent }
		: agentHandlers[cmd]?.(args as Record<string, unknown>))
})
afterEach(() => {
	clearMocks()
	vi.useRealTimers()
})

function execute(requestId: string, prompt = 'Reply with the single word OK.', timeoutMs = 1000) {
	const messages: unknown[] = []
	const onEvent = new Channel((event) => messages.push(event))
	const result = invoke<string>('execute_agent', { request: { requestId, agent: 'claude', prompt, timeoutMs }, onEvent })
	return { result, messages }
}

describe('browser CLI simulation', () => {
	it.each([
		['https://youtu.be/example', false, 'transcribe'],
		['请转录', false, 'missing_source'],
		['请转录', true, 'transcribe'],
		['你是谁？ https://youtu.be/example', true, 'out_of_scope'],
		['nishi', false, 'unclear'],
	] as const)('simulates the real Harness contract for %s without a separate API', async (text, hasFiles, intent) => {
		const connection = structuredClone(DEFAULT_AI.connection)
		connection.agent = 'claude'
		connection.agents.claude.executable = '/mock/bin/claude'
		const task = runTranscriptionHarness(text, hasFiles, connection)
		await vi.advanceTimersByTimeAsync(200)
		expect((await task).intent).toBe(intent)
	})
	it('detects demo CLIs without any model request', async () => {
		const statuses = await invoke<Array<{ id: string; available: boolean }>>('detect_agents', { configs: DEFAULT_AI.connection.agents })
		expect(statuses).toHaveLength(5)
		expect(statuses.find(({ id }) => id === 'gemini')?.available).toBe(false)
	})

	it('sends a native Channel text event and returns the final text', async () => {
		const { result, messages } = execute('test-stream')
		await vi.advanceTimersByTimeAsync(200)
		expect(await result).toBe('OK')
		expect(messages).toEqual([{ type: 'text', text: 'OK' }])
	})

	it('answers the document chat with its own article and marks it as simulated', async () => {
		const prompt = '你是 Sonatario 的文稿阅读助手。\n文稿数据（JSON）：\n' + JSON.stringify({ question: '总结全文', article: '开头观点。结尾结论。' })
		const { result } = execute('test-document-chat', prompt)
		await vi.advanceTimersByTimeAsync(200)
		expect(await result).toContain('开头观点。结尾结论。')
		expect(await result).toContain('未调用真实 Codex')
	})

	it('cancels a pending request without emitting late text', async () => {
		const { result, messages } = execute('test-cancel')
		const failed = expect(result).rejects.toMatchObject({ code: 'cancelled' })
		await invoke('cancel_agent', { requestId: 'test-cancel' })
		await failed
		await vi.advanceTimersByTimeAsync(200)
		expect(messages).toEqual([])
	})

	it('returns only the original candidate URLs in a mocked link reply', async () => {
		const prompt = '只输出 JSON：{"links":[]}。候选\n' + JSON.stringify({ urls: ['https://example.com/video.mp4'] })
		const { result } = execute('test-links', prompt)
		await vi.advanceTimersByTimeAsync(200)
		expect(JSON.parse(await result)).toEqual({ links: [{ url: 'https://example.com/video.mp4', platform: 'direct' }] })
	})

	it('enforces a request timeout in browser mode', async () => {
		const { result, messages } = execute('test-timeout', 'hello', 20)
		const failed = expect(result).rejects.toMatchObject({ code: 'timeout' })
		await vi.advanceTimersByTimeAsync(200)
		await failed
		expect(messages).toEqual([])
	})

	it('guides an ordinary question back to transcription without producing a media-links payload', async () => {
		const { result } = execute('test-question', '你是谁？')
		await vi.advanceTimersByTimeAsync(200)
		expect(await result).toContain('当前 Sonatario 功能只支持音视频转录')
		expect(await result).not.toContain('"links"')
	})

	it('returns the target of a built-in proofreading request without its surrounding context', async () => {
		const prompt = 'transcript-proofread\n转录数据（JSON）：\n' + JSON.stringify({ part: 1, total: 1, before: '只供参考', target: '保留这段完整原文。', after: '不要借入' })
		const { result } = execute('test-reading', prompt)
		await vi.advanceTimersByTimeAsync(200)
		expect(JSON.parse(await result)).toEqual({ text: '保留这段完整原文。', continuesPrevious: false })
	})
})
