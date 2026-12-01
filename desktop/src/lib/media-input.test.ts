import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI, type AiConnection } from './ai/config'
import {
	extractMediaUrls,
	hasMediaLink,
	MEDIA_INPUT_MAX_LENGTH,
	MEDIA_INPUT_TIMEOUT_MS,
	mediaPlatform,
	parseMediaInputResponse,
	resolveMediaInput,
} from './media-input'

const invokeMock = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
	Channel: class {
		onmessage = () => {}
	},
}))

const connection: AiConnection = structuredClone(DEFAULT_AI.connection)
connection.agent = 'claude'
connection.agents.claude.executable = '/configured/claude'
const douyin = 'https://v.douyin.com/abc/'
const youtube = 'https://youtu.be/xyz'
const resultFor = (urls: string[]) => JSON.stringify({ links: urls.map((url) => ({ url, platform: mediaPlatform(url) })) })
function respond(reply: string) {
	invokeMock.mockResolvedValue(reply)
}

afterEach(() => {
	invokeMock.mockReset()
	vi.useRealTimers()
})

describe('extractMediaUrls', () => {
	it('routes ordinary questions separately while keeping malformed or unsafe HTTP links on the validation path', () => {
		expect(hasMediaLink('你是谁？')).toBe(false)
		expect(hasMediaLink('解释一下 HTTPS 协议')).toBe(false)
		expect(hasMediaLink('看看 HTTPS://example.com/video.mp4')).toBe(true)
		expect(hasMediaLink('http://localhost/test')).toBe(true)
		expect(hasMediaLink('https://')).toBe(true)
	})
	it('extracts a full Douyin share, strips surrounding punctuation and preserves first encounter order', () => {
		expect(extractMediaUrls(`5.28 打开抖音看看【例子】 ${douyin}。复制此链接，打开抖音！\n(${youtube}) ${douyin}`)).toEqual([douyin, youtube])
	})

	it('recognizes an escaped HTTP separator in Douyin share text', () => {
		const share = '8.23 复制打开抖音，看看【野生美貌研究所的作品】谷爱凌面对压力的方法 五分钟哭泣法# 谷爱凌 https\\://v.douyin.com/hnBNglDK9oU/ KwF:/ 03/17 :8pm J@v.SY'
		expect(hasMediaLink(share)).toBe(true)
		expect(extractMediaUrls(share)).toEqual(['https://v.douyin.com/hnBNglDK9oU/'])
	})

	it('keeps meaningful URL punctuation, fragments and percent-encoded values', () => {
		expect(extractMediaUrls('https://media.example.com/test(a).mp4?token=ab%2Fcd&x=1#t=12')).toEqual([
			'https://media.example.com/test(a).mp4?token=ab%2Fcd&x=1#t=12',
		])
		expect(extractMediaUrls('https\\://media.example.com/test(a).mp4?text=http\\://example.com')).toEqual([
			'https://media.example.com/test(a).mp4?text=http\\://example.com',
		])
	})

	it('returns no candidates for ordinary text or file links', () => {
		expect(extractMediaUrls('帮我转写 file:///Users/example/audio.mp3')).toEqual([])
	})

	it('rejects oversized input and link batches', () => {
		expect(() => extractMediaUrls('x'.repeat(MEDIA_INPUT_MAX_LENGTH + 1))).toThrow('输入过长')
		expect(() => extractMediaUrls(Array.from({ length: 21 }, (_, i) => `https://youtu.be/${i}`).join('\n'))).toThrow('最多处理 20')
	})

	it.each([
		'https://user:password@example.com/file.mp4',
		'http://127.1/media.mp3',
		'http://2130706433/file.mp3',
		'http://localhost/media',
		'http://192.168.1.1/media',
		'http://[::1]/media',
		'https\\://user:password@example.com/file.mp4',
		'http\\://127.1/media.mp3',
	])('rejects unsafe input %s', (url) => {
		expect(hasMediaLink(url)).toBe(true)
		expect(() => extractMediaUrls(url)).toThrow()
	})

	it.each([
		['https://www.bilibili.com/video/BV1', 'bilibili'],
		['https://b23.tv/abc', 'bilibili'],
		['https://xhslink.com/a/abc', 'xiaohongshu'],
		['https://www.xiaohongshu.com/explore/abc', 'xiaohongshu'],
		['https://www.youtube.com/watch?v=abc', 'youtube'],
		[douyin, 'douyin'],
		['https://weibo.com/tv/show/1', 'weibo'],
		['https://cdn.example.com/media', 'direct'],
		['https://youtube.com.attacker.example/media', 'direct'],
	])('classifies domains exactly: %s', (url, platform) => {
		expect(mediaPlatform(url)).toBe(platform)
	})
})

describe('parseMediaInputResponse', () => {
	it('uses the original order and actual URL domains instead of a mistaken platform label', () => {
		const reply = JSON.stringify({
			links: [
				{ url: youtube, platform: 'douyin' },
				{ url: douyin, platform: 'youtube' },
			],
		})
		expect(parseMediaInputResponse(reply, [douyin, youtube])).toEqual([
			{ url: douyin, platform: 'douyin' },
			{ url: youtube, platform: 'youtube' },
		])
	})

	it('accepts JSON code fences', () => {
		expect(parseMediaInputResponse(`\`\`\`json\n${resultFor([douyin])}\n\`\`\``, [douyin])).toHaveLength(1)
	})

	it('rejects invented or edited URLs, including a changed signature', () => {
		expect(() => parseMediaInputResponse(resultFor(['https://v.douyin.com/invented/']), [douyin])).toThrow('原文中不存在')
		expect(() => parseMediaInputResponse(resultFor(['https://media.example.com/a.mp4']), ['https://media.example.com/a.mp4?token=original'])).toThrow(
			'原文中不存在',
		)
	})

	it('rejects incomplete results rather than silently dropping inputs', () => {
		expect(() => parseMediaInputResponse(resultFor([douyin]), [douyin, youtube])).toThrow('未完整解析')
		expect(() => parseMediaInputResponse('{"links":[]}', [douyin])).toThrow('未完整解析')
	})

	it.each(['hello', '[]', '{}', '{"links":[{"url":3,"platform":"douyin"}]}', '{"links":[{"url":"https://youtu.be/xyz","platform":"shell"}]}'])(
		'rejects malformed model output %s',
		(reply) => {
			expect(() => parseMediaInputResponse(reply, [youtube])).toThrow()
		},
	)
})

describe('resolveMediaInput', () => {
	it('calls the selected CLI even for a direct media URL and sends only input text data', async () => {
		const url = 'https://media.example.com/audio.mp3'
		respond(resultFor([url]))
		expect(await resolveMediaInput(`帮我转写 ${url}`, connection)).toEqual([{ url, platform: 'direct' }])
		expect(invokeMock).toHaveBeenCalledOnce()
		const [command, { request }] = invokeMock.mock.calls[0]
		expect(command).toBe('execute_agent')
		expect(request.agent).toBe('claude')
		expect(request.prompt).toContain('帮我转写')
		expect(request.prompt).toContain(JSON.stringify({ text: `帮我转写 ${url}`, urls: [url] }))
		expect(request).not.toHaveProperty('apiKey')
	})

	it.each([null, 'codex', 'claude'] as const)('extracts validated share links locally for unconfigured %s without invoking a CLI', async (agent) => {
		const unconfigured = { ...structuredClone(DEFAULT_AI.connection), agent }
		const direct = 'https://media.example.com/audio.mp3?x=1#t=10'
		await expect(resolveMediaInput(`分享（${youtube}） ${douyin} ${youtube} ${direct}`, unconfigured)).resolves.toEqual([
			{ url: youtube, platform: 'youtube' },
			{ url: douyin, platform: 'douyin' },
			{ url: direct, platform: 'direct' },
		])
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('does not use another configured agent when the preferred one has not been configured', async () => {
		const unconfigured = structuredClone(DEFAULT_AI.connection)
		unconfigured.agents.claude.executable = '/configured/claude'
		await expect(resolveMediaInput(youtube, unconfigured)).resolves.toEqual([{ url: youtube, platform: 'youtube' }])
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it.each([
		'http://127.1/media.mp3', 'http://192.168.1.1/media', 'https://user:password@example.com/media.mp4',
		'https://', 'file:///Users/example/audio.mp3', 'ordinary text',
		'x'.repeat(MEDIA_INPUT_MAX_LENGTH + 1),
		Array.from({ length: 21 }, (_, i) => `https://youtu.be/${i}`).join('\n'),
	])('rejects invalid input before any unconfigured CLI request (%#)', async (input) => {
		await expect(resolveMediaInput(input, DEFAULT_AI.connection)).rejects.toMatchObject({ code: 'input' })
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('honors prior cancellation without a configured CLI', async () => {
		await expect(resolveMediaInput(youtube, DEFAULT_AI.connection, AbortSignal.abort())).rejects.toMatchObject({ code: 'cancelled' })
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('rejects invalid selected CLI configuration without choosing another provider', async () => {
		await expect(
			resolveMediaInput(douyin, { ...connection, agents: { ...connection.agents, claude: { executable: 'bad\0path', model: '' } } }),
		).rejects.toMatchObject({ code: 'configuration' })
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('does not send a request for text with no valid link', async () => {
		await expect(resolveMediaInput('这段话不包含链接', connection)).rejects.toMatchObject({ code: 'input' })
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it.each([
		['auth_required', '登录'],
		['permission_denied', '权限'],
		['execution_failed', '调用失败'],
		['incompatible', '版本'],
	])('returns a safe Chinese error for %s without falling back', async (code, message) => {
		invokeMock.mockRejectedValue({ code, message: 'private-response-with-a-secret-key' })
		const result = resolveMediaInput(douyin, connection)
		await expect(result).rejects.toThrow(message)
		await expect(result).rejects.not.toThrow('secret-key')
		expect(invokeMock).toHaveBeenCalledOnce()
	})

	it('rejects an invalid successful response', async () => {
		respond('我建议执行 curl')
		await expect(resolveMediaInput(douyin, connection)).rejects.toMatchObject({ code: 'response' })
	})

	it('cancels immediately even when native execution does not settle', async () => {
		invokeMock.mockImplementation((name) => (name === 'execute_agent' ? new Promise(() => {}) : Promise.resolve()))
		const controller = new AbortController()
		const result = resolveMediaInput(douyin, connection, controller.signal)
		const assertion = expect(result).rejects.toMatchObject({ code: 'cancelled' })
		controller.abort()
		await assertion
		expect(invokeMock.mock.calls.map(([name]) => name)).toEqual(['execute_agent', 'cancel_agent'])
	})

	it('does not call the adapter for an already cancelled task', async () => {
		const controller = new AbortController()
		controller.abort()
		await expect(resolveMediaInput(douyin, connection, controller.signal)).rejects.toMatchObject({ code: 'cancelled' })
		expect(invokeMock).not.toHaveBeenCalled()
	})

	it('bounds an unresponsive CLI request with a timeout and cancels the native process', async () => {
		vi.useFakeTimers()
		invokeMock.mockImplementation((name) => (name === 'execute_agent' ? new Promise(() => {}) : Promise.resolve()))
		const result = resolveMediaInput(douyin, connection)
		const assertion = expect(result).rejects.toThrow('超时')
		await vi.advanceTimersByTimeAsync(MEDIA_INPUT_TIMEOUT_MS)
		await assertion
		expect(invokeMock.mock.calls[1][0]).toBe('cancel_agent')
	})
})
