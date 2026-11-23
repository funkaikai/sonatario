import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseSubtitlePayload, readMediaSubtitles } from './media-subtitles'

const api = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => api)
const payload = {
	source: { provider: 'subtitle', model: 'platform-manual', platform: 'youtube', language: 'en', kind: 'manual', validation: 'structural-v1' },
	segments: [{ start: 125, stop: 250, text: 'An original caption.' }],
}
beforeEach(() => vi.resetAllMocks())

describe('native subtitle boundary', () => {
	it('uses the native command with caller request ID, preserving centisecond timing', async () => {
		api.invoke.mockResolvedValue({ ...payload, state: 'accepted', reason: '人工字幕通过结构检查。', url: 'https://signed.example/?ticket=secret' })
		expect(await readMediaSubtitles('https://youtu.be/example', 'request-one')).toEqual({
			...payload, state: 'accepted', reason: '人工字幕通过结构检查。',
		})
		expect(api.invoke).toHaveBeenCalledExactlyOnceWith('read_media_subtitles', { url: 'https://youtu.be/example', requestId: 'request-one' })
	})
	it.each([
		{ segments: [] }, { segments: [{ start: -1, stop: 100, text: 'Invalid' }] },
		{ segments: [{ start: 100, stop: 100, text: 'Invalid' }] },
		{ segments: [{ start: 0, stop: 100, text: '\uFFFD' }] },
		{ segments: [{ start: 0, stop: 1_440_001, text: 'Invalid' }] },
		{ segments: [{ start: 100, stop: 200, text: 'One' }, { start: 50, stop: 200, text: 'Two' }] },
		{ source: { ...payload.source, kind: 'automatic' } },
	])('falls back for a malformed accepted payload: %s', async (change) => {
		api.invoke.mockResolvedValue({ ...payload, ...change, state: 'accepted', reason: 'Checked' })
		expect((await readMediaSubtitles('https://youtu.be/example', 'id')).state).toBe('fallback')
	})
	it('copies the payload before queueing and does not retain untrusted fields', () => {
		const parsed = parseSubtitlePayload({ ...payload, segments: payload.segments.map((segment) => ({ ...segment, signedUrl: 'secret' })) })!
		expect(parsed).toEqual(payload)
		expect(parsed.segments).not.toBe(payload.segments)
	})
	it('uses a safe accepted explanation when the native reason contains sensitive data', async () => {
		api.invoke.mockResolvedValue({ ...payload, state: 'accepted', reason: 'https://example.com/?ticket=secret' })
		const result = await readMediaSubtitles('https://youtu.be/example', 'id')
		expect(result.state).toBe('accepted')
		expect(result.reason).toContain('已采用人工原语言字幕')
		expect(result.reason).not.toMatch(/https:|ticket|secret|改用语音识别/)
	})
	it('keeps cancellation as a rejection and hides unsafe fallback reasons', async () => {
		api.invoke.mockRejectedValueOnce({ code: 'cancelled', message: '已取消字幕读取' })
		await expect(readMediaSubtitles('https://youtu.be/example', 'id')).rejects.toMatchObject({ code: 'cancelled' })
		api.invoke.mockResolvedValue({ state: 'fallback', reason: 'https://example.com/?ticket=secret' })
		expect((await readMediaSubtitles('https://youtu.be/example', 'id')).reason).not.toMatch(/https:|ticket|secret/)
	})
})
