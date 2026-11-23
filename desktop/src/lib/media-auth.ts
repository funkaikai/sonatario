import { invoke } from '@tauri-apps/api/core'

/** Only status crosses the webview boundary; Cookie data stays in the native process. */
export interface BilibiliAuthStatus {
	state: 'missing' | 'ready' | 'expired'
	expiresAt?: number
	accountName?: string
}

/** QR tickets and login cookies remain in the native process. */
export interface BilibiliQrCode {
	sessionId: string
	modules: boolean[][]
	expiresAt: number
}

export interface BilibiliQrPoll {
	state: 'waiting' | 'confirming' | 'expired' | 'authenticated'
	auth?: BilibiliAuthStatus
}

export function bilibiliAuthStatus() {
	return invoke<BilibiliAuthStatus>('bilibili_auth_status')
}

/** The native command owns file selection and filtering. Null means the picker was cancelled. */
export function importBilibiliCookies() {
	return invoke<BilibiliAuthStatus | null>('import_bilibili_cookies')
}

export function clearBilibiliAuth() {
	return invoke<BilibiliAuthStatus>('clear_bilibili_auth')
}

export function startBilibiliQrLogin(requestId: string) {
	return invoke<BilibiliQrCode>('start_bilibili_qr_login', { requestId })
}

export function pollBilibiliQrLogin(sessionId: string) {
	return invoke<BilibiliQrPoll>('poll_bilibili_qr_login', { sessionId })
}

export function cancelBilibiliQrLogin(sessionId: string) {
	return invoke<void>('cancel_bilibili_qr_login', { sessionId })
}
