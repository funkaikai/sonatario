import { invoke } from '@tauri-apps/api/core'
import type { Segment } from './transcript'

export const REALTIME_MODEL = 'qwen-audio-3.1-asr-flash-streaming'
export const REALTIME_EVENT = 'aliyun_realtime'

export type RealtimeStage = 'idle' | 'connecting' | 'listening' | 'finalizing' | 'completed' | 'error'
export interface RealtimeResult {
	segments: Segment[]
	error?: string
}
export interface RealtimeEvent extends RealtimeResult {
	sessionId: string
	stage: Exclude<RealtimeStage, 'idle'>
	/** Revisable text; never append this to the saved segments. */
	partial: string
}

const errors: Record<string, string> = {
	cloud_not_configured: '请先在设置 → 云端识别引擎 → 阿里云百炼中填写 API Key。',
	cloud_region: '请使用北京地域的百炼 API Key。',
	cloud_workspace: '百炼业务空间 ID 不正确，请检查设置。',
	cloud_auth: '百炼认证失败或未开通权限，请检查 API Key 和模型服务。',
	cloud_service: '百炼实时转录未能继续，请检查模型权限和配置；本地录音和已确认文字会保留。',
	cloud_quota: '百炼请求受限，请检查额度或稍后重试。',
	cloud_network: '百炼实时连接中断，请检查网络；本地录音和已确认的文字会保留。',
	cloud_invalid_response: '百炼返回了无法识别的实时结果，请结束录音后重试。',
	cloud_live_busy: '已有实时转录正在进行，请先结束当前录音。',
	cloud_live_timeout: '等待百炼响应超时，本地录音和已确认的文字会保留。',
	cloud_live_buffer: '网络发送过慢，实时转录已停止；本地录音和已确认的文字会保留。',
	cloud_live_limit: '已达到单次实时转录上限，请结束录音后新建任务。',
	cloud_live_missing: '实时会话已结束，已确认的文字会保留。',
	cloud_invalid_request: '实时转录参数不正确，请重新开始录音。',
	cancelled: '实时转录已取消，已确认的文字已保留。',
}

/** Only known native codes become UI messages; arbitrary exceptions can contain service bodies or credentials. */
export function getErrorMessage(cause: unknown): string {
	if (cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' && typeof errors[cause.code] === 'string') return errors[cause.code]
	return '实时转录未完成，请检查百炼配置和网络；本地录音和已确认的文字会保留。'
}

export function startRealtimeAsr(sessionId: string, language?: string) {
	return invoke<void>('aliyun_realtime_start', { options: { sessionId, ...(language ? { language } : {}) } })
}
export function finishRealtimeAsr(sessionId: string) {
	return invoke<RealtimeResult>('aliyun_realtime_finish', { sessionId })
}
export function abortRealtimeAsr(sessionId: string) {
	return invoke<void>('aliyun_realtime_abort', { sessionId })
}
