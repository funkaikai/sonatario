import { listen } from '@tauri-apps/api/event'
import { remove } from '@tauri-apps/plugin-fs'
import { useEffect, useRef, useState } from 'react'
import { hasConfiguredAgent } from '~/lib/ai/config'
import { DOUYIN_TRANSCRIPTION_UNAVAILABLE, extractMediaUrls, hasMediaLink, MediaInputError, mediaPlatform, resolveMediaInput, supportsMediaUrlTranscription } from '~/lib/media-input'
import { cancelMediaDownload, downloadMedia, ensureMediaDownloader } from '~/lib/media-download'
import { readMediaSubtitles, type SubtitlePayload } from '~/lib/media-subtitles'
import { lockModel } from '~/lib/model-lock'
import { canTranscribe } from '~/lib/transcription-source'
import type { NamedPath } from '~/lib/types'
import type { Preference } from '~/providers/preference'
import type { EnqueueItem, TranscribeQueue } from './transcribe-queue-types'
import { runTranscriptionHarness } from '~/lib/transcription-harness'
import { COLLECTION_SELECTION_LIMIT, isMediaCollectionUrl, type CollectionMembership } from '~/lib/media-collection'
import type { MediaTaskPlan, MediaTaskSource } from '~/lib/media-task-plan'
import { parseMediaPlanningSkillIdentity, type MediaPlanningSkillIdentity, type MediaPlanningSkillSnapshot } from '~/lib/media-planning-skill'
import { useCollectionPreview } from './use-collection-preview'
import { favoriteMembership, uniqueFavorites, FAVORITES_LIMIT, type FavoriteSelection, type FavoriteReference } from '~/lib/favorites'
import { expandMediaTask } from './media-task-expansion'

export interface MediaInputItem {
	id: string
	label: string
	kind: 'text' | 'url' | 'file'
	stage: 'queued' | 'parsing' | 'downloading' | 'preparing' | 'subtitles' | 'ready' | 'error' | 'cancelled'
	/** Last phase actually entered in this attempt, including after failure or cancellation. */
	phase?: 'parsing' | 'downloading' | 'preparing' | 'subtitles'
	subtitleReason?: string
	progress: number | null
	error?: string
	sourceUrl?: string
	favorite?: FavoriteReference
	collection?: CollectionMembership
	planningSkill?: MediaPlanningSkillIdentity
}

interface PendingItem extends MediaInputItem {
	input: string
	/** Frozen for this input and its retries; never reads a later draft's choice. */
	generateIllustrations?: boolean
	file?: NamedPath
	plan?: MediaTaskPlan
	taskSource?: MediaTaskSource
	originText?: string
	skill?: MediaPlanningSkillSnapshot
	/** Selected semantic members retry the exact URL, without planning or expanding again. */
	resolvedTask?: boolean
}

interface DownloadProgress {
	requestId: string
	stage: 'downloading' | 'preparing'
	progress: number | null
}

let counter = 0
function nextId() {
	return `media-${Date.now()}-${++counter}`
}
function errorMessage(cause: unknown) {
	const message = typeof cause === 'object' && cause !== null && 'message' in cause ? String(cause.message) : String(cause)
	return message.split(/\n\s*Location:/, 1)[0].trim()
}
function retryable(item: MediaInputItem) {
	return item.stage === 'error' || item.stage === 'cancelled'
}

export function useMediaComposer(preference: Preference, queue: TranscribeQueue) {
	const collections = useCollectionPreview()
	const [text, setText] = useState('')
	const [files, setFiles] = useState<NamedPath[]>([])
	const [generateIllustrations, setIllustrations] = useState(false)
	const illustrationsRef = useRef(false)
	const [items, setItems] = useState<PendingItem[]>([])
	const [preparing, setPreparing] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [deciding, setDeciding] = useState(false)
	const [notice, setNotice] = useState<string | null>(null)
	const [harnessErrorCode, setHarnessErrorCode] = useState<MediaInputError['code'] | null>(null)
	const draftRef = useRef({ text, files })
	const itemsRef = useRef(items)
	const runningRef = useRef(false)
	const mounted = useRef(true)
	const abortRef = useRef<AbortController | null>(null)
	const requestRef = useRef<{ id: string; itemId: string } | null>(null)
	const live = useRef({ preference, queue })
	live.current = { preference, queue }

	function updateDraft(next: typeof draftRef.current) {
		draftRef.current = next
		if (mounted.current) {
			setText(next.text)
			setFiles(next.files)
		}
	}
	function commit(next: PendingItem[]) {
		itemsRef.current = next
		if (mounted.current) setItems(next)
	}
	function patch(id: string, changes: Partial<PendingItem>) {
		commit(itemsRef.current.map((item) => (item.id === id ? { ...item, ...changes } : item)))
	}
	function setGenerateIllustrations(value: boolean) {
		if (runningRef.current || !mounted.current) return
		illustrationsRef.current = value
		setIllustrations(value)
	}

	useEffect(() => {
		mounted.current = true
		const unlisten = listen<DownloadProgress>('media-download-progress', ({ payload }) => {
			const request = requestRef.current
			if (!mounted.current || !request || request.id !== payload.requestId || abortRef.current?.signal.aborted) return
			patch(request.itemId, { stage: payload.stage, phase: payload.stage, progress: payload.progress })
		})
		return () => {
			mounted.current = false
			abortRef.current?.abort()
			if (requestRef.current) void cancelMediaDownload(requestRef.current.id).catch(() => undefined)
			void unlisten.then((stop) => stop())
		}
	}, [])

	function addFiles(incoming: NamedPath[]) {
		if (runningRef.current) return
		const combined = [...draftRef.current.files]
		const paths = new Set(combined.map((file) => file.path))
		for (const file of incoming) {
			if (!paths.has(file.path)) {
				paths.add(file.path)
				combined.push(file)
			}
		}
		updateDraft({ ...draftRef.current, files: combined })
		resetFeedback()
	}

	function resetFeedback() {
		setError(null)
		setNotice(null)
		setHarnessErrorCode(null)
	}

	async function attempt(work: (controller: AbortController) => Promise<void>) {
		if (runningRef.current || !mounted.current) return
		runningRef.current = true
		setPreparing(true)
		resetFeedback()
		const controller = new AbortController()
		abortRef.current = controller
		try {
			await work(controller)
		} catch (cause) {
			if (mounted.current && !controller.signal.aborted) {
				setError(errorMessage(cause))
			}
		} finally {
			abortRef.current = null
			runningRef.current = false
			if (mounted.current) { setPreparing(false); setDeciding(false) }
		}
	}

	async function process(pending: PendingItem[], snapshot: Preference, controller: AbortController) {
		if (!pending.length || controller.signal.aborted || !mounted.current) return
		const unlock = lockModel()
		const attemptIds = new Set(pending.map((item) => item.id))
		const temporaryPaths = new Set<string>()
		const acceptedPaths = new Set<string>()
		let handedToQueue = false
		const handoff = (file: EnqueueItem) => {
			// The first completed input opens its result. Later downloads must not steal selection.
			if (handedToQueue) live.current.queue.enqueue([file], snapshot, false)
			else live.current.queue.enqueue([file], snapshot)
			handedToQueue = true
			temporaryPaths.delete(file.path)
			acceptedPaths.add(file.path)
		}
		commit(itemsRef.current.map((item) => attemptIds.has(item.id) && retryable(item)
			? { ...item, stage: 'queued', phase: undefined, progress: null, error: undefined, subtitleReason: undefined } : item))
		try {
			// Finish all collection selections before any audio is downloaded or submitted.
			const prepared: PendingItem[] = []
			for (const item of pending) {
				if (controller.signal.aborted) break
				if (item.kind === 'file') { prepared.push(item); continue }
				if (item.resolvedTask) { prepared.push(item); continue }
				patch(item.id, { stage: 'parsing', phase: 'parsing', progress: null, error: undefined })
				try {
					const links = item.plan?.sources ?? (item.taskSource ? [item.taskSource]
						: await resolveMediaInput(item.input, snapshot.ai.connection, controller.signal))
					if (controller.signal.aborted) break
					if (!links.length) throw new Error('未找到可用媒体链接，请检查输入后重试。')
					const supported = links.filter(({ url }) => supportsMediaUrlTranscription(mediaPlatform(url)))
					if (supported.length < links.length) setNotice(DOUYIN_TRANSCRIPTION_UNAVAILABLE)
					const targets: PendingItem[] = item.kind === 'url' ? supported.slice(0, 1).map(({ url }) => ({ ...item, input: url }))
						: supported.map((link) => ({ id: nextId(), label: new URL(link.url).hostname, input: link.url,
							kind: 'url', stage: 'queued', progress: null, skill: item.skill ?? item.plan?.skill,
							...(item.generateIllustrations ? { generateIllustrations: true } : {}),
							planningSkill: item.planningSkill,
							...('scope' in link ? { taskSource: link, originText: item.originText ?? item.input } : {}) }))
					for (const target of targets) attemptIds.add(target.id)
					if (item.kind === 'text' || !targets.length) commit(itemsRef.current.flatMap((entry) => entry.id === item.id ? targets : [entry]))
					for (const target of targets) {
						if (controller.signal.aborted) break
						const semanticCollection = target.taskSource?.scope === 'collection' && Boolean(target.taskSource.instruction.trim())
						if (!semanticCollection && !isMediaCollectionUrl(target.input)) {
							if (target.taskSource) { target.resolvedTask = true; patch(target.id, { resolvedTask: true }) }
							prepared.push(target)
							continue
						}
						patch(target.id, { stage: 'parsing', phase: 'parsing', progress: null })
						try {
							if (semanticCollection && !target.skill) throw new Error('本次任务的规划规则缺失，请重新提交。')
							const { page, entries } = semanticCollection
								? await expandMediaTask(target.input, JSON.stringify({ text: target.originText, selection: target.taskSource!.instruction }), snapshot.ai.connection, controller.signal, target.skill!)
								: await collections.choose(target.input, controller.signal, canTranscribe(snapshot))
							if (controller.signal.aborted) break
							const members: PendingItem[] = entries.map((entry) => ({ id: nextId(), kind: 'url', input: entry.url,
								label: entry.title, stage: 'queued', progress: null,
								...(target.generateIllustrations ? { generateIllustrations: true } : {}),
								resolvedTask: true, originText: target.originText, skill: target.skill, planningSkill: target.planningSkill,
								collection: { platform: page.platform, id: page.id, title: page.title, url: page.url, index: entry.index } }))
							for (const member of members) attemptIds.add(member.id)
							commit(itemsRef.current.flatMap((entry) => entry.id === target.id ? members : [entry]))
							prepared.push(...members)
						} catch (cause) {
							if (cause instanceof Error && cause.message === '已取消合集选择') { controller.abort(); break }
							if (!controller.signal.aborted) patch(target.id, { stage: 'error', error: errorMessage(cause), progress: null })
						}
					}
				} catch (cause) {
					if (!controller.signal.aborted) {
						patch(item.id, { stage: 'error', error: errorMessage(cause), progress: null })
					}
				}
			}
			if (pending.some((item) => item.plan || item.taskSource || item.resolvedTask) && prepared.length > COLLECTION_SELECTION_LIMIT) {
				throw new Error(`一次最多处理 ${COLLECTION_SELECTION_LIMIT} 条，请明确较小范围。`)
			}
			if (!controller.signal.aborted && prepared.length && !canTranscribe(snapshot)) throw new Error('请先选择可用的语音识别模型')
			for (const target of prepared) {
				if (controller.signal.aborted) break
				if (target.kind === 'file' && target.file) {
					handoff({ ...target.file, inputId: target.id,
						...(target.generateIllustrations ? { generateIllustrations: true } : {}),
						...(target.planningSkill ? { planningSkill: target.planningSkill } : {}) })
					patch(target.id, { stage: 'ready', progress: null, error: undefined })
					continue
				}
				if (!supportsMediaUrlTranscription(mediaPlatform(target.input))) {
					setNotice(DOUYIN_TRANSCRIPTION_UNAVAILABLE)
					commit(itemsRef.current.filter((item) => item.id !== target.id))
					continue
				}
				patch(target.id, { stage: 'downloading', phase: 'downloading', progress: null, error: undefined })
				try {
					await ensureMediaDownloader(controller.signal)
					if (controller.signal.aborted) break
					const requestId = nextId()
					requestRef.current = { id: requestId, itemId: target.id }
					const downloaded = target.generateIllustrations
						? await downloadMedia(target.input, requestId, true)
						: await downloadMedia(target.input, requestId)
					temporaryPaths.add(downloaded.path)
					if (controller.signal.aborted || !mounted.current) break
					let subtitle: SubtitlePayload | undefined
					if (snapshot.subtitlePolicy === undefined || snapshot.subtitlePolicy === 'manual-first') {
						// Use a separate request ID: a late download cancellation cannot cancel a new read.
						const subtitleRequest = nextId()
						requestRef.current = { id: subtitleRequest, itemId: target.id }
						patch(target.id, { stage: 'subtitles', phase: 'subtitles', progress: null, subtitleReason: '正在检查平台人工字幕…' })
						try {
							const result = await readMediaSubtitles(downloaded.sourceUrl ?? target.input, subtitleRequest)
							if (controller.signal.aborted || !mounted.current) break
							if (result.state === 'accepted') subtitle = { segments: result.segments, source: result.source }
							patch(target.id, { subtitleReason: result.reason })
						} catch (cause) {
							if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'cancelled') controller.abort()
							if (controller.signal.aborted || !mounted.current) break
							patch(target.id, { subtitleReason: '字幕读取失败，已改用语音识别。' })
						}
					}
					if (controller.signal.aborted || !mounted.current) break
					const title = target.collection ? target.label : downloaded.title || target.label || '链接音频'
					handoff({ path: downloaded.path, name: title, source: 'url',
						sourceUrl: downloaded.sourceUrl ?? target.input, inputId: target.id, collection: target.collection,
						...(target.generateIllustrations ? { generateIllustrations: true } : {}),
						...(subtitle ? { subtitle } : {}),
						...(target.planningSkill ? { planningSkill: target.planningSkill } : {}) })
					patch(target.id, { stage: 'ready', label: title, sourceUrl: downloaded.sourceUrl ?? target.input, progress: null })
				} catch (cause) {
					if (!controller.signal.aborted) patch(target.id, { stage: 'error', error: errorMessage(cause), progress: null })
				} finally { requestRef.current = null }
			}
		} catch (cause) {
			if (mounted.current && !controller.signal.aborted) {
				setError(errorMessage(cause))
				commit(itemsRef.current.map((item) => attemptIds.has(item.id) && item.stage !== 'ready' && item.stage !== 'error'
					? { ...item, stage: 'error', error: errorMessage(cause), progress: null } : item))
			}
		} finally {
			if (controller.signal.aborted) commit(itemsRef.current.map((item) => attemptIds.has(item.id)
				&& item.stage !== 'ready' && item.stage !== 'error' ? { ...item, stage: 'cancelled', progress: null } : item))
			if (handedToQueue && mounted.current) updateDraft({
				text: itemsRef.current.some((item) => retryable(item) && item.kind !== 'file') ? draftRef.current.text : '',
				files: draftRef.current.files.filter((file) => !acceptedPaths.has(file.path)),
			})
			await Promise.allSettled([...temporaryPaths].map((path) => remove(path)))
			unlock()
		}
	}

	function snapshot() {
		const current = live.current.preference
		return { ...current, modelOptions: { ...current.modelOptions, lang: 'zh' }, ai: { ...current.ai, connection: { ...current.ai.connection,
			agents: Object.fromEntries(Object.entries(current.ai.connection.agents).map(([id, config]) => [id, { ...config }])) as typeof current.ai.connection.agents,
		} } }
	}

	async function submit() {
		if (runningRef.current || !mounted.current) return
		const draft = draftRef.current
		if (!draft.text.trim() && !draft.files.length) return
		// Freeze the STT/CLI selection before validation or a potentially slow CLI decision.
		const submitted = snapshot()
		const illustrationOptions = illustrationsRef.current ? { generateIllustrations: true } : {}
		await attempt(async (controller) => {
			let plan: MediaTaskPlan | undefined
			const urls = extractMediaUrls(draft.text)
			const onlyUnsupported = urls.length > 0 && urls.every((url) => !supportsMediaUrlTranscription(mediaPlatform(url)))
			if (onlyUnsupported) {
				setNotice(DOUYIN_TRANSCRIPTION_UNAVAILABLE)
				if (!draft.files.length) return
			} else if (draft.text.trim()) {
				setDeciding(hasConfiguredAgent(submitted.ai.connection))
				const result = await runTranscriptionHarness(draft.text, draft.files.length > 0, submitted.ai.connection, controller.signal).catch((cause) => {
					if (mounted.current && !controller.signal.aborted) setHarnessErrorCode(cause instanceof MediaInputError ? cause.code : 'agent')
					throw cause
				})
				if (controller.signal.aborted || !mounted.current) return
				setDeciding(false)
				if (result.notice) {
					setNotice(result.notice)
					return
				}
				if (result.intent !== 'transcribe' && result.intent !== 'missing_source') {
					setNotice(result.intent === 'out_of_scope'
						? '当前 Sonatario 功能只支持音视频转录。请粘贴视频链接、选择音视频文件或开始录音。'
						: '请说明要转录哪段音视频，并附上链接或文件。')
					return
				}
				if (result.intent === 'missing_source' || (!hasMediaLink(draft.text) && !draft.files.length)) {
					setNotice('请粘贴视频链接，或选择要转录的音视频文件。')
					return
				}
				plan = result.plan
			}
			const containsCollection = urls.some(isMediaCollectionUrl)
			if (!canTranscribe(submitted) && !containsCollection) {
				setError('请先选择可用的语音识别模型')
				return
			}
			const failed = itemsRef.current.filter(retryable)
			const planningSkill = parseMediaPlanningSkillIdentity(plan?.skill)
			// Successful inputs already left the draft. Selecting one again is an explicit new job.
			const existingPaths = new Set(failed.filter((item) => item.kind === 'file').map((item) => item.input))
			const newFiles: PendingItem[] = (plan && !plan.includeFiles ? [] : draft.files)
				.filter((file) => !existingPaths.has(file.path))
				.map((file) => ({ id: nextId(), label: file.name, kind: 'file', stage: 'queued', progress: null, input: file.path, file, planningSkill, ...illustrationOptions }))
			// Retained text reuses only failed items; successful URLs never enter a retry again.
			const newText: PendingItem[] =
				!onlyUnsupported && (plan ? plan.sources.length > 0 : hasMediaLink(draft.text)) && !failed.some((item) => item.kind !== 'file')
					? [{ id: nextId(), label: plan?.summary ?? '解析分享内容', input: draft.text, kind: 'text', stage: 'queued', progress: null, plan, skill: plan?.skill, planningSkill, originText: draft.text, ...illustrationOptions }]
					: []
			commit([...itemsRef.current, ...newFiles, ...newText])
			await process([...failed, ...newFiles, ...newText], submitted, controller)
		})
	}

	/** Explicitly selected catalog URLs already express transcription intent. */
	function submitFavorites(entries: FavoriteSelection[]): boolean {
		if (runningRef.current || !mounted.current || !canTranscribe(live.current.preference)) return false
		const chosen = uniqueFavorites(entries.filter(({ source }) => supportsMediaUrlTranscription(source.platform)))
		if (!chosen.length || chosen.length > FAVORITES_LIMIT) return false
		const pending: PendingItem[] = chosen.map(({ source, item }) => ({
			id: nextId(), label: item.title, input: item.url, sourceUrl: item.url, kind: 'url', stage: 'queued', progress: null,
			resolvedTask: true, collection: favoriteMembership(source, item), favorite: { sourceId: source.id, itemId: item.id },
		}))
		const submitted = snapshot()
		commit([...itemsRef.current, ...pending])
		void attempt((controller) => process(pending, submitted, controller))
		return true
	}

	async function retry(id: string) {
		const item = itemsRef.current.find((item) => item.id === id)
		if (!item || !retryable(item) || !canTranscribe(live.current.preference) && !isMediaCollectionUrl(item.input)) return
		const submitted = snapshot()
		// This item passed source validation or CLI intent classification before it was created.
		await attempt((controller) => process([item], submitted, controller))
	}

	function cancel() {
		abortRef.current?.abort()
		if (requestRef.current) void cancelMediaDownload(requestRef.current.id).catch(() => undefined)
	}
	function clear() {
		if (runningRef.current) return
		updateDraft({ text: '', files: [] })
		commit([])
		resetFeedback()
	}
	function editText(next: string) {
		if (runningRef.current) return
		if (draftRef.current.text !== next) commit(itemsRef.current.filter((item) => item.stage === 'ready'))
		updateDraft({ ...draftRef.current, text: next })
		resetFeedback()
	}
	function removeFile(path: string) {
		if (runningRef.current) return
		updateDraft({ ...draftRef.current, files: draftRef.current.files.filter((file) => file.path !== path) })
		commit(itemsRef.current.filter((item) => !(item.kind === 'file' && item.input === path && retryable(item))))
		resetFeedback()
	}

	return {
		text,
		setText: editText,
		files,
		generateIllustrations,
		setGenerateIllustrations,
		addFiles,
		removeFile,
		items,
		preparing,
		error,
		submit,
		submitFavorites,
		retry,
		cancel,
		clear,
		deciding,
		notice,
		harnessErrorCode,
		collectionPreview: collections.preview,
	}
}

export type MediaComposer = ReturnType<typeof useMediaComposer>
