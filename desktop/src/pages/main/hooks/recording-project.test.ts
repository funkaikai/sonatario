import { beforeEach, describe, expect, it, vi } from 'vitest'
import { saveTranscript } from '~/lib/transcripts-store'
import type { Preference } from '~/providers/preference'
import { saveRecordingProject } from './recording-project'

vi.mock('~/lib/transcripts-store', () => ({ TRANSCRIPT_VERSION: 1, saveTranscript: vi.fn() }))
const final = [{ start: 0, stop: 100, text: '已确认的一句话。' }]
const preference = { modelPath: '/models/local.bin', modelOptions: { lang: 'zh' }, projectsPath: '/projects', autoTranscribeAfterRecording: true } as Preference
const payload = { path: '/tmp/recording.wav', name: '录音.wav', realtimeSessionId: 'live-test' }
beforeEach(() => vi.mocked(saveTranscript).mockReset().mockResolvedValue({ recordPath: '/project/transcript.vibe.json', mediaPath: '/project/audio.wav' }))

describe('recording project finalization', () => {
	it('waits for the final tail and saves realtime text in the same project without submitting a second file transcription', async () => {
		const finish = vi.fn(async () => ({ segments: final }))
		const result = await saveRecordingProject(payload, preference, { sessionId: 'live-test', segments: [], finish })
		expect(finish).toHaveBeenCalledOnce()
		expect(saveTranscript).toHaveBeenCalledWith(expect.objectContaining({
			name: 'Record-录音', sourcePath: '/tmp/recording.wav', segments: final, moveSourceMedia: true, modelPath: null,
			transcriptionSource: { provider: 'aliyun', model: 'qwen-audio-3.1-asr-flash-streaming', region: 'cn-beijing' },
		}))
		expect(result.record.sourcePath).toBe('/project/audio.wav')
		expect(result.transcribeAfterRecording).toBe(false)
	})
	it('preserves local audio and confirmed text when finalization fails', async () => {
		const result = await saveRecordingProject(payload, preference, { sessionId: 'live-test', segments: final, finish: async () => { throw new Error('offline') } })
		expect(saveTranscript).toHaveBeenCalledWith(expect.objectContaining({ segments: final, sourcePath: payload.path }))
		expect(result.error).toContain('已保留')
		expect(result.transcribeAfterRecording).toBe(false)
	})
	it('never associates another live session’s text with this recording', async () => {
		const finish = vi.fn()
		const result = await saveRecordingProject(payload, preference, { sessionId: 'another-session', segments: final, finish })
		expect(finish).not.toHaveBeenCalled()
		expect(result.record.segments).toEqual([])
		expect(result.error).toBeTruthy()
	})
	it('retains ordinary recording auto-transcription when realtime was not started', async () => {
		const finish = vi.fn()
		const result = await saveRecordingProject({ ...payload, realtimeSessionId: undefined }, preference, { sessionId: null, segments: [], finish })
		expect(finish).not.toHaveBeenCalled()
		expect(result.transcribeAfterRecording).toBe(true)
		expect(result.record.transcriptionSource).toBeUndefined()
	})
	it('retains the source recovery path if saving fails', async () => {
		vi.mocked(saveTranscript).mockResolvedValue(null)
		const result = await saveRecordingProject(payload, preference, { sessionId: 'live-test', segments: final, finish: async () => ({ segments: final }) })
		expect(result.saved).toBeNull()
		expect(result.record.sourcePath).toBe(payload.path)
		expect(result.record.segments).toEqual(final)
	})
})
