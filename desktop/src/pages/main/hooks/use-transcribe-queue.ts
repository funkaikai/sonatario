import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import * as webview from '@tauri-apps/api/webviewWindow'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import successSound from '~/assets/success.mp3'
import { m } from '~/paraglide/messages.js'
import { trackGpuOutOfMemory, trackTranscribeCancelled, trackTranscribeFailed, trackTranscribeStarted, trackTranscribeSucceeded } from '~/lib/analytics'
import * as config from '~/lib/config'
import { KEEP_AWAKE, startKeepAwake, stopKeepAwake } from '~/lib/keep-awake'
import { validPath } from '~/lib/media'
import { exportTranscript, sharedFolder, summarizeResults, tauriExportIo, type AutoExportResult } from '~/lib/auto-export'
import { openPath } from '~/lib/app'
import { notify } from '~/lib/notify'
import { autoProjectName } from '~/lib/project-name'
import { gpuOutOfMemoryBefore, rememberGpuOutOfMemory } from '~/lib/gpu-memory'
import { fatalRunError, isGpuOutOfMemory, isUserError, serverErrorCodes } from '~/lib/server-errors'
import type { Segment, Transcript } from '~/lib/transcript'
import type { TranscriptRecord } from '~/lib/transcripts-store'
import type { ProjectSource } from '~/lib/types'
import { ErrorModalContext } from '~/providers/error-modal'
import { withoutUnsupportedOptions } from '~/lib/model'
import { lockModel } from '~/lib/model-lock'
import { getCloudAsrSettings, transcribeCloud, cancelCloudTranscription, acknowledgeCloudTranscription, isCloudProvider, type CloudProviderConfig, type CloudProgress } from '~/lib/cloud-asr'
import { cloudConcurrency } from '~/lib/transcription-concurrency'
import { cloudSource, usesCloud } from '~/lib/transcription-source'
import { parseSubtitlePayload, type SubtitlePayload } from '~/lib/media-subtitles'
import { type Preference, usePreferenceProvider } from '~/providers/preference'

import type { BatchProgress, BatchSummary, EnqueueItem, Job, TranscribeQueue } from './transcribe-queue-types'
import { useProjectEdits } from './use-project-edits'
export { reconcileProjectName } from './use-project-edits'
export type { BatchProgress, BatchSummary, EnqueueItem, Job, JobStatus, TranscribeQueue } from './transcribe-queue-types'
let jobCounter = 0
function nextJobId() {
	jobCounter += 1
	return `job-${jobCounter}`
}

/** Options shared by every file of a run (diarize / vad model paths). */
async function buildSharedOptions(preference: Preference) {
	if (preference.modelMetadata?.capabilities.engine === 'qwen3-asr') return {}
	const requiresVad = preference.modelMetadata?.capabilities.requires_vad ?? false
	const needsFolder = preference.diarizeEnabled || preference.stableTimestampsEnabled || requiresVad
	const modelsFolder = needsFolder ? await invoke<string>('get_models_folder') : null
	return {
		...(preference.diarizeEnabled ? { diarize_model: `${modelsFolder}/${config.diarizeModelFilename}` } : {}),
		...(preference.stableTimestampsEnabled || requiresVad ? { vad_model: `${modelsFolder}/${config.vadModelFilename}` } : {}),
		...(preference.stableTimestampsEnabled ? { stable_timestamps: true } : {}),
	}
}
/** Reload the current model on the CPU. False when even that failed, so the original error stands. */
async function reloadOnCpu(preference: Preference): Promise<boolean> {
	try {
		await invoke('load_model', {
			modelPath: preference.modelPath,
			gpuDevice: preference.gpuDevice,
			noGpu: true,
			unloadTimeoutMinutes: preference.unloadTimeoutMinutes,
		})
		return true
	} catch (error) {
		console.error('reloading on the CPU after the GPU ran out of memory failed', error)
		return false
	}
}

function errorParts(error: unknown) {
	const object = typeof error === 'object' && error !== null ? (error as { code?: string; message?: string }) : null
	return { code: object?.code, message: object?.message || String(error) }
}

interface Execution {
	preference: Preference
	cloud: Promise<CloudProviderConfig> | null
	subtitle?: SubtitlePayload
	cancelled: boolean
	cloudRequestId?: string
	localStarted?: boolean
}
interface QueueBatch {
	startedAt: number
	ids: Set<string>
	exports: Promise<AutoExportResult | null>[]
}

/** Local inference has one lane; independent cloud jobs have a bounded pool. */
export function useTranscribeQueue(): TranscribeQueue {
	const preference = usePreferenceProvider()
	const preferenceRef = useRef(preference)
	preferenceRef.current = preference
	const { setState: setErrorModal } = useContext(ErrorModalContext)
	const [jobs, setJobs] = useState<Job[]>([])
	const jobsRef = useRef<Job[]>([])
	const [selectedId, setSelectedId] = useState<string | null>(null)
	const selectedIdRef = useRef<string | null>(null)
	const [running, setRunning] = useState(false)
	const runningRef = useRef(false)
	const mounted = useRef(true)
	const executions = useRef(new Map<string, Execution>())
	const active = useRef(new Map<string, Execution>())
	const batchRef = useRef<QueueBatch | null>(null)
	const [batch, setBatch] = useState<BatchProgress | null>(null)
	const [batchSummary, setBatchSummary] = useState<BatchSummary | null>(null)
	const pumpRef = useRef<() => void>(() => {})
	const listenersReady = useRef<Promise<unknown>>(Promise.resolve())

	const commit = useCallback((next: Job[]) => {
		jobsRef.current = next
		if (mounted.current) setJobs(next)
	}, [])
	const patch = useCallback((id: string, changes: Partial<Job>) => {
		commit(jobsRef.current.map((job) => job.id === id ? { ...job, ...changes } : job))
	}, [commit])
	const select = useCallback((id: string | null) => {
		selectedIdRef.current = id
		setSelectedId(id)
	}, [])
	const { persist, saveJob, updateSegmentText, setSegmentSpeaker, renameJob, previewJobName, prepareCloudNote, prepareArticleUsage, applyCloudNote,
		setJobSummary, setJobThread, setJobReadingDraft, setJobReadingSpeakerAttribution, setJobReadingAnnotations, setJobNote, setSpeakerName } = useProjectEdits({ jobsRef, preferenceRef, patch })

	useEffect(() => {
		mounted.current = true
		const local = (id: string) => {
			const run = active.current.get(id)
			return run && !run.cloud && !run.subtitle && !run.cancelled ? run : null
		}
		const unlisteners: Promise<UnlistenFn>[] = [
			listen<{ requestId: string; progress: number }>('local_transcribe_progress', ({ payload }) => {
				if (local(payload.requestId) && payload.progress >= 0 && payload.progress <= 100) patch(payload.requestId, { progress: payload.progress })
			}),
			listen<{ requestId: string; segment: Segment }>('local_transcribe_segment', ({ payload }) => {
				if (!local(payload.requestId)) return
				const job = jobsRef.current.find((job) => job.id === payload.requestId)
				if (job) patch(job.id, { segments: [...job.segments, payload.segment] })
			}),
			listen<CloudProgress>('cloud_asr_progress', ({ payload }) => {
				for (const [id, run] of active.current) {
					if (!run.cancelled && run.cloudRequestId === payload.requestId) patch(id, { cloudStage: payload.stage, cloudProgress: payload.progress })
				}
			}),
		]
		listenersReady.current = Promise.all(unlisteners)
		return () => {
			mounted.current = false
			for (const [id, run] of active.current) {
				run.cancelled = true
				if (run.cloudRequestId) void cancelCloudTranscription(run.cloudRequestId).catch(() => undefined)
				else if (run.localStarted) void invoke('cancel_local_transcription', { requestId: id }).catch(() => undefined)
			}
			stopKeepAwake(KEEP_AWAKE.queue)
			unlisteners.forEach((promise) => { void promise.then((unlisten) => unlisten()) })
		}
	}, [patch])

	const autoExportJob = useCallback(async (job: Job, segments: Segment[], current = preferenceRef.current): Promise<AutoExportResult | null> => {
		if (!current.autoExport.enabled || segments.length === 0) return null
		const result = await exportTranscript(
			{ name: job.name, path: job.path, segments, summary: job.summary, speakerNames: job.speakerNames }, current.autoExport,
			{ direction: current.textAreaDirection, theme: current.exportOptions.theme,
				showTimestamps: current.exportOptions.showTimestamps, showSpeakers: current.exportOptions.showSpeakers,
				speakerLabel: m.speakerPrefix(), labels: { transcript: m.exportTranscript(), summary: m.exportSummary() } },
			tauriExportIo(current.projectsPath), { skipped: (names) => m.autoExportSkipped({ names }), fallback: m.autoExportFallback() },
		)
		patch(job.id, { exported: result })
		return result
	}, [patch])

	const snapshotExecution = useCallback((id: string, input: Preference, subtitle?: SubtitlePayload) => {
		// Preference contains setter functions, so clone the data that execution consumes explicitly.
		const current: Preference = { ...input, modelOptions: { ...input.modelOptions },
			modelMetadata: input.modelMetadata ? structuredClone(input.modelMetadata) : null,
			autoExport: structuredClone(input.autoExport), exportOptions: input.exportOptions ? { ...input.exportOptions } : input.exportOptions }
		const provider = current.transcriptionService
		const cloud = !subtitle && usesCloud(current) && isCloudProvider(provider) ? getCloudAsrSettings().then((settings) => {
			const entry = settings.providers.find((entry) => entry.config.provider === provider)
			if (!entry?.hasCredentials) throw new Error('请先在设置 → 云端识别引擎中填写所选云服务的凭据。')
			return { ...entry.config }
		}) : null
		// Queued jobs may wait before a slot opens; retain their error for that job without an unhandled rejection.
		void cloud?.catch(() => undefined)
		executions.current.set(id, { preference: current, cloud, subtitle, cancelled: false })
		return current
	}, [])

	const refreshBatch = useCallback(() => {
		const group = batchRef.current
		if (!group || group.ids.size < 2) return
		const members = jobsRef.current.filter((job) => group.ids.has(job.id))
		const done = members.filter((job) => !['queued', 'running'].includes(job.status)).length
		setBatch({ total: group.ids.size, done, startedAt: group.startedAt, secondsPerFile: null })
	}, [])

	const finishBatch = useCallback((group: QueueBatch) => {
		setBatch(null)
		const members = jobsRef.current.filter((job) => group.ids.has(job.id))
		if (!members.some((job) => job.status === 'done')) return
		const finished = preferenceRef.current
		if (finished.soundOnFinish) void new Audio(successSound).play().catch(() => undefined)
		if (finished.focusOnFinish) {
			void webview.getCurrentWebviewWindow().unminimize()
			void webview.getCurrentWebviewWindow().setFocus()
		}
		if (group.ids.size < 2) return
		void Promise.all(group.exports).then((exports) => {
			if (!mounted.current || batchRef.current) return
			const results = exports.filter((result): result is AutoExportResult => Boolean(result))
			const counts = summarizeResults(results)
			setBatchSummary({ total: group.ids.size, seconds: Math.round((Date.now() - group.startedAt) / 1000), ...counts,
				folder: sharedFolder(results), exceptions: jobsRef.current.filter((job) => group.ids.has(job.id) && job.exported && job.exported.status !== 'exported')
					.map((job) => ({ name: job.name, detail: job.exported?.detail ?? job.exported?.status ?? '' })) })
			void notify(m.batchFinishedTitle(), m.batchFinishedFiles({ count: String(members.filter((job) => job.status === 'done').length) }))
		}).catch(() => undefined)
	}, [])

	const execute = useCallback(async (id: string, run: Execution) => {
		const current = run.preference
		let cloudConfig: CloudProviderConfig | null = null
		let unlock: (() => void) | undefined
		const startedAt = performance.now()
		const job = jobsRef.current.find((job) => job.id === id)!
		const present = () => mounted.current && jobsRef.current.some((item) => item.id === id)
		const check = () => { if (run.cancelled || !present()) throw { code: 'cancelled', message: '转录已取消' } }
		trackTranscribeStarted('main', job.path)
		try {
			await listenersReady.current
			check()
			let result: Transcript
			if (run.subtitle) {
				result = { segments: run.subtitle.segments }
			} else if (run.cloud) {
				cloudConfig = await run.cloud
				check()
				run.cloudRequestId = `cloud-${crypto.randomUUID()}`
				patch(id, { cloudRequestId: run.cloudRequestId, cloudStage: 'preparing', cloudProgress: null,
					transcriptionSource: cloudSource(cloudConfig), modelPath: null, language: 'auto' })
				result = await transcribeCloud({ requestId: run.cloudRequestId, path: job.path, config: cloudConfig })
			} else {
				if (!current.modelPath) throw { code: 'invalid_request', message: m.noModelSelected() }
				patch(id, { transcriptionSource: undefined, cloudRequestId: undefined, cloudStage: undefined, cloudProgress: undefined })
				unlock = lockModel()
				const loadResult = await invoke<string>('load_model', { modelPath: current.modelPath, gpuDevice: current.gpuDevice,
					noGpu: current.noGpu || gpuOutOfMemoryBefore(current.modelPath), unloadTimeoutMinutes: current.unloadTimeoutMinutes })
				if (loadResult === 'gpu_fallback') toast.warning(m.gpuFallbackToCpu(), { position: 'bottom-center', duration: 8000 })
				check()
				const shared = await buildSharedOptions(current)
				let onCpu = current.noGpu || loadResult === 'gpu_fallback' || gpuOutOfMemoryBefore(current.modelPath)
				for (;;) {
					check()
					run.localStarted = true
					try {
						result = await invoke<Transcript>('transcribe', { requestId: id, options: { path: job.path,
							...withoutUnsupportedOptions(current.modelOptions, current.modelMetadata?.capabilities), ...shared } })
						break
					} catch (error) {
						const { code, message } = errorParts(error)
						if (!run.cancelled && !onCpu && isGpuOutOfMemory(code, message) && await reloadOnCpu(current)) {
							onCpu = true
							rememberGpuOutOfMemory(current.modelPath)
							trackGpuOutOfMemory('main', { signal: code === serverErrorCodes.GPU_OUT_OF_MEMORY ? 'error_code' : 'process_death' })
							toast.warning(m.gpuFallbackToCpu(), { position: 'bottom-center', duration: 8000 })
							patch(id, { progress: 0, segments: [] })
						} else throw error
					}
				}
			}
			if (!present()) return
			const seconds = Math.round((performance.now() - startedAt) / 1000)
			const transcriptionSource = run.subtitle?.source ?? (cloudConfig ? cloudSource(cloudConfig) : undefined)
			const modelPath = run.subtitle || cloudConfig ? null : current.modelPath
			const language = run.subtitle?.source.language ?? (cloudConfig ? 'auto' : current.modelOptions.lang)
			patch(id, { status: run.cancelled ? 'cancelled' : 'done', progress: run.cancelled ? 0 : 100,
				cloudArchiveReady: false,
				...(job.generateIllustrations && current.saveTranscripts ? { savingMedia: true } : {}),
				segments: result.segments, seconds, modelPath, language, transcriptionSource, ...(!run.cancelled ? { hydrated: false } : {}) })
			const latest = jobsRef.current.find((item) => item.id === id)!
			const saving = current.saveTranscripts ? latest.savedPath
				? saveJob(id, { modelPath, language, transcriptionSource }) : persist({ ...latest, modelPath, language, transcriptionSource }, result.segments, current) : undefined
			if (saving && !run.cancelled) void saving.then((saved) => { if (saved && present()) patch(id, { cloudArchiveReady: true }) }).catch(() => undefined)
			if (job.generateIllustrations && current.saveTranscripts) {
				void Promise.resolve(saving).catch(() => undefined).then(() => { if (present()) patch(id, { savingMedia: false }) })
			}
			if (!run.cancelled && run.cloudRequestId && saving) void saving.then((saved) => saved ? acknowledgeCloudTranscription(run.cloudRequestId!) : undefined).catch(() => undefined)
			if (run.cancelled) trackTranscribeCancelled('main', job.path)
			else {
				trackTranscribeSucceeded('main', { durationSeconds: seconds, segmentsCount: result.segments.length })
				const exporting = autoExportJob(latest, result.segments, current).catch(() => null)
				batchRef.current?.exports.push(exporting)
			}
		} catch (error) {
			if (!present()) return
			const { code, message } = errorParts(error)
			if (run.cancelled || code === 'cancelled') {
				patch(id, { status: 'cancelled', progress: 0 })
				trackTranscribeCancelled('main', job.path)
			} else {
				patch(id, { status: 'error', progress: 0, error: message })
				const userError = Boolean(code && isUserError(code))
				trackTranscribeFailed('main', job.path, { errorMessage: message, userError })
				if (userError) toast.error(`${m.error()}: ${message}`, { position: 'bottom-center' })
				else setErrorModal?.({ log: message, open: true })
				if (!run.cloud && !run.subtitle && fatalRunError(code, message)) {
					commit(jobsRef.current.map((item) => {
						const waiting = executions.current.get(item.id)
						if (item.status !== 'queued' || !waiting || waiting.cloud || waiting.subtitle || waiting.preference.modelPath !== current.modelPath) return item
						executions.current.delete(item.id)
						return { ...item, status: 'error', error: message }
					}))
				}
			}
		} finally {
			unlock?.()
			active.current.delete(id)
			executions.current.delete(id)
			if (present()) patch(id, { cancelling: false })
			if (mounted.current) pumpRef.current()
		}
	}, [autoExportJob, commit, patch, persist, saveJob, setErrorModal])

	const pump = useCallback(() => {
		if (!mounted.current) return
		let localCount = [...active.current.values()].filter((run) => !run.cloud && !run.subtitle).length
		let cloudCount = [...active.current.values()].filter((run) => run.cloud).length
		const limit = cloudConcurrency(preferenceRef.current.cloudConcurrency)
		for (const job of jobsRef.current) {
			if (job.status !== 'queued' || active.current.has(job.id)) continue
			const run = executions.current.get(job.id)
			if (!run || run.cancelled || (!run.subtitle && (run.cloud ? cloudCount >= limit : localCount >= 1))) continue
			if (run.cloud) cloudCount++; else if (!run.subtitle) localCount++
			active.current.set(job.id, run)
			patch(job.id, { status: 'running', error: undefined, segments: [], readingDraft: undefined })
			void execute(job.id, run)
		}
		const working = active.current.size > 0
		if (working && !runningRef.current) startKeepAwake(KEEP_AWAKE.queue)
		if (!working && runningRef.current) stopKeepAwake(KEEP_AWAKE.queue)
		runningRef.current = working
		setRunning(working)
		refreshBatch()
		if (!working && batchRef.current) {
			const group = batchRef.current
			batchRef.current = null
			finishBatch(group)
		}
	}, [execute, finishBatch, patch, refreshBatch])
	pumpRef.current = pump
	useEffect(() => { pump() }, [preference.cloudConcurrency, pump])

	const enqueue = useCallback((files: EnqueueItem[], snapshot?: Preference, selectFirst = true) => {
		const accepted = files.filter((file) => validPath(file.path.toLowerCase()))
		if (!accepted.length) {
			if (files.length) toast.error(m.supportsFormats(), { position: 'bottom-center' })
			return
		}
		const created = accepted.map((file): Job => {
			const id = nextJobId()
			const subtitle = file.subtitle ? parseSubtitlePayload(file.subtitle) : undefined
			const current = snapshotExecution(id, snapshot ?? preferenceRef.current, subtitle)
			return { id, articleId: crypto.randomUUID(), inputId: file.inputId, name: file.projectName ?? autoProjectName(file.name, file.source ?? 'file'), path: file.path,
				createdAt: new Date().toISOString(), source: file.source ?? 'file', sourceUrl: file.sourceUrl,
				...(file.generateIllustrations ? { generateIllustrations: true } : {}),
				...(file.collection ? { collection: { ...file.collection } } : {}),
				...(file.planningSkill ? { planningSkill: { ...file.planningSkill } } : {}),
				modelPath: subtitle || usesCloud(current) ? null : current.modelPath, transcriptionSource: subtitle?.source,
				language: subtitle?.source.language ?? current.modelOptions.lang, status: 'queued', progress: 0, segments: [] }
		})
		if (!batchRef.current) { batchRef.current = { startedAt: Date.now(), ids: new Set(), exports: [] }; setBatchSummary(null) }
		for (const job of created) batchRef.current.ids.add(job.id)
		commit([...jobsRef.current, ...created])
		if (selectFirst) select(created[0].id)
		pumpRef.current()
	}, [commit, select, snapshotExecution])

	const transcribeJob = useCallback((jobId: string) => {
		const job = jobsRef.current.find((item) => item.id === jobId)
		if (!job?.hydrated || !job.savedPath || !job.path || !['done', 'error', 'cancelled'].includes(job.status) || job.segments.length) return
		const current = snapshotExecution(jobId, preferenceRef.current)
		patch(jobId, { modelPath: usesCloud(current) ? null : current.modelPath, language: current.modelOptions.lang,
			transcriptionSource: undefined, cloudRequestId: undefined, cloudStage: undefined, cloudProgress: undefined,
			status: 'queued', progress: 0, error: undefined, cancelling: false })
		if (!batchRef.current) { batchRef.current = { startedAt: Date.now(), ids: new Set(), exports: [] }; setBatchSummary(null) }
		batchRef.current.ids.add(jobId)
		select(jobId)
		pumpRef.current()
	}, [patch, select, snapshotExecution])

	const hydrate = useCallback((record: TranscriptRecord, savedPath: string, audioPath?: string | null, source?: ProjectSource, selectProject = true, cloudArchiveReady = false) => {
		const existing = jobsRef.current.find((job) => job.savedPath === savedPath)
		if (existing) { if (selectProject) select(existing.id); return existing.id }
		const job: Job = { id: nextJobId(), articleId: record.articleId, name: record.name, path: audioPath || record.sourcePath, createdAt: record.createdAt,
			source, sourceUrl: record.sourceUrl, ...(record.collection ? { collection: { ...record.collection } } : {}),
			...(record.planningSkill ? { planningSkill: { ...record.planningSkill } } : {}),
			modelPath: record.modelPath, transcriptionSource: record.transcriptionSource, language: record.language,
			status: 'done', progress: 100, segments: record.segments, savedPath, cloudNoteId: record.cloudNoteId, cloudArchiveReady, hydrated: true, summary: record.summary,
			thread: record.thread, readingDraft: record.readingDraft, note: record.note, speakerNames: record.speakerNames }
		commit([...jobsRef.current, job])
		if (selectProject) select(job.id)
		return job.id
	}, [commit, select])

	const cancelJob = useCallback((id: string, schedule = true) => {
		const job = jobsRef.current.find((job) => job.id === id)
		if (!job || !['queued', 'running'].includes(job.status)) return
		const run = executions.current.get(id)
		if (!run || run.cancelled) return
		run.cancelled = true
		if (job.status === 'queued') { patch(id, { status: 'cancelled' }); executions.current.delete(id) }
		else {
			patch(id, { cancelling: true })
			if (run.cloudRequestId) void cancelCloudTranscription(run.cloudRequestId).catch(() => undefined)
			else if (run.localStarted) void invoke('cancel_local_transcription', { requestId: id }).catch(() => undefined)
		}
		if (schedule) pumpRef.current()
	}, [patch])
	const cancelCurrent = useCallback(() => {
		const selected = selectedIdRef.current
		const id = selected ?? active.current.keys().next().value
		if (id) cancelJob(id)
	}, [cancelJob])
	const cancelJobs = useCallback((ids: string[]) => {
		for (const id of new Set(ids)) cancelJob(id, false)
		pumpRef.current()
	}, [cancelJob])
	const cancelAll = useCallback(() => cancelJobs(jobsRef.current.map((job) => job.id)), [cancelJobs])
	const openComposer = useCallback(() => select(null), [select])
	const reset = useCallback(() => { cancelAll(); commit([]); select(null) }, [cancelAll, commit, select])
	const exportFinished = useCallback(async () => {
		const results: AutoExportResult[] = []
		for (const job of jobsRef.current.filter((job) => job.status === 'done' && job.segments.length && !job.exported)) {
			const result = await autoExportJob(job, job.segments)
			if (result) results.push(result)
		}
		if (!results.length) return
		const counts = summarizeResults(results)
		const folder = sharedFolder(results)
		toast.success(m.batchFinishedExported({ count: String(counts.exported + counts.fallback) }), { position: 'bottom-center',
			...(folder ? { action: { label: m.openFolder(), onClick: () => void openPath({ name: '', path: folder }) } } : {}) })
	}, [autoExportJob])
	const selectedJob = jobs.find((job) => job.id === selectedId) ?? null
	const activeId = selectedJob?.status === 'running' ? selectedJob.id : jobs.find((job) => job.status === 'running')?.id ?? null
	return { jobs, selectedId, selectedJob, activeId, running, isAborting: jobs.some((job) => Boolean(job.cancelling)),
		hasResults: jobs.some((job) => job.segments.length > 0), selectJob: select, enqueue, transcribeJob, hydrate,
		updateSegmentText, renameJob, previewJobName, prepareCloudNote, prepareArticleUsage, applyCloudNote, getCloudProject: (id) => jobsRef.current.find((job) => job.id === id), setJobSummary, setJobThread, setJobReadingDraft, setJobReadingSpeakerAttribution, setJobReadingAnnotations, setJobNote, setSpeakerName, setSegmentSpeaker,
		cancelJob, cancelJobs, cancelCurrent, cancelAll, openComposer, reset, batch, batchSummary, dismissBatchSummary: useCallback(() => setBatchSummary(null), []),
		unexportedCount: jobs.filter((job) => job.status === 'done' && job.segments.length && !job.exported).length, exportFinished }
}
