// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI } from '~/lib/ai/config'
import type { Preference } from '~/providers/preference'
import { useSummaries } from './use-summaries'
import { useTranscribeQueue } from './use-transcribe-queue'
import type { Job, TranscribeQueue } from './transcribe-queue-types'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), preference: vi.fn(), stream: vi.fn() }))
vi.mock('@tauri-apps/api/core', async (original) => ({ ...await original<typeof import('@tauri-apps/api/core')>(), invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => undefined) }))
vi.mock('~/providers/preference', () => ({ usePreferenceProvider: mocks.preference }))
vi.mock('~/lib/ai', async (original) => ({ ...await original<typeof import('~/lib/ai')>(), createClient: () => ({ stream: mocks.stream }) }))
vi.mock('~/lib/keep-awake', () => ({ KEEP_AWAKE: { queue: 'queue' }, startKeepAwake: vi.fn(), stopKeepAwake: vi.fn() }))
vi.mock('~/lib/analytics', () => ({
	trackGpuOutOfMemory: vi.fn(), trackTranscribeCancelled: vi.fn(), trackTranscribeFailed: vi.fn(),
	trackTranscribeStarted: vi.fn(), trackTranscribeSucceeded: vi.fn(),
}))

beforeEach(() => {
	vi.resetAllMocks()
	mocks.preference.mockReturnValue({ transcriptionService: 'aliyun', modelPath: null, modelOptions: { lang: 'zh' },
		autoExport: { enabled: false }, exportOptions: {}, saveTranscripts: false,
		ai: { ...DEFAULT_AI, tasks: { ...DEFAULT_AI.tasks, summary: { ...DEFAULT_AI.tasks.summary, enabled: true, autoOnFinish: true } } },
	} as Preference)
	mocks.stream.mockResolvedValue('字幕摘要。')
	mocks.invoke.mockImplementation(async (command: string) => {
		if (command === 'cloud_asr_settings') throw new Error('No ASR credentials')
		return undefined
	})
})
afterEach(cleanup)

function subtitleJob(overrides: Partial<Job> = {}): Job {
	return { id: 'subtitle', name: '人工字幕', path: '/audio.m4a', status: 'done', progress: 100,
		segments: [{ start: 0, stop: 2500, text: '平台人工原语言字幕。' }],
		transcriptionSource: { provider: 'subtitle', model: 'platform-manual', platform: 'youtube', language: 'zh-Hans', kind: 'manual', validation: 'structural-v1' },
		...overrides }
}
function queueWith(jobs: Job[]) {
	return { jobs, setJobSummary: vi.fn(), setJobThread: vi.fn() } as unknown as TranscribeQueue
}

describe('subtitle completion summaries', () => {
	it('auto-summarizes a subtitle job even when React only observes its completed state', async () => {
		const observed: string[][] = []
		const { result } = renderHook(() => {
			const queue = useTranscribeQueue()
			useSummaries(queue)
			observed.push(queue.jobs.map((job) => job.status))
			return queue
		})
		await act(async () => { await Promise.resolve() })
		await act(async () => {
			result.current.enqueue([{ name: '人工字幕', path: '/audio.m4a', subtitle: {
				segments: [{ start: 0, stop: 2500, text: '平台人工原语言字幕。' }],
				source: { provider: 'subtitle', model: 'platform-manual', platform: 'youtube', language: 'zh-Hans', kind: 'manual', validation: 'structural-v1' },
			} }])
		})
		expect(observed.some((statuses) => statuses.includes('queued') || statuses.includes('running'))).toBe(false)
		await waitFor(() => expect(result.current.jobs[0].summary).toBe('字幕摘要。'))
		expect(mocks.stream).toHaveBeenCalledOnce()
		expect(mocks.invoke.mock.calls.map(([command]) => command)).not.toContain('cloud_asr_settings')
	})
	it('keeps completed subtitles present at mount and reopened history manual-only', async () => {
		const queue = queueWith([subtitleJob()])
		const { rerender } = renderHook(() => useSummaries(queue))
		await act(async () => { await Promise.resolve() })
		queue.jobs = [...queue.jobs, subtitleJob({ id: 'reopened', hydrated: true })]
		rerender()
		await act(async () => { await Promise.resolve() })
		expect(mocks.stream).not.toHaveBeenCalled()
	})
	it('does not send completed subtitles when automatic summaries are enabled later', async () => {
		const preference = mocks.preference() as Preference
		preference.ai.tasks.summary.autoOnFinish = false
		const queue = queueWith([])
		const { rerender } = renderHook(() => useSummaries(queue))
		queue.jobs = [subtitleJob()]
		rerender()
		await act(async () => { await Promise.resolve() })
		mocks.preference.mockReturnValue({ ...preference,
			ai: { ...preference.ai, tasks: { ...preference.ai.tasks, summary: { ...preference.ai.tasks.summary, autoOnFinish: true } } } })
		rerender()
		await act(async () => { await Promise.resolve() })
		expect(mocks.stream).not.toHaveBeenCalled()
	})
})
