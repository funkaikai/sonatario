// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import type { Job } from '../hooks/transcribe-queue-types'
import TranscriptInfo from './transcript-info'

const mocks = vi.hoisted(() => ({ open: vi.fn(), copy: vi.fn(), error: vi.fn(), usage: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.usage }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.open }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: mocks.copy }))
vi.mock('sonner', () => ({ toast: { error: mocks.error } }))

function job(changes: Partial<Job> = {}): Job {
	return { id: 'job-1', name: '采访记录', path: '/projects/example/audio.mp3', status: 'done', progress: 100,
		segments: [{ start: 0, stop: 100, text: '你 好。\n', speaker: 0 }, { start: 120, stop: 300, text: 'Hello 👋', speaker: 1 }],
		...changes,
	}
}
beforeEach(() => { vi.resetAllMocks(); mocks.open.mockResolvedValue(undefined); mocks.copy.mockResolvedValue(undefined) })
afterEach(cleanup)
function details() {
	fireEvent.click(screen.getByRole('button', { name: '基本信息' }))
	return within(screen.getByRole('dialog', { name: '转录基本信息' }))
}

describe('transcript information', () => {
	it('shows usage scoped to the article and clears old counts when opening an article without a usage identity', async () => {
		const articleId = '4a986127-d1dc-4578-8702-9f961d35ad89'
		mocks.usage.mockResolvedValue({ dsh: { recordedRequests: 1, unreportedRequests: 0, totals: { totalTokens: 1_500 }, latest: null } })
		const view = render(<TranscriptInfo job={job({ articleId })} />)
		const button = await screen.findByRole('button', { name: '本篇用量 1.5K tokens' })
		expect(button.getAttribute('title')).toBe('1,500 tokens')
		fireEvent.click(button)
		expect(within(screen.getByRole('dialog', { name: '本篇 Token 用量' })).getByTitle('1,500 tokens').textContent).toBe('1.5K')
		expect(mocks.usage.mock.calls.every((call) => call.length === 2 && call[0] === 'read_agent_usage' && call[1].articleId === articleId)).toBe(true)
		view.rerender(<TranscriptInfo job={job({ id: 'old-article' })} />)
		expect(screen.getByText('本篇暂无 Agent 用量记录。')).toBeTruthy()
		expect(screen.queryByText('1.5K tokens')).toBeNull()
	})

	it.each(['bilibili', 'youtube'] as const)('shows the saved %s manual subtitle origin and its quality boundary', (platform) => {
		render(<TranscriptInfo job={job({ modelPath: '/models/ggml-wrong.bin', language: 'auto',
			transcriptionSource: { provider: 'subtitle', model: 'platform-manual', platform, language: 'zh', kind: 'manual', validation: 'structural-v1' } })} />)
		expect(screen.getByText(`${platform === 'bilibili' ? 'B 站' : 'YouTube'} · 人工字幕`)).toBeTruthy()
		expect(screen.getByText(/尚未核对音频/)).toBeTruthy()
		const info = details()
		expect(info.getByText('文字来源')).toBeTruthy()
		expect(info.getByText('平台原语言字幕 · 未调用语音识别')).toBeTruthy()
		expect(info.getByText('中文（原语言字幕）')).toBeTruthy()
		expect(info.queryByText(/wrong|云端|转录模型/)).toBeNull()
	})
	it.each(['paraformer-v2', 'qwen-audio-3.1-asr-flash-filetrans'])('shows the saved cloud model %s instead of an unrelated local model and distinguishes language settings', (model) => {
		render(<TranscriptInfo job={job({ modelPath: '/models/ggml-wrong.bin', language: 'zh',
			transcriptionSource: { provider: 'aliyun', model, region: 'cn-beijing' }, createdAt: '2026-11-07T02:30:00Z' })} />)
		expect(screen.getByText(`阿里云百炼 · ${model}`)).toBeTruthy()
		const info = details()
		expect(info.getByText('云端转录 · cn-beijing')).toBeTruthy()
		expect(info.getByText('自动识别（云端）')).toBeTruthy()
		expect(info.getByText(/2026/)).toBeTruthy()
		expect(info.queryByText(/wrong/i)).toBeNull()
	})
	it.each([
		['/models/Qwen3-ASR-1.7B', 'Qwen3-ASR-1.7B'],
		['C:\\models\\ggml-large-v3.bin', 'Large V3'],
	])('derives a local model from its historical path %s', (modelPath, label) => {
		render(<TranscriptInfo job={job({ modelPath })} />)
		expect(screen.getByText(label)).toBeTruthy()
		expect(details().getByText('本地转录')).toBeTruthy()
	})
	it('keeps missing historical metadata explicit and never reports unlabelled speech as zero people', () => {
		render(<TranscriptInfo job={job({ segments: [{ start: 0, stop: 100, text: '旧记录' }] })} />)
		expect(screen.getByText('模型未记录')).toBeTruthy()
		const info = details()
		expect(info.getAllByText('未记录')).toHaveLength(2)
		expect(info.getByText('未区分')).toBeTruthy()
		expect(info.getByText('此记录未保存原文链接')).toBeTruthy()
		expect(info.getByText('/projects/example/audio.mp3')).toBeTruthy()
	})
	it('counts Unicode characters without whitespace, counts labelled speakers, and uses the saved proofreading agent', () => {
		const value = job()
		value.readingDraft = { text: '整理后的正文', source: readingSource(value.segments), agent: 'codex', skillVersion: READING_SKILL_VERSION }
		render(<TranscriptInfo job={value} />)
		const info = details()
		expect(info.getByText('9 字符')).toBeTruthy()
		expect(info.getByText('2 位已标注')).toBeTruthy()
		expect(info.getByText('Codex · 轻度整理')).toBeTruthy()
		expect(info.getByText('具体模型未记录')).toBeTruthy()
	})
	it('opens and copies only the verified original webpage and does nothing on initial render', async () => {
		const url = 'https://www.bilibili.com/video/BV16Mtt6UE1K/'
		render(<TranscriptInfo job={job({ source: 'url', sourceUrl: url })} />)
		expect(mocks.open).not.toHaveBeenCalled()
		expect(mocks.copy).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '打开原文链接（B 站）' }))
		await waitFor(() => expect(mocks.open).toHaveBeenCalledExactlyOnceWith(url))
		const info = details()
		fireEvent.click(info.getByRole('button', { name: '复制链接' }))
		await waitFor(() => expect(mocks.copy).toHaveBeenCalledExactlyOnceWith(url))
		expect(info.getByRole('button', { name: '已复制' })).toBeTruthy()
	})
	it.each(['javascript:alert(1)', 'https://example.com/media?token=secret', 'https://www.bilibili.com/video/test?sign=secret'])('does not expose or open an unsafe source %s', (sourceUrl) => {
		render(<TranscriptInfo job={job({ source: 'url', sourceUrl })} />)
		expect(screen.queryByRole('button', { name: /打开原文链接/ })).toBeNull()
		expect(screen.getByText('原文链接未记录')).toBeTruthy()
		expect(details().getByText('此记录未保存原文链接')).toBeTruthy()
		expect(mocks.open).not.toHaveBeenCalled()
	})
	it('uses a neutral model status while waiting and does not represent a configured model as one already used', () => {
		render(<TranscriptInfo job={job({ status: 'queued', segments: [], modelPath: '/models/Qwen3-ASR-1.7B' })} />)
		expect(screen.getByText('等待转录')).toBeTruthy()
		expect(screen.queryByText('Qwen3-ASR-1.7B')).toBeNull()
	})
	it('reports opener and clipboard failures without echoing native errors', async () => {
		mocks.open.mockRejectedValue(new Error('sensitive-native-error'))
		mocks.copy.mockRejectedValue(new Error('sensitive-native-error'))
		render(<TranscriptInfo job={job({ sourceUrl: 'https://youtu.be/example' })} />)
		fireEvent.click(screen.getByRole('button', { name: '打开原文链接（YouTube）' }))
		await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('无法打开原文链接，请复制后在浏览器打开。'))
		fireEvent.click(details().getByRole('button', { name: '复制链接' }))
		await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('复制原文链接失败，请重试。'))
	})
})
