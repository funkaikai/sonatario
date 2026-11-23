import { invoke } from '@tauri-apps/api/core'
import type { SharePlatform } from './share-platforms'
export { SHARE_PLATFORMS, safeDraftUrl, sharePlatform, type SharePlatform } from './share-platforms'

export const CSDN_DRAFTS_URL = 'https://mp.csdn.net/mp_blog/manage/article?status=draft'
export const WECHATSYNC_INSTALL_URL = 'https://wechatsync.com/#install'

export interface ShareConnection {
	serverUrl: string
	hasToken: boolean
	connected: boolean
}
export interface ShareAccount {
	authenticated: boolean
	username?: string
}
export interface ShareArticle {
	title: string
	text: string
}
export interface SharedDraft { draftUrl: string }

export function shareConnectionStatus() { return invoke<ShareConnection>('share_connection_status') }
export function saveShareConnection(token: string) { return invoke<ShareConnection>('share_connection_save', { token: token.trim() }) }
export function checkCsdnAccount() { return invoke<ShareAccount>('share_csdn_auth') }
export function saveCsdnDraft(article: ShareArticle) { return invoke<SharedDraft>('share_save_csdn_draft', { article }) }
export function checkPlatformAccount(platform: SharePlatform) { return invoke<ShareAccount>('share_platform_auth', { platform }) }
export interface PlatformDraftResult {
	platform: SharePlatform
	status: 'saved' | 'failed' | 'uncertain'
	draftUrl?: string
	error?: { code: string }
}
export function savePlatformDrafts(platforms: SharePlatform[], article: ShareArticle) {
	return invoke<{ results: PlatformDraftResult[] }>('share_save_drafts', { platforms, article })
}

/** The only remote destination opened after a write is CSDN's known draft editor. */
export function safeCsdnDraftUrl(value: string): boolean {
	try {
		const url = new URL(value)
		return url.protocol === 'https:' && url.hostname === 'editor.csdn.net' && !url.port && !url.username && !url.password
			&& url.pathname === '/md' && !url.hash && /^\?articleId=\d{1,30}$/.test(url.search)
			&& value === `https://editor.csdn.net/md${url.search}`
	} catch { return false }
}

export function shareError(error: unknown): { message: string; uncertain: boolean } {
	const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
	const messages: Record<string, string> = {
		share_not_connected: '浏览器扩展尚未连接。请按照连接说明配置，然后重新检查。',
		share_disconnected: '浏览器扩展尚未连接。请按照连接说明配置，然后重新检查。',
		share_connection_busy: '扩展连接正在处理其他请求，请稍后重新检查。',
		share_token: '连接 Token 无效，请从 Wechatsync 扩展设置中重新复制。',
		share_invalid_token: '连接 Token 格式无效，请从 Wechatsync 扩展设置中复制完整 Token。',
		share_token_missing: '请先填写扩展生成的 Token 并保存连接配置。',
		share_token_rejected: '扩展拒绝了连接 Token，请从 Wechatsync 设置中重新复制并保存。',
		share_not_authenticated: '请先在安装扩展的浏览器里登录 CSDN，再检查连接。',
		share_invalid_platforms: '请选择 CSDN、知乎或掘金，且不要重复选择平台。',
		share_busy: '已有草稿正在保存，请等待该请求完成后再操作。',
		share_config: '无法保存本机连接配置，请检查 Token 和应用目录权限。',
		share_configuration_io: '无法读写本机连接配置，请检查应用目录权限。',
		share_port: '本机连接端口被占用，请关闭占用端口的程序后重试。',
		share_port_unavailable: '本机连接端口 19527 不可用，请关闭其他 Sonatario 实例或占用端口的程序后重试。',
		share_timeout: '检查连接超时，请确认扩展已启用，并在浏览器登录 CSDN 后重试。',
		share_auth_failed: '无法检查 CSDN 账号，请更新浏览器扩展并确认已登录 CSDN。',
		share_invalid_response: '扩展返回的账号信息无法识别，请更新 Wechatsync 扩展后重试。',
		share_invalid_article: '请填写 1–100 字的标题，正文不能为空且不能超过 1 MB。',
		share_result_uncertain: '保存结果尚未确认。请先打开 CSDN 草稿箱核对，避免重复创建。',
	}
	return { message: typeof code === 'string' && messages[code] || '未能完成操作。请检查扩展连接及 CSDN 登录状态后重试。', uncertain: code === 'share_result_uncertain' }
}

export function platformShareError(error: unknown) {
	const result = shareError(error)
	return { ...result, message: result.message.replace(/CSDN/g, '所选平台') }
}

/** Keep in-flight outcomes across task/view changes; never retry a write automatically. */
export interface ShareAttempt {
	article: ShareArticle
	pending: boolean
	result?: SharedDraft
	error?: ReturnType<typeof shareError>
}
const attempts = new Map<string, ShareAttempt>()
const listeners = new Set<() => void>()
export function subscribeShareAttempts(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export function shareAttempt(key: string) { return attempts.get(key) }
function updateAttempt(key: string, attempt: ShareAttempt) {
	attempts.set(key, attempt)
	// Limit retained article snapshots; in-flight writes must survive view changes.
	for (const [id, value] of attempts) {
		if (attempts.size <= 20) break
		if (id !== key && !value.pending && !value.error?.uncertain) attempts.delete(id)
	}
	listeners.forEach((listener) => listener())
}
export async function submitCsdnDraft(key: string, article: ShareArticle) {
	const previous = attempts.get(key)
	if (previous?.pending || previous?.result || previous?.error?.uncertain) return
	updateAttempt(key, { article: { ...article }, pending: true })
	try {
		const result = await saveCsdnDraft(article)
		if (!safeCsdnDraftUrl(result.draftUrl)) throw { code: 'share_result_uncertain' }
		updateAttempt(key, { article, pending: false, result })
	} catch (error) {
		updateAttempt(key, { article, pending: false, error: shareError(error) })
	}
}
export function allowShareRetry(key: string) {
	const previous = attempts.get(key)
	if (previous && !previous.pending && !previous.result) updateAttempt(key, { article: previous.article, pending: false })
}
