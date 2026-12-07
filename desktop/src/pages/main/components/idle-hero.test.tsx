// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../session'
import { m } from '~/paraglide/messages.js'
import { DEFAULT_AI } from '~/lib/ai/config'
import IdleHero, { MediaInputProgress } from './idle-hero'

const mocks = vi.hoisted(() => ({ useSession: vi.fn(), openSettingsSection: vi.fn() }))
vi.mock('../session', () => ({ useSession: mocks.useSession }))
vi.mock('~/lib/app', () => ({ openSettingsSection: mocks.openSettingsSection }))
vi.mock('./media-model-picker', () => ({ default: () => <button type="button">Qwen3-ASR · 1.7B</button> }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => vi.fn()) }))
vi.mock('~/components/audio-device-input', () => ({ default: () => null }))

function makeSession() {
	return {
		composer: {
			deciding: false,
			notice: null,
			harnessErrorCode: null,
			text: '',
			setText: vi.fn(),
			files: [],
			generateIllustrations: false,
			setGenerateIllustrations: vi.fn(),
			removeFile: vi.fn(),
			items: [],
			preparing: false,
			error: null,
			submit: vi.fn().mockResolvedValue(undefined),
			retry: vi.fn().mockResolvedValue(undefined),
			cancel: vi.fn(),
			clear: vi.fn(),
		},
		busy: false,
		dragging: false,
		collectingFolder: false,
		panel: 'none',
		setPanel: vi.fn(),
		browse: vi.fn().mockResolvedValue(undefined),
		preference: { modelPath: '/models/Qwen3-ASR-1.7B' },
		recording: { isRecording: false },
	} as unknown as Session
}

function configuredAi() {
	const ai = structuredClone(DEFAULT_AI)
	ai.connection.agent = 'codex'
	ai.connection.agents.codex.executable = '/mock/bin/codex'
	return ai
}

let session: Session
beforeEach(() => {
	vi.clearAllMocks()
	session = makeSession()
	mocks.useSession.mockImplementation(() => session)
})
afterEach(cleanup)

describe('统一转录输入框', () => {
	it('offers an explicit illustrated note choice with download and audio-only guidance', () => {
		const { rerender } = render(<IdleHero />)
		const option = screen.getByRole('switch', { name: '生成图文笔记' })
		expect(option.getAttribute('aria-checked')).toBe('false')
		expect(screen.getByText(/下载并保留视频，转录完成后自动生成图文/)).toBeTruthy()
		expect(screen.getByText(/纯音频没有可提取的画面/)).toBeTruthy()
		fireEvent.click(option)
		expect(session.composer.setGenerateIllustrations).toHaveBeenCalledExactlyOnceWith(true)
		session.composer.generateIllustrations = true
		rerender(<IdleHero />)
		expect(option.getAttribute('aria-checked')).toBe('true')
	})
	it.each(['preparing', 'deciding'] as const)('locks the illustration choice during %s', (phase) => {
		session.composer[phase] = true
		render(<IdleHero />)
		const option = screen.getByRole('switch', { name: '生成图文笔记' })
		expect(option.hasAttribute('disabled')).toBe(true)
		fireEvent.click(option)
		expect(session.composer.setGenerateIllustrations).not.toHaveBeenCalled()
	})
	it('shows subtitle checking and the reason for using speech recognition', () => {
		session.composer.items = [
			{ id: 'checking', input: 'https://youtu.be/checking', label: '检查字幕', kind: 'url', stage: 'subtitles', progress: null },
			{ id: 'fallback', input: 'https://youtu.be/fallback', label: '自动字幕视频', kind: 'url', stage: 'ready', progress: null,
				subtitleReason: '仅找到平台自动字幕，已改用语音识别。' },
		]
		render(<MediaInputProgress />)
		expect(screen.getByText('正在读取人工字幕')).toBeTruthy()
		expect(screen.getByText('仅找到平台自动字幕，已改用语音识别。')).toBeTruthy()
	})
	it('keeps file selection, text and submission available during background transcription', () => {
		session.busy = true
		session.inputBusy = false
		session.composer.text = 'https://youtu.be/next'
		render(<IdleHero />)
		expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(false)
		expect(screen.getByRole('button', { name: '选择文件' }).hasAttribute('disabled')).toBe(false)
		expect(screen.getByRole('button', { name: '开始转录' }).hasAttribute('disabled')).toBe(false)
		fireEvent.click(screen.getByRole('button', { name: '开始转录' }))
		expect(session.composer.submit).toHaveBeenCalledOnce()
		// Recording retains its existing single-session boundary.
		expect(screen.getByRole('button', { name: '录音转录' }).hasAttribute('disabled')).toBe(true)
	})

	it('opens recording from the home composer', () => {
		render(<IdleHero />)
		fireEvent.click(screen.getByRole('button', { name: '录音转录' }))
		expect(session.setPanel).toHaveBeenCalledExactlyOnceWith('record')
	})
	it('shows confirmed and provisional realtime text while keeping stop available after a cloud failure', () => {
		session.panel = 'record'
		session.recordElapsed = 10
		session.preference.setHomeTab = vi.fn()
		session.recording = { isRecording: true, stopRecord: vi.fn() } as unknown as Session['recording']
		session.realtime = { sessionId: 'live-test', stage: 'error', starting: false, finalizing: false,
			segments: [{ start: 0, stop: 100, text: '已经确认的文字。' }], partial: '不应显示的临时文字', error: '连接中断，录音继续保留。' } as Session['realtime']
		render(<IdleHero />)
		expect(screen.getByText('已经确认的文字。')).toBeTruthy()
		expect(screen.queryByText('不应显示的临时文字')).toBeNull()
		const stop = screen.getByRole('button', { name: m.stopRecording() })
		expect(stop.hasAttribute('disabled')).toBe(false)
		fireEvent.click(stop)
		expect(session.recording.stopRecord).toHaveBeenCalledOnce()
	})
	it('allows text intent classification before an STT model is configured', () => {
		session.preference.modelPath = null
		session.composer.text = '你是谁？'
		render(<IdleHero />)
		expect(screen.getByRole('button', { name: '开始转录' }).hasAttribute('disabled')).toBe(false)
		expect(screen.getByRole('button', { name: 'Qwen3-ASR · 1.7B' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: '先选择或下载语音模型' })).toBeNull()
		expect(screen.queryByRole('button', { name: '更多选项' })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '开始转录' }))
		expect(session.composer.submit).toHaveBeenCalledOnce()
	})

	it('does not submit empty or whitespace input', () => {
		session.preference.modelPath = null
		session.composer.text = '   '
		render(<IdleHero />)
		expect(screen.getByRole('button', { name: '开始转录' }).hasAttribute('disabled')).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '开始转录' }))
		fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', metaKey: true })
		expect(session.composer.submit).not.toHaveBeenCalled()
	})

	it('keeps local attachments staged until send and permits removal', () => {
		session.composer.files = [{ name: '会议.mp4', path: '/local/meeting.mp4' }]
		render(<IdleHero />)
		expect(screen.getByText('会议.mp4')).toBeTruthy()
		expect(session.composer.submit).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '选择文件' }))
		expect(session.browse).toHaveBeenCalledOnce()
		expect(session.composer.submit).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '移除 会议.mp4' }))
		expect(session.composer.removeFile).toHaveBeenCalledExactlyOnceWith('/local/meeting.mp4')
		fireEvent.click(screen.getByRole('button', { name: '开始转录' }))
		expect(session.composer.submit).toHaveBeenCalledOnce()
	})

	it('allows classification of a link while offering speech model setup', () => {
		session.preference.modelPath = null
		session.composer.text = 'https://www.bilibili.com/video/BV123'
		render(<IdleHero />)
		expect(screen.getByRole('button', { name: '开始转录' }).hasAttribute('disabled')).toBe(false)
		fireEvent.click(screen.getByRole('button', { name: '先选择或下载语音模型' }))
		expect(mocks.openSettingsSection).toHaveBeenCalledExactlyOnceWith('models')
	})

	it('allows a mixed draft through the intent gate before requesting an STT model', () => {
		session.preference.modelPath = null
		session.composer.text = '你是谁？'
		session.composer.files = [{ name: '会议.mp4', path: '/local/meeting.mp4' }]
		render(<IdleHero />)
		expect(screen.getByRole('button', { name: '开始转录' }).hasAttribute('disabled')).toBe(false)
		expect(screen.getByRole('button', { name: 'Qwen3-ASR · 1.7B' })).toBeTruthy()
		expect(screen.getByRole('button', { name: '先选择或下载语音模型' })).toBeTruthy()
	})

	it('keeps an invalid HTTP link in the media flow', () => {
		session.composer.text = '帮我下载 HTTP://'
		render(<IdleHero />)
		expect(screen.getByRole('button', { name: '开始转录' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: '发送提问' })).toBeNull()
	})

	it('preserves share text and submits with Enter after IME composition finishes', () => {
		session.composer.text = '复制此链接 https://v.douyin.com/example/ 打开抖音'
		render(<IdleHero />)
		const input = screen.getByRole('textbox', { name: '视频链接或分享文案' }) as HTMLTextAreaElement
		expect(input.value).toBe(session.composer.text)
		fireEvent.change(input, { target: { value: `${session.composer.text}，谢谢` } })
		expect(session.composer.setText).toHaveBeenCalledExactlyOnceWith(`${session.composer.text}，谢谢`)
		fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
		fireEvent.compositionStart(input)
		fireEvent.keyDown(input, { key: 'Enter' })
		expect(session.composer.submit).not.toHaveBeenCalled()
		fireEvent.compositionEnd(input)
		fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
		fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
		expect(session.composer.submit).not.toHaveBeenCalled()
		fireEvent.keyDown(input, { key: 'Enter' })
		fireEvent.keyDown(input, { key: 'Enter', repeat: true })
		expect(session.composer.submit).toHaveBeenCalledOnce()
	})

	it('submits text for classification on Enter and keeps Shift+Enter for newlines', () => {
		session.composer.text = '你是谁？'
		session.preference.modelPath = null
		const { rerender } = render(<IdleHero />)
		const input = screen.getByRole('textbox', { name: '视频链接或分享文案' })
		expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true)
		expect(session.composer.submit).not.toHaveBeenCalled()
		expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
		fireEvent.keyDown(input, { key: 'Enter', repeat: true })
		expect(session.composer.submit).toHaveBeenCalledOnce()
		session.composer.text = ''
		rerender(<IdleHero />)
		fireEvent.keyDown(input, { key: 'Enter' })
		expect(session.composer.submit).toHaveBeenCalledOnce()
		expect(screen.getByRole('button', { name: '开始转录' }).title).toContain('Enter 发送，Shift+Enter 换行')
	})

	it('keeps failed input visible, retries one item and opens CLI Agent settings', () => {
		session.preference.ai = configuredAi()
		session.composer.text = 'https://youtu.be/example'
		session.composer.items = [
			{
				id: 'failed-1',
				input: 'https://youtu.be/example',
				label: 'YouTube 分享',
				kind: 'url',
				stage: 'error',
				progress: null,
				error: '需要登录才能下载',
			},
		]
		render(<IdleHero />)
		expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(session.composer.text)
		expect(screen.getByText('需要登录才能下载')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '重试 YouTube 分享' }))
		expect(session.composer.retry).toHaveBeenCalledExactlyOnceWith('failed-1')
		expect(session.composer.submit).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '配置 CLI Agent' }))
		expect(mocks.openSettingsSection).toHaveBeenCalledExactlyOnceWith('ai')
	})

	it('locks input while processing and shows no invented percentage', () => {
		session.busy = true
		session.composer.text = 'https://xhslink.com/example'
		session.composer.preparing = true
		session.composer.items = [
			{ id: 'download', input: 'https://example.com/audio.mp3', label: '小红书分享', kind: 'url', stage: 'downloading', progress: null },
		]
		render(<IdleHero />)
		expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(true)
		expect(screen.getByRole('button', { name: '选择文件' }).hasAttribute('disabled')).toBe(true)
		expect(screen.getByRole('button', { name: '开始转录' }).hasAttribute('disabled')).toBe(true)
		expect(screen.getByText('正在下载媒体')).toBeTruthy()
		expect(screen.queryByRole('progressbar')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '取消准备' }))
		expect(session.composer.cancel).toHaveBeenCalledOnce()
	})

	it('uses actual download progress in the reusable result-page status area', () => {
		session.composer.items = [
			{ id: 'download', input: 'https://example.com/audio.mp3', label: 'B站视频', kind: 'url', stage: 'downloading', progress: 42.2 },
		]
		render(<MediaInputProgress compact />)
		expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42')
		expect(screen.getByText('正在下载媒体 · 42%')).toBeTruthy()
	})

	it('opens the shared Bilibili account and favorites page for a failed download', () => {
		session.composer.items = [
			{ id: 'bilibili', input: 'https://www.bilibili.com/video/BV1ffso6xEyP/', label: 'B 站视频', kind: 'url', stage: 'error', progress: null, error: '平台拒绝访问（HTTP 412）' },
		]
		render(<MediaInputProgress />)
		fireEvent.click(screen.getByRole('button', { name: '管理 B 站登录' }))
		expect(mocks.openSettingsSection).toHaveBeenCalledExactlyOnceWith('favorites-bilibili')
	})

	it('directs CDN refusal to network settings while preserving login actions for other failures', () => {
		session.composer.items = [
			{ id: 'bilibili', input: 'https://www.bilibili.com/video/BVtest/', label: 'B 站视频', kind: 'url', stage: 'error', progress: null, error: 'B 站视频服务器拒绝下载（HTTP 567）；本次已携带登录态' },
		]
		const { rerender } = render(<MediaInputProgress />)
		expect(screen.queryByRole('button', { name: '管理 B 站登录' })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '网络代理设置' }))
		expect(mocks.openSettingsSection).toHaveBeenCalledExactlyOnceWith('network-proxy')
		session.composer.items.push({ id: 'auth', input: 'https://b23.tv/example', label: '另一条视频', kind: 'url', stage: 'error', progress: null, error: '登录态已失效' })
		rerender(<MediaInputProgress />)
		expect(screen.getByRole('button', { name: '管理 B 站登录' })).toBeTruthy()
		expect(screen.getByRole('button', { name: '网络代理设置' })).toBeTruthy()
	})


	it('uses the requested title and gives clear source and text processing guidance', () => {
		render(<IdleHero />)
		expect(screen.getByRole('heading', { name: 'Speak To Text, Everywhere.' })).toBeTruthy()
		expect(screen.getByText('粘贴视频链接或分享文案，也可以选择本地音视频、直接录音')).toBeTruthy()
		expect(screen.getByLabelText('视频链接来源示例')).toBeTruthy()
		for (const name of ['B 站', 'YouTube', '小红书', '微博']) expect(screen.getByRole('img', { name })).toBeTruthy()
		expect(screen.queryByRole('img', { name: '抖音' })).toBeNull()
		expect(screen.getByText('链接、分享文案、本地文件和录音都可直接转录，无需配置 CLI Agent；完成后展示原始转录。')).toBeTruthy()
		expect(screen.queryByText(/提交的文字由所选 CLI Agent 判断是否为转录请求/)).toBeNull()
		expect(screen.queryByText(/百炼.*判断转录意图|API Key.*业务空间/)).toBeNull()
		expect(screen.getByText('网络视频优先使用合格人工字幕；不可用时在本机进行语音识别')).toBeTruthy()
		expect(screen.queryByText(/向 CLI Agent 提问|由所选 CLI Agent 回答/)).toBeNull()
		expect(screen.queryByRole('region', { name: '输入处理进度' })).toBeNull()
	})

	it.each([undefined, 'manual-first'] as const)('describes conditional cloud upload with subtitle policy %s', (subtitlePolicy) => {
		session.preference.transcriptionService = 'aliyun'
		session.preference.subtitlePolicy = subtitlePolicy
		session.preference.ai = configuredAi()
		render(<IdleHero />)
		expect(screen.getByText('网络视频优先使用合格人工字幕；不可用时上传音频进行语音识别')).toBeTruthy()
		expect(screen.getByText(/提交的文字由所选 CLI Agent 判断是否为转录请求/)).toBeTruthy()
		expect(screen.queryByText(/无需配置 CLI Agent/)).toBeNull()
	})
	it.each(['local', 'aliyun'] as const)('retains direct audio guidance for %s with ASR policy or local attachments', (provider) => {
		session.preference.transcriptionService = provider
		session.preference.subtitlePolicy = 'asr'
		const { rerender } = render(<IdleHero />)
		const hint = provider === 'local' ? '音频在本机转录' : '音频将上传至所选云服务，完成后展示全文'
		expect(screen.getByText(hint)).toBeTruthy()
		expect(screen.queryByText(/网络视频优先使用合格人工字幕/)).toBeNull()
		session.preference.subtitlePolicy = 'manual-first'
		session.composer.files = [{ name: '本地录音.m4a', path: '/local/audio.m4a' }]
		rerender(<IdleHero />)
		expect(screen.getByText(hint)).toBeTruthy()
		expect(screen.queryByText(/网络视频优先使用合格人工字幕/)).toBeNull()
	})

	it.each([null, 'codex'] as const)('keeps link submission available without a configured %s CLI', (agent) => {
		session.preference.ai = structuredClone(DEFAULT_AI)
		session.preference.ai.connection.agent = agent
		session.composer.text = '复制分享链接 https://www.bilibili.com/video/BV123'
		render(<IdleHero />)
		expect(screen.getByText('链接、分享文案、本地文件和录音都可直接转录，无需配置 CLI Agent；完成后展示原始转录。')).toBeTruthy()
		expect(screen.getByRole('button', { name: '开始转录' }).hasAttribute('disabled')).toBe(false)
		fireEvent.click(screen.getByRole('button', { name: '开始转录' }))
		expect(session.composer.submit).toHaveBeenCalledOnce()
		expect(screen.queryByText(/提交的文字由所选 CLI Agent 判断/)).toBeNull()
	})

	it('does not suggest configuring a CLI to fix a download failure when no CLI is enabled', () => {
		session.preference.ai = structuredClone(DEFAULT_AI)
		session.composer.items = [{ id: 'failed', input: 'https://youtu.be/example', label: 'YouTube 视频', kind: 'url',
			stage: 'error', progress: null, error: '下载连接中断，请重试。' }]
		render(<MediaInputProgress />)
		expect(screen.getByText('下载连接中断，请重试。')).toBeTruthy()
		expect(screen.getByRole('button', { name: '重试 YouTube 视频' })).toBeTruthy()
		expect(screen.getByRole('button', { name: '选择本地文件' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: '配置 CLI Agent' })).toBeNull()
	})

	it('requires a speech model only for a file-only draft', () => {
		session.preference.modelPath = null
		session.composer.files = [{ name: '会议.mp4', path: '/local/meeting.mp4' }]
		render(<IdleHero />)
		expect(screen.getByRole('button', { name: '开始转录' }).hasAttribute('disabled')).toBe(true)
		expect(screen.getByRole('button', { name: '先选择或下载语音模型' })).toBeTruthy()
	})

	it('shows ordinary guidance without displaying it as an error or CLI conversation', () => {
		session.composer.notice = '这里用于音视频转文字。请粘贴视频链接、选择文件或开始录音。'
		render(<MediaInputProgress compact />)
		expect(screen.getByRole('status').textContent).toBe(session.composer.notice)
		expect(screen.queryByRole('alert')).toBeNull()
		expect(screen.queryByRole('region', { name: 'CLI 对话' })).toBeNull()
		expect(screen.queryByText('输入处理记录')).toBeNull()
	})

	it('keeps input disabled and cancellation visible while deciding without media items', () => {
		session.busy = true
		session.composer.preparing = true
		session.composer.deciding = true
		render(<IdleHero />)
		expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(true)
		expect(screen.getByRole('status').textContent).toBe('Agent 正在处理转录请求')
		fireEvent.click(screen.getByRole('button', { name: '取消判断' }))
		expect(session.composer.cancel).toHaveBeenCalledOnce()
	})

	it('offers CLI configuration when the selected Harness is not configured', () => {
		session.composer.harnessErrorCode = 'configuration'
		session.composer.error = '请先配置可用的 CLI Agent。'
		render(<MediaInputProgress />)
		expect(screen.getByRole('alert').textContent).toBe(session.composer.error)
		fireEvent.click(screen.getByRole('button', { name: '配置 CLI Agent' }))
		expect(mocks.openSettingsSection).toHaveBeenCalledExactlyOnceWith('ai')
		expect(screen.queryByRole('button', { name: '配置百炼意图判断' })).toBeNull()
	})

	it('retries a CLI Harness failure with the retained draft', () => {
		session.composer.harnessErrorCode = 'agent'
		session.composer.error = 'CLI Agent 执行失败，请重试。'
		render(<MediaInputProgress />)
		fireEvent.click(screen.getByRole('button', { name: '重试转录请求' }))
		expect(session.composer.submit).toHaveBeenCalledOnce()
		expect(screen.queryByRole('button', { name: '配置 CLI Agent' })).toBeNull()
	})
})
