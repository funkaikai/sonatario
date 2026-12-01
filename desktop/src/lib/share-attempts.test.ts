import { beforeEach, describe, expect, it, vi } from 'vitest'
import { allowPlatformRetry, editShareArticle, shareBatch, shareEdit, shareVersionKey, startShareRevision, submitShareDrafts } from './share-attempts'
import { safeDraftUrl, SHARE_PLATFORMS } from './share-platforms'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
beforeEach(() => vi.clearAllMocks())
const article = { title: '文章', text: '第一段。\n\n第二段。' }
const saved = [
	{ platform: 'csdn', status: 'saved', draftUrl: 'https://editor.csdn.net/md?articleId=12' },
	{ platform: 'zhihu', status: 'saved', draftUrl: 'https://zhuanlan.zhihu.com/p/34/edit' },
	{ platform: 'juejin', status: 'saved', draftUrl: 'https://juejin.cn/editor/drafts/56' },
]

describe('multi-platform draft attempts', () => {
	it('sends all three platforms in one request, retains results, and blocks duplicate sends', async () => {
		let finish!: (value: unknown) => void
		invoke.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
		const platforms = SHARE_PLATFORMS.map((platform) => platform.id)
		const pending = submitShareDrafts('all', platforms, article)
		expect(shareBatch('all')?.results.every((result) => result.status === 'pending')).toBe(true)
		await submitShareDrafts('all', platforms, article)
		finish({ results: saved }); await pending
		await submitShareDrafts('all', platforms, article)
		expect(invoke).toHaveBeenCalledTimes(1)
		expect(invoke).toHaveBeenCalledWith('share_save_drafts', { platforms, article })
		expect(shareBatch('all')?.results).toEqual(saved)
	})
	it('retries only confirmed failures while preserving saved and uncertain results and the original article', async () => {
		invoke.mockResolvedValueOnce({ results: [saved[0], { platform: 'zhihu', status: 'failed', error: { code: 'share_not_authenticated' } }, { platform: 'juejin', status: 'uncertain' }] })
		await submitShareDrafts('partial', ['csdn', 'zhihu', 'juejin'], article)
		invoke.mockResolvedValueOnce({ results: [saved[1]] })
		await submitShareDrafts('partial', ['csdn', 'zhihu', 'juejin'], { title: '不能改写同次补发', text: '不同文字' })
		expect(invoke).toHaveBeenLastCalledWith('share_save_drafts', { platforms: ['zhihu'], article })
		expect(shareBatch('partial')?.results.find((result) => result.platform === 'juejin')?.status).toBe('uncertain')
		allowPlatformRetry('partial', 'juejin')
		invoke.mockResolvedValueOnce({ results: [saved[2]] })
		await submitShareDrafts('partial', ['juejin'], article)
		expect(shareBatch('partial')?.results.every((result) => result.status === 'saved')).toBe(true)
	})
	it('treats malformed, duplicate and unsafe results independently without losing valid receipts', async () => {
		invoke.mockResolvedValueOnce({ results: [saved[0], saved[1], saved[1], { ...saved[2], draftUrl: 'https://evil.test/' }] })
		await submitShareDrafts('bad-response', ['csdn', 'zhihu', 'juejin'], article)
		expect(shareBatch('bad-response')?.results.map((result) => result.status)).toEqual(['saved', 'uncertain', 'uncertain'])
	})
	it('never automatically retries an unclassified transport failure or exposes extension details', async () => {
		invoke.mockRejectedValueOnce({ message: 'Cookie=secret' })
		await submitShareDrafts('unknown', ['csdn'], article)
		expect(shareBatch('unknown')?.results[0]).toMatchObject({ status: 'uncertain' })
		expect(JSON.stringify(shareBatch('unknown'))).not.toContain('secret')
		await submitShareDrafts('unknown', ['csdn'], article)
		expect(invoke).toHaveBeenCalledTimes(1)
	})
	it('allows retry after explicit preflight rejection without marking a draft as saved', async () => {
		invoke.mockRejectedValueOnce({ code: 'share_disconnected' })
		await submitShareDrafts('preflight', ['zhihu'], article)
		expect(shareBatch('preflight')?.results[0].status).toBe('failed')
		invoke.mockResolvedValueOnce({ results: [saved[1]] })
		await submitShareDrafts('preflight', ['zhihu'], article)
		expect(shareBatch('preflight')?.results[0].status).toBe('saved')
	})
	it('locks the submitted snapshot and retains old receipts when explicitly editing a new version', async () => {
		const key = 'revision-edit'
		editShareArticle(key, article)
		invoke.mockResolvedValueOnce({ results: [saved[0]] })
		await submitShareDrafts(key, ['csdn'], shareEdit(key)!.article)
		editShareArticle(key, { title: '不应直接改写', text: '不应直接改写' })
		expect(shareEdit(key)?.article).toEqual(article)
		startShareRevision(key)
		expect(shareEdit(key)?.version).toBe(1)
		const next = { title: '新标题', text: '新正文' }
		editShareArticle(key, next)
		invoke.mockResolvedValueOnce({ results: [saved[0]] })
		await submitShareDrafts(shareVersionKey(key, 1), ['csdn'], shareEdit(key)!.article)
		expect(invoke).toHaveBeenLastCalledWith('share_save_drafts', { platforms: ['csdn'], article: next })
		expect(shareBatch(key)?.article).toEqual(article)
		expect(shareBatch(key)?.results).toEqual([saved[0]])
	})
	it('cannot start a new version while writing or with an unconfirmed platform result', async () => {
		const key = 'revision-uncertain'
		let finish!: (value: unknown) => void
		invoke.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
		const pending = submitShareDrafts(key, ['juejin'], article)
		startShareRevision(key)
		expect(shareEdit(key)).toBeUndefined()
		finish({ results: [{ platform: 'juejin', status: 'uncertain' }] }); await pending
		startShareRevision(key)
		expect(shareEdit(key)).toBeUndefined()
		allowPlatformRetry(key, 'juejin')
		startShareRevision(key)
		expect(shareEdit(key)?.version).toBe(1)
	})
})

describe('platform draft URL boundaries', () => {
	it('accepts only each platform own draft editor', () => {
		for (const platform of SHARE_PLATFORMS) for (const result of saved) {
			expect(safeDraftUrl(platform.id, result.draftUrl)).toBe(platform.id === result.platform)
		}
	})
	it.each(['http://juejin.cn/editor/drafts/1', 'https://juejin.cn:443/editor/drafts/1',
		'https://juejin.cn/editor/drafts/1?publish=1', 'https://juejin.cn/editor/drafts/1#x',
		'https://juejin.cn@evil.test/editor/drafts/1', 'https://juejin.cn.evil.test/editor/drafts/1',
		'https://juejin.cn/post/1'])('rejects unsafe draft URL %s', (url) => expect(safeDraftUrl('juejin', url)).toBe(false))
})
