import { autoProjectName } from '~/lib/project-name'
import { saveTranscript, TRANSCRIPT_VERSION, type TranscriptRecord } from '~/lib/transcripts-store'
import type { Preference } from '~/providers/preference'
import type { RealtimeResult } from '~/lib/realtime-asr'
import { REALTIME_MODEL } from '~/lib/realtime-asr'
import type { Segment } from '~/lib/transcript'

export interface RecordingFinished {
	path: string
	name: string
	warning?: string
	realtimeSessionId?: string | null
}

interface RealtimeCompletion {
	sessionId: string | null
	segments: Segment[]
	finish: () => Promise<RealtimeResult | null>
}

/** Always save the audio, including when realtime finalization fails. Interim text is never saved. */
export async function saveRecordingProject(payload: RecordingFinished, preference: Preference, realtime: RealtimeCompletion) {
	const isRealtime = Boolean(payload.realtimeSessionId)
	let result: RealtimeResult | null = null
	if (isRealtime) {
		if (payload.realtimeSessionId !== realtime.sessionId) {
			result = { segments: [], error: '实时会话已失去连接，录音仍已保留，可使用文件转录重新识别。' }
		} else {
			try {
				result = await realtime.finish()
			} catch {
				result = { segments: realtime.segments, error: '实时转录未能完成，录音和已确认文字已保留。' }
			}
		}
		result ??= { segments: realtime.segments, error: '实时转录未返回定稿，录音和已确认文字已保留。' }
	}
	const name = autoProjectName(payload.name, 'record')
	const createdAt = new Date()
	const transcriptionSource = isRealtime ? { provider: 'aliyun' as const, model: REALTIME_MODEL, region: 'cn-beijing' } : undefined
	const record: TranscriptRecord = {
		version: TRANSCRIPT_VERSION, name, sourcePath: payload.path, createdAt: createdAt.toISOString(),
		language: preference.modelOptions.lang, modelPath: isRealtime ? null : preference.modelPath,
		transcriptionSource, segments: result?.segments ?? [],
	}
	const saved = await saveTranscript({
		...record, createdAt, projectsPath: preference.projectsPath, moveSourceMedia: true,
	})
	return {
		saved,
		record: { ...record, sourcePath: saved?.mediaPath ?? payload.path },
		isRealtime,
		error: result?.error,
		// Real-time already recognized this recording. Never upload it a second time automatically.
		transcribeAfterRecording: !isRealtime && preference.autoTranscribeAfterRecording,
	}
}
