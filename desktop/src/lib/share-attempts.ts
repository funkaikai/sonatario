import { savePlatformDrafts, platformShareError, safeDraftUrl, type ShareArticle, type SharePlatform } from './content-share'
import { isSharePlatform } from './share-platforms'

export interface PlatformAttempt {
	platform: SharePlatform
	status: 'pending' | 'saved' | 'failed' | 'uncertain' | 'ready'
	draftUrl?: string
	message?: string
}
export interface ShareBatch {
	article: ShareArticle
	pending: boolean
	results: PlatformAttempt[]
}
const batches = new Map<string, ShareBatch>()
interface ShareEdit { article: ShareArticle; version: number }
const edits = new Map<string, ShareEdit>()
const listeners = new Set<() => void>()
export function subscribeShareBatches(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export function shareBatch(key: string) { return batches.get(key) }
export function shareEdit(key: string) { return edits.get(key) }
export function shareVersionKey(key: string, version = 0) { return version ? `${key}:revision:${version}` : key }
function saveEdit(key: string, value: ShareEdit) {
	edits.delete(key)
	edits.set(key, value)
	for (const [id, edit] of edits) {
		if (edits.size <= 20) break
		const batch = batches.get(shareVersionKey(id, edit.version))
		if (id !== key && !batch?.pending && !batch?.results.some((result) => result.status === 'uncertain')) edits.delete(id)
	}
	listeners.forEach((listener) => listener())
}
/** Keep unsent changes across dialog closes without changing the source reading draft. */
export function editShareArticle(key: string, article: ShareArticle) {
	const version = edits.get(key)?.version ?? 0
	const batch = batches.get(shareVersionKey(key, version))
	if (batch?.pending || batch?.results.length) return
	saveEdit(key, { article: { ...article }, version })
}
/** A deliberate new version creates new platform drafts; it never updates existing receipts. */
export function startShareRevision(key: string) {
	const version = edits.get(key)?.version ?? 0
	const batch = batches.get(shareVersionKey(key, version))
	if (!batch?.results.length || batch.pending || batch.results.some((result) => result.status === 'uncertain')) return
	saveEdit(key, { article: { ...batch.article }, version: version + 1 })
}
function update(key: string, next: ShareBatch) {
	batches.set(key, next)
	for (const [id, value] of batches) {
		if (batches.size <= 20) break
		if (id !== key && !value.pending && !value.results.some((result) => result.status === 'uncertain')) batches.delete(id)
	}
	listeners.forEach((listener) => listener())
}

/** A batch is one extension request; previously saved or uncertain destinations are never sent again. */
export async function submitShareDrafts(key: string, selected: SharePlatform[], article: ShareArticle) {
	const previous = batches.get(key)
	if (previous?.pending) return
	const platforms = [...new Set(selected)].filter((platform) => isSharePlatform(platform)
		&& !previous?.results.some((result) => result.platform === platform && ['saved', 'uncertain'].includes(result.status)))
	if (!platforms.length) return
	const snapshot = { ...(previous?.article ?? article) }
	const retained = previous?.results.filter((result) => !platforms.includes(result.platform)) ?? []
	update(key, { article: snapshot, pending: true, results: [...retained, ...platforms.map((platform) => ({ platform, status: 'pending' as const }))] })
	let outcomes: PlatformAttempt[]
	try {
		const response = await savePlatformDrafts(platforms, snapshot)
		outcomes = platforms.map((platform) => {
			const matches = Array.isArray(response?.results) ? response.results.filter((result) => result?.platform === platform) : []
			const result = matches.length === 1 ? matches[0] : undefined
			if (result?.status === 'saved' && typeof result.draftUrl === 'string' && safeDraftUrl(platform, result.draftUrl)) {
				return { platform, status: 'saved', draftUrl: result.draftUrl }
			}
			if (result?.status === 'failed') return { platform, status: 'failed', message: platformShareError(result.error).message }
			return { platform, status: 'uncertain', message: platformShareError({ code: 'share_result_uncertain' }).message }
		})
	} catch (error) {
		const issue = platformShareError(error)
		// Only explicit app-side preflight failures prove no write was sent.
		const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
		const known = ['share_busy', 'share_invalid_platforms', 'share_invalid_article', 'share_token_missing', 'share_disconnected',
			'share_not_connected', 'share_connection_busy', 'share_token_rejected', 'share_port_unavailable', 'share_configuration_io']
		const status = typeof code === 'string' && known.includes(code) ? 'failed' : 'uncertain'
		outcomes = platforms.map((platform) => ({ platform, status, message: status === 'uncertain'
			? platformShareError({ code: 'share_result_uncertain' }).message : issue.message }))
	}
	update(key, { article: snapshot, pending: false, results: [...retained, ...outcomes] })
}

export function allowPlatformRetry(key: string, platform: SharePlatform) {
	const previous = batches.get(key)
	if (!previous || previous.pending) return
	update(key, { ...previous, results: previous.results.map((result) => result.platform === platform && result.status !== 'saved'
		? { platform, status: 'ready' } : result) })
}
