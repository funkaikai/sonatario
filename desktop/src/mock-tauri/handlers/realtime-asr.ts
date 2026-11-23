// Browser UI demonstration only: no microphone capture, API Key storage, or external connections.
import type { RealtimeEvent, RealtimeResult } from '~/lib/realtime-asr'
import type { Segment } from '~/lib/transcript'
import { emitMockEvent } from '../event-bus'
import type { CommandHandlerMap } from '../types'

const active = new Map<string, { timers: ReturnType<typeof setTimeout>[]; segments: Segment[] }>()
const sample = ['这是百炼实时转录的界面演示。', '麦克风和系统声音可以单独选择，也可以同时采集。', '停止录音后，音频和已确认的文字会一起保存。']

function emit(sessionId: string, stage: RealtimeEvent['stage'], segments: Segment[], partial = '') {
	emitMockEvent('aliyun_realtime', { sessionId, stage, segments: [...segments], partial })
}

export const realtimeAsrHandlers: CommandHandlerMap = {
	aliyun_realtime_start: (args) => {
		const { sessionId } = args.options as { sessionId: string }
		if (active.size) throw { message: '已有实时转录正在运行。' }
		const state = { timers: [] as ReturnType<typeof setTimeout>[], segments: [] as Segment[] }
		active.set(sessionId, state)
		emit(sessionId, 'listening', [])
		for (let index = 0; index < sample.length; index++) {
			state.timers.push(setTimeout(() => emit(sessionId, 'listening', state.segments, sample[index].slice(0, 8)), 900 + index * 2500))
			state.timers.push(setTimeout(() => {
				state.segments.push({ start: index * 250, stop: index * 250 + 200, text: sample[index] })
				emit(sessionId, 'listening', state.segments)
			}, 1800 + index * 2500))
		}
	},
	aliyun_realtime_finish: (args): RealtimeResult => {
		const sessionId = String(args.sessionId)
		const state = active.get(sessionId)
		if (!state) return { segments: [], error: '演示会话已结束。' }
		for (const timer of state.timers) clearTimeout(timer)
		active.delete(sessionId)
		emit(sessionId, 'completed', state.segments)
		return { segments: state.segments }
	},
	aliyun_realtime_abort: (args) => {
		const sessionId = String(args.sessionId)
		const state = active.get(sessionId)
		if (state) for (const timer of state.timers) clearTimeout(timer)
		active.delete(sessionId)
	},
}
