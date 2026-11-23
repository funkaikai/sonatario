// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REALTIME_EVENT, getErrorMessage, type RealtimeEvent, type RealtimeResult } from '~/lib/realtime-asr'
import { useRealtimeAsr } from './use-realtime-asr'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn(),
	callback: null as ((event: { payload: RealtimeEvent }) => void) | null,
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }))

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
	return { promise, resolve, reject }
}
const segment = (text: string, start = 0) => ({ start, stop: start + 100, text })
function event(sessionId: string, changes: Partial<RealtimeEvent> = {}) {
	mocks.callback?.({ payload: { sessionId, stage: 'listening', segments: [], partial: '', ...changes } })
}

beforeEach(() => {
	vi.resetAllMocks()
	mocks.callback = null
	mocks.listen.mockImplementation(async (_name, callback) => { mocks.callback = callback; return mocks.unlisten })
	mocks.invoke.mockImplementation(async (command) => command === 'aliyun_realtime_finish' ? { segments: [] } : undefined)
})
afterEach(cleanup)

describe('百炼实时转录 lifecycle', () => {
	it('subscribes before starting and waits for the native task to be ready before returning its id', async () => {
		const listener = deferred<() => void>()
		mocks.listen.mockReturnValue(listener.promise)
		const ready = deferred<void>()
		mocks.invoke.mockReturnValue(ready.promise)
		const { result } = renderHook(() => useRealtimeAsr())
		let pending!: Promise<string | null>
		act(() => { pending = result.current.start('zh') })
		expect(mocks.listen).toHaveBeenCalledWith(REALTIME_EVENT, expect.any(Function))
		expect(mocks.invoke).not.toHaveBeenCalled()
		expect(result.current.starting).toBe(true)
		await act(async () => { listener.resolve(mocks.unlisten) })
		const sessionId = result.current.sessionId!
		expect(sessionId).toMatch(/^live-[0-9a-f-]{36}$/)
		expect(mocks.invoke).toHaveBeenCalledWith('aliyun_realtime_start', { options: { sessionId, language: 'zh' } })
		expect(result.current.stage).toBe('connecting')
		await act(async () => { ready.resolve(); expect(await pending).toBe(sessionId) })
		expect(result.current.stage).toBe('listening')
		expect(result.current.starting).toBe(false)
	})

	it('blocks duplicate starts synchronously, including the native handshake', async () => {
		const ready = deferred<void>()
		mocks.invoke.mockReturnValue(ready.promise)
		const { result } = renderHook(() => useRealtimeAsr())
		let first!: Promise<string | null>
		await act(async () => {
			first = result.current.start()
			expect(await result.current.start()).toBeNull()
		})
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'aliyun_realtime_start')).toHaveLength(1)
		await act(async () => { ready.resolve(); await first })
		await act(async () => { expect(await result.current.start()).toBeNull() })
	})

	it('replaces revisable text and stores only confirmed sentences, ignoring another session', async () => {
		const { result } = renderHook(() => useRealtimeAsr())
		await act(async () => { await result.current.start() })
		const sessionId = result.current.sessionId!
		act(() => { event('other-id', { partial: '其他录音' }) })
		expect(result.current.partial).toBe('')
		act(() => { event(sessionId, { partial: '我想' }) })
		act(() => { event(sessionId, { partial: '我想说的是' }) })
		expect(result.current.partial).toBe('我想说的是')
		expect(result.current.segments).toEqual([])
		act(() => { event(sessionId, { segments: [segment('我想说的是。')], partial: '下一' }) })
		expect(result.current.segments).toEqual([segment('我想说的是。')])
		expect(result.current.partial).toBe('下一')
	})

	it('waits for the tail sentence and returns the same finish result for duplicate finish calls', async () => {
		const final = deferred<RealtimeResult>()
		mocks.invoke.mockImplementation(async (command) => command === 'aliyun_realtime_finish' ? final.promise : undefined)
		const { result } = renderHook(() => useRealtimeAsr())
		await act(async () => { await result.current.start() })
		const sessionId = result.current.sessionId!
		act(() => { event(sessionId, { segments: [segment('第一句。')], partial: '尾句尚未定稿' }) })
		let finished!: Promise<RealtimeResult | null>
		act(() => { finished = result.current.finish() })
		expect(result.current.finalizing).toBe(true)
		act(() => { event(sessionId, { segments: [segment('第一句。')], partial: '最后一句' }) })
		expect(result.current.stage).toBe('finalizing')
		expect(result.current.finish()).toBe(finished)
		const segments = [segment('第一句。'), segment('最后一句。', 100)]
		await act(async () => { final.resolve({ segments }); expect(await finished).toEqual({ segments }) })
		expect(result.current.segments).toEqual(segments)
		expect(result.current.partial).toBe('')
		expect(result.current.stage).toBe('completed')
		expect(result.current.sessionId).toBe(sessionId)
		expect(mocks.unlisten).toHaveBeenCalledOnce()
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'aliyun_realtime_finish')).toHaveLength(1)
	})

	it('preserves confirmed words on a terminal event and can still finish after a disconnection', async () => {
		const segments = [segment('已确认内容。')]
		mocks.invoke.mockImplementation(async (command) => command === 'aliyun_realtime_finish' ? { segments, error: '百炼连接已断开。' } : undefined)
		const { result } = renderHook(() => useRealtimeAsr())
		await act(async () => { await result.current.start() })
		const sessionId = result.current.sessionId!
		act(() => { event(sessionId, { stage: 'error', segments, partial: '未完成内容', error: '百炼连接已断开。' }) })
		expect(result.current.stage).toBe('error')
		expect(result.current.partial).toBe('')
		act(() => { event(sessionId, { segments: [], partial: '过期事件' }) })
		expect(result.current.segments).toEqual(segments)
		await act(async () => { expect(await result.current.finish()).toEqual({ segments, error: '百炼连接已断开。' }) })
		expect(mocks.invoke).toHaveBeenCalledWith('aliyun_realtime_finish', { sessionId })
	})

	it('returns local confirmed words when finish RPC fails, excluding any provisional words', async () => {
		mocks.invoke.mockImplementation(async (command) => {
			if (command === 'aliyun_realtime_finish') throw { code: 'cloud_live_timeout', message: 'raw secret should not appear' }
		})
		const { result } = renderHook(() => useRealtimeAsr())
		await act(async () => { await result.current.start() })
		const segments = [segment('已经确认。')]
		act(() => { event(result.current.sessionId!, { segments, partial: '尚未确认' }) })
		await act(async () => {
			expect(await result.current.finish()).toEqual({ segments, error: getErrorMessage({ code: 'cloud_live_timeout' }) })
		})
		expect(result.current.partial).toBe('')
		expect(result.current.error).not.toContain('secret')
	})

	it('cancels an in-flight handshake and ignores its late success without reviving recording', async () => {
		const ready = deferred<void>()
		mocks.invoke.mockImplementation(async (command) => command === 'aliyun_realtime_start' ? ready.promise : undefined)
		const { result } = renderHook(() => useRealtimeAsr())
		let starting!: Promise<string | null>
		await act(async () => { starting = result.current.start() })
		const sessionId = result.current.sessionId!
		await act(async () => { await result.current.abort() })
		expect(mocks.invoke).toHaveBeenCalledWith('aliyun_realtime_abort', { sessionId })
		await act(async () => { ready.resolve(); expect(await starting).toBeNull() })
		expect(result.current.stage).toBe('error')
		expect(result.current.starting).toBe(false)
		await act(async () => { expect(await result.current.finish()).toEqual({ segments: [], error: getErrorMessage({ code: 'cancelled' }) }) })
	})

	it('does not start native work if reset happens before listener registration completes', async () => {
		const listener = deferred<() => void>()
		mocks.listen.mockReturnValue(listener.promise)
		const { result } = renderHook(() => useRealtimeAsr())
		let starting!: Promise<string | null>
		act(() => { starting = result.current.start() })
		act(() => { result.current.reset() })
		await act(async () => { listener.resolve(mocks.unlisten); expect(await starting).toBeNull() })
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'aliyun_realtime_start')).toHaveLength(0)
		expect(mocks.unlisten).toHaveBeenCalledOnce()
		expect(result.current.stage).toBe('idle')
		expect(result.current.sessionId).toBeNull()
	})

	it('releases listeners and the active session on unmount, including a delayed registration', async () => {
		const listener = deferred<() => void>()
		mocks.listen.mockReturnValue(listener.promise)
		const { result, unmount } = renderHook(() => useRealtimeAsr())
		let starting!: Promise<string | null>
		act(() => { starting = result.current.start() })
		const sessionId = result.current.sessionId!
		unmount()
		await act(async () => { listener.resolve(mocks.unlisten); await starting })
		expect(mocks.invoke).toHaveBeenCalledWith('aliyun_realtime_abort', { sessionId })
		expect(mocks.unlisten).toHaveBeenCalledOnce()
	})

	it('recovers from start failure with a fresh id and rejects updates from the failed session', async () => {
		mocks.invoke.mockImplementationOnce(async () => { throw { code: 'cloud_auth', message: 'secret-key' } })
		const { result } = renderHook(() => useRealtimeAsr())
		await act(async () => { expect(await result.current.start()).toBeNull() })
		const failedId = result.current.sessionId!
		expect(result.current.error).toBe(getErrorMessage({ code: 'cloud_auth' }))
		await act(async () => { await result.current.start() })
		expect(result.current.sessionId).not.toBe(failedId)
		act(() => { event(failedId, { stage: 'error', error: 'old failure' }) })
		expect(result.current.stage).toBe('listening')
		expect(result.current.error).toBeUndefined()
	})

	it('waits for reset cleanup before opening the next native session', async () => {
		const cleanupDone = deferred<void>()
		mocks.invoke.mockImplementation(async (command) => command === 'aliyun_realtime_abort' ? cleanupDone.promise : undefined)
		const { result } = renderHook(() => useRealtimeAsr())
		await act(async () => { await result.current.start() })
		act(() => { result.current.reset() })
		let restart!: Promise<string | null>
		await act(async () => { restart = result.current.start() })
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'aliyun_realtime_start')).toHaveLength(1)
		await act(async () => { cleanupDone.resolve(); expect(await restart).toBe(result.current.sessionId) })
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'aliyun_realtime_start')).toHaveLength(2)
	})

	it('releases a session that fails immediately after the handshake', async () => {
		mocks.invoke.mockImplementation(async (command, args) => {
			if (command === 'aliyun_realtime_start') event(args.options.sessionId, { stage: 'error', error: '服务连接中断。' })
		})
		const { result } = renderHook(() => useRealtimeAsr())
		await act(async () => { expect(await result.current.start()).toBeNull() })
		expect(mocks.invoke).toHaveBeenCalledWith('aliyun_realtime_abort', { sessionId: result.current.sessionId })
		expect(result.current.error).toBe('服务连接中断。')
		expect(result.current.stage).toBe('error')
	})

	it('does not display arbitrary exception strings or messages', () => {
		for (const error of [new Error('Bearer secret'), 'api-key secret', { code: 'unknown', message: 'private transcript' }, { code: 'constructor' }]) {
			expect(getErrorMessage(error)).toBe(getErrorMessage(null))
		}
	})
})
