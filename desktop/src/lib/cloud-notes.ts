import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Job } from '~/pages/main/hooks/transcribe-queue-types'

export interface CloudNotesSettings {
	kind: 'larkCli' | null
	cliAvailable?: boolean
	configured: boolean
	enabled: boolean
	paused: boolean
	connectionId?: string
	accountId?: string
	tenantId?: string
	spaceName?: string
	spaceId?: string
	currentTranscript?: string
	initializing?: boolean
	recoveryPending?: boolean
}

export interface CloudOperationProgress {
	phase: 'compare' | 'write' | 'images' | 'verify'
	completedImages?: number
	totalImages?: number
}

export type CloudNotePhase = CloudOperationProgress['phase'] | 'prepare' | 'pull'
export interface CloudNoteActivity {
	phase?: CloudNotePhase
	ahead?: number
	completedImages?: number
	totalImages?: number
	kind?: 'reading' | 'illustrated'
	background?: boolean
}

export interface CloudNoteStatus extends CloudNoteActivity {
	state: 'queued' | 'pending' | 'syncing' | 'synced' | 'attention' | 'error' | 'stopping' | 'stopped' | 'stopError'
	lastConfirmedAt?: number
	confirmedImages?: number
	phases?: CloudNotePhase[]
	activitySince?: number
	lastProgressAt?: number
	message?: string
	url?: string
	localBody?: string
	remoteBody?: string
	localTitle?: string
	remoteTitle?: string
	canPush?: boolean
	canPull?: boolean
}

export type ComparedVersions = Pick<CloudNoteStatus, 'localTitle' | 'localBody' | 'remoteTitle' | 'remoteBody'>
export type Decision = 'push' | 'pull' | { title: string; body: string }

let settings: CloudNotesSettings | undefined
let currentTranscript: string | undefined
let initializing = false
let recoveryPending = false
let display: CloudNotesSettings | undefined
export interface CloudNotesAuthorizationPrompt { url: string; qrDataUrl?: string }
let authorization: CloudNotesAuthorizationPrompt | undefined
const statuses = new Map<string, CloudNoteStatus>()
const listeners = new Set<() => void>()

const safeErrors: Record<string, string> = {
	cloud_notes_io: '无法读写云笔记的本机数据。',
	cloud_notes_invalid: '请检查云笔记配置或当前转录。',
	cloud_notes_bound: '连接已绑定知识库。请重新授权原飞书应用。',
	cloud_notes_paused: '云笔记同步已暂停。',
	cloud_notes_identity: '飞书身份与已绑定账户不同。请重新授权原账户。',
	cloud_notes_auth: '飞书配置或授权未完成。请在浏览器完成后重试。',
	cloud_notes_cli_missing: '此安装包缺少内置飞书 CLI，请重新安装 Sonatario。',
	cloud_notes_result_unknown: '远端结果待核对。重新同步会先检查飞书状态。',
	cloud_cli_failed: '飞书 CLI 执行失败，请检查飞书授权、权限和网络。',
	cloud_auth_required: '飞书授权已失效。请重新授权后重试。',
	cloud_permission_denied: '飞书应用缺少所需权限。请检查应用权限后重新授权。',
	cloud_delete_approval_required: '此文档需要删除审批。请在飞书中申请，审批完成后再核对删除结果。',
	cloud_delete_failed: '飞书删除任务失败。请检查该文档的删除权限后重试。',
	cloud_notes_image_invalid: '无法读取本篇图文的截图，请重新生成图文笔记。',
	cloud_rate_limited: '飞书请求过多，请稍后重试。',
	cloud_connection_failed: '无法启动内置飞书 CLI。',
	cloud_timeout: '飞书响应超时。重试时会先核对远端状态。',
	identity_changed: '飞书身份已变化。请重新授权原账户。',
	space_not_private: '目标知识库的私有状态未通过验证。请在飞书检查可见性。',
	target_mismatch: '飞书文档与已有绑定不符。请检查文档是否移动或更名。',
	title_mismatch: '飞书文档与知识库节点的标题不一致，请先在飞书核对。',
	content_limit: '正文超过当前飞书同步支持的大小，请缩短后重试。',
	unsupported_format: '飞书正文包含无法无损同步的格式，请在飞书中处理。',
	unsupported_structure: '飞书文档的章节结构已变化，请在飞书中检查。',
	original_changed: '飞书中的原始转录已改动，请在飞书中核对。',
	remote_changed: '飞书文档已变化，请重新检查后再同步。',
	result_uncertain: '远端写入结果待核对，重试会先读取飞书状态。',
	structural_update_required: '此修改超过当前支持的写入范围，请分批调整。',
	auth_required: '飞书授权已失效。请重新授权后重试。',
	unsupported_content: '飞书文档包含无法无损同步的内容，请在飞书中处理。',
	conflict: '远端文档已变化。请重新对比后再操作。',
	too_large: '笔记或转录超过了飞书同步支持的大小。',
	timeout: '云笔记任务超时。下次重试会先核对远端状态。',
	not_installed: '缺少内置 DSH 运行时，请安装支持云笔记的 Sonatario。',
}

export class CloudNotesError extends Error {
	constructor(readonly code: string) { super(safeErrors[code] ?? '云笔记任务失败，请检查飞书授权、权限和网络。') }
}

export async function cloudNotesInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
	try { return await invoke<T>(command, args) }
	catch (error) {
		const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
		throw new CloudNotesError(typeof code === 'string' ? code : 'unknown')
	}
}

function emit() { for (const listener of listeners) listener() }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
function publishSettings() {
	display = settings && { ...settings, currentTranscript, initializing, recoveryPending }
	emit()
}
export function setCloudNotesContext(input: { currentTranscript?: string; initializing?: boolean; recoveryPending?: boolean }) {
	if ('currentTranscript' in input) currentTranscript = input.currentTranscript
	if ('initializing' in input) initializing = Boolean(input.initializing)
	if ('recoveryPending' in input) recoveryPending = Boolean(input.recoveryPending)
	publishSettings()
}
function acceptSettings(value: CloudNotesSettings) { settings = value; publishSettings(); return value }
export function getCloudNotesCachedSettings() { return settings }
export async function getCloudNotesSettings() { return acceptSettings(await cloudNotesInvoke<CloudNotesSettings>('cloud_notes_get_settings')) }
async function withAuthorization<T>(command: string) {
	const unlisten = await listen<CloudNotesAuthorizationPrompt>('cloud-notes:authorization', ({ payload }) => {
		authorization = payload
		emit()
	})
	try { return await cloudNotesInvoke<T>(command) }
	finally { unlisten(); authorization = undefined; emit() }
}
export async function initializeCloudNotesCli() { return acceptSettings(await withAuthorization<CloudNotesSettings>('cloud_notes_initialize_cli')) }
export async function authorizeCloudNotes() { await withAuthorization('cloud_notes_authorize') }
export function useCloudNotesAuthorization() { return useSyncExternalStore(subscribe, () => authorization) }
export async function checkCloudNotes() { return acceptSettings(await executeCloudNotes<CloudNotesSettings>({ op: 'check' })) }
export async function setCloudNotesPaused(paused: boolean) { return acceptSettings(await cloudNotesInvoke<CloudNotesSettings>('cloud_notes_set_paused', { paused })) }
export function beginCloudNoteStop(projectId: string, connectionId: string) {
	return cloudNotesInvoke<void>('cloud_notes_begin_stop', { projectId, connectionId })
}
export function clearCloudNoteStop(projectId: string, connectionId: string) {
	return cloudNotesInvoke<void>('cloud_notes_clear_stop', { projectId, connectionId })
}
export async function bindCloudNotesSpace(connectionId: string, accountId: string, spaceId: string, name: string) {
	return acceptSettings(await cloudNotesInvoke<CloudNotesSettings>('cloud_notes_set_space', { connectionId, accountId, spaceId, name }))
}
export async function executeCloudNotes<T>(request: Record<string, unknown>, onProgress?: (event: CloudOperationProgress) => void) {
	if (!onProgress) return cloudNotesInvoke<T>('cloud_notes_execute', { request })
	const progressId = crypto.randomUUID()
	let active = true
	const unlisten = await listen<CloudOperationProgress & { progressId: string }>('cloud-notes:progress', ({ payload }) => {
		if (active && payload?.progressId === progressId) onProgress(payload)
	}).catch(() => undefined)
	try { return await cloudNotesInvoke<T>('cloud_notes_execute', { request, progressId }) }
	finally { active = false; unlisten?.() }
}

export function useCloudNotesSettings() { return useSyncExternalStore(subscribe, () => display) }
export function getCloudNoteStatus(id: string) { return statuses.get(id) }
export function useCloudNoteStatus(job?: Pick<Job, 'cloudNoteId' | 'id'> | null) {
	return useSyncExternalStore(subscribe, () => job ? statuses.get(job.cloudNoteId ?? job.id) ?? statuses.get(job.id) : undefined)
}
export function setCloudNoteStatus(id: string, status?: CloudNoteStatus) {
	if (!status) statuses.delete(id)
	else if (status.state === 'stopped') statuses.set(id, { state: 'stopped', message: status.message })
	else {
		const previous = statuses.get(id)
		const keepActivity = previous?.state === 'syncing' && ['synced', 'attention', 'error'].includes(status.state)
		statuses.set(id, {
			url: previous?.url, kind: previous?.kind, lastConfirmedAt: previous?.lastConfirmedAt, confirmedImages: previous?.confirmedImages,
			...(keepActivity ? { phases: previous.phases, phase: previous.phase, completedImages: previous.completedImages, totalImages: previous.totalImages,
				activitySince: previous.activitySince, lastProgressAt: previous.lastProgressAt } : {}),
			...status,
		})
	}
	emit()
}
export function setCloudNoteProgress(id: string, state: 'queued' | 'syncing', activity: CloudNoteActivity = {}) {
	const previous = statuses.get(id)
	const continued = state === 'syncing' && previous?.state === 'syncing'
	const phases = continued ? previous.phases ?? [] : []
	const phase = activity.phase ?? (continued ? previous.phase : undefined)
	const completedImages = activity.completedImages ?? (continued ? previous.completedImages : undefined)
	const totalImages = activity.totalImages ?? (continued ? previous.totalImages : undefined)
	const now = Date.now()
	const changed = previous?.state !== state || phase !== previous.phase || activity.ahead !== previous.ahead ||
		completedImages !== previous.completedImages || totalImages !== previous.totalImages
	setCloudNoteStatus(id, { state, ...activity, phase, completedImages, totalImages,
		phases: phase && !phases.includes(phase) ? [...phases, phase] : phases,
		activitySince: previous?.state === state ? previous.activitySince ?? now : now,
		lastProgressAt: changed ? now : previous?.lastProgressAt ?? now })
}

interface Actions {
	enable(name: string): Promise<void>
	sync(job: Job, decision?: Decision, expected?: ComparedVersions): Promise<void>
	cancel(job: Job): Promise<void>
}
let actions: Actions | undefined
export function registerCloudNoteActions(next: Actions) {
	actions = next
	return () => { if (actions === next) actions = undefined }
}
export function requestCloudNotesEnable(name: string) {
	return actions?.enable(name) ?? Promise.reject(new Error('请从 Sonatario 主窗口启用云笔记。'))
}
export function requestCloudNoteSync(job: Job, decision?: Decision, expected?: ComparedVersions) {
	return actions?.sync(job, decision, expected) ?? Promise.reject(new Error('请从 Sonatario 主窗口同步。'))
}
export function requestCloudNoteCancel(job: Job) {
	return actions?.cancel(job) ?? Promise.reject(new Error('请从 Sonatario 主窗口取消同步。'))
}
