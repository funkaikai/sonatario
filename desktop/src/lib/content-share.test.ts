import { describe, expect, it, vi } from 'vitest'
import { allowShareRetry, safeCsdnDraftUrl, shareAttempt, shareError, submitCsdnDraft } from './content-share'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

describe('CSDN draft sharing', () => {
	it.each(['http://editor.csdn.net/md?articleId=12', 'https://editor.csdn.net.evil.test/md?articleId=12',
		'https://user@editor.csdn.net/md?articleId=12', 'https://editor.csdn.net/md?articleId=12&url=evil',
		'https://editor.csdn.net/md?articleId=12#evil', 'javascript:alert(1)', 'https://blog.csdn.net/post/12'])('rejects non-draft destination %s', (url) => {
		expect(safeCsdnDraftUrl(url)).toBe(false)
	})
	it('opens only the known CSDN editor URL', () => expect(safeCsdnDraftUrl('https://editor.csdn.net/md?articleId=123')).toBe(true))
	it('keeps a write outcome across view changes and prevents duplicate saves', async () => {
		let finish!: (value: { draftUrl: string }) => void
		invoke.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
		const article = { title: '文章标题', text: '第一段。\n\n第二段。' }
		const write = submitCsdnDraft('pending-test', article)
		expect(shareAttempt('pending-test')?.pending).toBe(true)
		await submitCsdnDraft('pending-test', article)
		finish({ draftUrl: 'https://editor.csdn.net/md?articleId=123' })
		await write
		await submitCsdnDraft('pending-test', article)
		expect(invoke).toHaveBeenCalledTimes(1)
		expect(invoke).toHaveBeenCalledWith('share_save_csdn_draft', { article })
		expect(shareAttempt('pending-test')?.result?.draftUrl).toContain('articleId=123')
	})
	it('requires explicit review before retrying an uncertain write', async () => {
		invoke.mockRejectedValueOnce({ code: 'share_result_uncertain', message: 'raw sensitive platform response' })
		const article = { title: '测试', text: '文字' }
		await submitCsdnDraft('uncertain-test', article)
		expect(shareAttempt('uncertain-test')?.error?.uncertain).toBe(true)
		const before = invoke.mock.calls.length
		await submitCsdnDraft('uncertain-test', article)
		expect(invoke.mock.calls.length).toBe(before)
		allowShareRetry('uncertain-test')
		expect(shareAttempt('uncertain-test')?.error).toBeUndefined()
	})
	it('treats unexpected result links as uncertain and hides raw extension errors', async () => {
		invoke.mockResolvedValueOnce({ draftUrl: 'https://evil.test/' })
		await submitCsdnDraft('unsafe-test', { title: '标题', text: '内容' })
		expect(shareAttempt('unsafe-test')?.error?.uncertain).toBe(true)
		expect(shareError({ message: 'Cookie=secret' }).message).not.toContain('secret')
	})
})
