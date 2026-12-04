// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executeCloudNotes, getCloudNoteStatus, setCloudNoteProgress, setCloudNoteStatus } from './cloud-notes'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))
beforeEach(() => vi.resetAllMocks())

describe('Feishu operation progress', () => {
	it('routes only this invocation and ignores late events after the result', async () => {
		const stop = vi.fn()
		const report = vi.fn()
		mocks.listen.mockResolvedValue(stop)
		const emit = (progressId: string) => mocks.listen.mock.calls[0][1]({ payload: { progressId, phase: 'images', completedImages: 2, totalImages: 3 } })
		mocks.invoke.mockImplementation(async (_cmd, { progressId }) => {
			emit('unrelated')
			emit(progressId)
			return { revision: 7 }
		})
		expect(await executeCloudNotes({ op: 'write' }, report)).toEqual({ revision: 7 })
		expect(stop).toHaveBeenCalledOnce()
		emit(mocks.invoke.mock.calls[0][1].progressId)
		expect(report).toHaveBeenCalledTimes(1)
		expect(report.mock.calls[0][0]).toMatchObject({ phase: 'images', completedImages: 2 })
	})

	it('cleans up when the runner fails and still executes if progress is unavailable', async () => {
		const stop = vi.fn()
		mocks.listen.mockResolvedValueOnce(stop).mockRejectedValueOnce(new Error('no events'))
		mocks.invoke.mockRejectedValueOnce({ code: 'cloud_timeout' }).mockResolvedValueOnce({ revision: 7 })
		await expect(executeCloudNotes({ op: 'read' }, vi.fn())).rejects.toMatchObject({ code: 'cloud_timeout' })
		expect(stop).toHaveBeenCalledOnce()
		expect(await executeCloudNotes({ op: 'read' }, vi.fn())).toEqual({ revision: 7 })
	})

	it('preserves the last confirmation across attempts and scopes observed stages to one run', () => {
		const id = 'progress-test'
		setCloudNoteStatus(id, { state: 'synced', lastConfirmedAt: 3, url: 'https://feishu.cn', kind: 'illustrated' })
		setCloudNoteProgress(id, 'queued', { ahead: 2 })
		setCloudNoteProgress(id, 'syncing', { phase: 'compare' })
		setCloudNoteProgress(id, 'syncing', { phase: 'images', completedImages: 1, totalImages: 2 })
		setCloudNoteProgress(id, 'syncing', { phase: 'images', completedImages: 2, totalImages: 2 })
		expect(getCloudNoteStatus(id)).toMatchObject({ state: 'syncing', phases: ['compare', 'images'], completedImages: 2, lastConfirmedAt: 3 })
		setCloudNoteStatus(id, { state: 'error', message: '飞书响应超时' })
		expect(getCloudNoteStatus(id)).toMatchObject({ state: 'error', kind: 'illustrated', url: 'https://feishu.cn', lastConfirmedAt: 3 })
		setCloudNoteProgress(id, 'queued')
		expect(getCloudNoteStatus(id)?.completedImages).toBeUndefined()
		expect(getCloudNoteStatus(id)?.phases).toEqual([])
	})
})
