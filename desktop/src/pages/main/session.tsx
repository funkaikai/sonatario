import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { webviewWindow } from '@tauri-apps/api'
import * as dialog from '@tauri-apps/plugin-dialog'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import * as config from '~/lib/config'
import { pathToNamedPath } from '~/lib/fs'
import { cleanupPartialDownloads, listInstalledModels, type InstalledModel } from '~/lib/model'
import { notifyTranscriptsChanged } from '~/lib/transcripts-store'
import { saveRecordingProject, type RecordingFinished } from './hooks/recording-project'
import { KEEP_AWAKE, stopKeepAwake } from '~/lib/keep-awake'
import type { NamedPath, ProjectSource } from '~/lib/types'
import { useConfirmExit } from '~/lib/use-confirm-exit'
import { hasUnsavedNoteDrafts, subscribeNoteDrafts } from './components/note-editor-state'
import { hasPersonalDrafts, subscribePersonalDrafts } from './components/personal-editor-state'
import { hasUnsavedActionDrafts, subscribeActionDrafts } from './components/personal-actions'
import { hotkeyRecordingActive } from '~/providers/hotkey'
import { useRecordingShortcut } from '~/providers/recording-shortcut'
import { ErrorModalContext } from '~/providers/error-modal'
import { usePreferenceProvider, type Preference } from '~/providers/preference'
import { useAudioDownload } from '~/pages/home/hooks/use-audio-download'
import { useRecording } from '~/pages/home/hooks/use-recording'
import { useDropTarget } from './hooks/use-drop-target'
import { useMediaComposer, type MediaComposer } from './hooks/use-media-composer'
import { useSummaries, type Summaries } from './hooks/use-summaries'
import { useProofreading, type Proofreading } from './hooks/use-proofreading'
import { useIllustratedNotes } from './hooks/use-illustrated-notes'
import { useTranscriptChat, type TranscriptChat } from './hooks/use-transcript-chat'
import { useTranscribeQueue, type TranscribeQueue } from './hooks/use-transcribe-queue'
import { useCloudNoteSync } from './hooks/use-cloud-note-sync'
import { CloudNotesOnboarding } from './components/cloud-notes-onboarding'

export type SessionMode = 'idle' | 'working' | 'done'
export type IdlePanel = 'none' | 'record' | 'link'

type Recording = ReturnType<typeof useRecording>
type AudioDownload = ReturnType<typeof useAudioDownload>

export interface Session {
	mode: SessionMode
	queue: TranscribeQueue
	composer: MediaComposer
	busy: boolean
	/** Input preparation and recording block a new draft; background transcriptions do not. */
	inputBusy: boolean
	/** AI summaries of finished transcripts (settings → Summarize). */
	summaries: Summaries
	proofreading: Proofreading
	illustrations: ReturnType<typeof useIllustratedNotes>
	chat: TranscriptChat
	preference: Preference
	dragging: boolean
	panel: IdlePanel
	setPanel: (panel: IdlePanel) => void
	recording: Recording
	savingRecording: boolean
	realtime: ReturnType<typeof useRecordingShortcut>['realtime']
	recordElapsed: number
	link: AudioDownload
	collectingFolder: boolean
	browse: () => Promise<void>
	startNew: () => void
	/** Return to the current draft and failed inputs without clearing them or stopping jobs. */
	resumeInput: () => void
}

const SessionContext = createContext<Session | null>(null)

export function useSession() {
	const session = useContext(SessionContext)
	if (!session) throw new Error('useSession must be used inside <SessionProvider>')
	return session
}

const mediaExtensions = [...config.audioExtensions, ...config.videoExtensions]

export function SessionProvider({ children }: { children: ReactNode }) {
	const hasUnsavedNotes = useSyncExternalStore(subscribeNoteDrafts, hasUnsavedNoteDrafts)
	const hasUnsavedPersonal = useSyncExternalStore(subscribePersonalDrafts, hasPersonalDrafts)
	const hasUnsavedActions = useSyncExternalStore(subscribeActionDrafts, hasUnsavedActionDrafts)
	const navigate = useNavigate()
	const preference = usePreferenceProvider()
	const recordingShortcut = useRecordingShortcut()
	const { setState: setErrorModal } = useContext(ErrorModalContext)
	const queue = useTranscribeQueue()
	const summaries = useSummaries(queue)
	const proofreading = useProofreading(queue)
	const illustrations = useIllustratedNotes(queue)
	useCloudNoteSync(queue, preference.projectsPath, illustrations)
	const chat = useTranscriptChat(queue)
	const composer = useMediaComposer(preference, queue)
	const [panel, setPanel] = useState<IdlePanel>('none')
	const manualRecording = useRecording(() => setPanel('record'))
	const [savingRecording, setSavingRecording] = useState(false)
	const recording = useMemo(
		() => ({ ...manualRecording, isRecording: manualRecording.isRecording || recordingShortcut.isShortcutRecording }),
		[manualRecording, recordingShortcut.isShortcutRecording],
	)
	const inputBusy = composer.preparing || recordingShortcut.isShortcutRecording
		|| recording.isRecording || savingRecording || recordingShortcut.realtime.starting || recordingShortcut.realtime.finalizing
	const busy = inputBusy || queue.running
	const [pendingLiveProofreading, setPendingLiveProofreading] = useState<string | null>(null)
	const [collectingFolder, setCollectingFolder] = useState(false)
	const [recordElapsed, setRecordElapsed] = useState(0)

	const enqueueRef = useRef(queue.enqueue)
	useEffect(() => {
		enqueueRef.current = queue.enqueue
	}, [queue.enqueue])
	const recordingCompletionRef = useRef({
		hydrate: queue.hydrate,
		transcribeJob: queue.transcribeJob,
		preference,
		realtime: recordingShortcut.realtime,
	})
	useEffect(() => {
		recordingCompletionRef.current = { hydrate: queue.hydrate, transcribeJob: queue.transcribeJob, preference, realtime: recordingShortcut.realtime }
	}, [preference, queue.hydrate, queue.transcribeJob, recordingShortcut.realtime])

	const enqueuePaths = useCallback(
		async (paths: string[], source: ProjectSource) => {
			if (inputBusy) return
			const files: NamedPath[] = []
			for (const item of paths) {
				// A picked or dropped path may be a folder — detect and expand to its media files.
				const isMediaFile = mediaExtensions.some((ext) => item.toLowerCase().endsWith(`.${ext.toLowerCase()}`))
				if (isMediaFile) {
					files.push({ ...(await pathToNamedPath(item)), source })
					continue
				}
				setCollectingFolder(true)
				try {
					const expanded = await invoke<string[]>('glob_files', {
						folder: item,
						patterns: mediaExtensions,
						recursive: preference.advancedTranscribeOptions.includeSubFolders,
					})
					for (const path of expanded) files.push({ ...(await pathToNamedPath(path)), source })
				} catch {
					files.push({ ...(await pathToNamedPath(item)), source })
				} finally {
					setCollectingFolder(false)
				}
			}
			if (files.length) {
				if (source === 'file') {
					composer.addFiles(files)
					queue.openComposer()
				}
				else enqueueRef.current(files)
			}
		},
		[preference.advancedTranscribeOptions.includeSubFolders, inputBusy, composer.addFiles, queue.openComposer],
	)

	const dragging = useDropTarget(
		useCallback(
			(paths: string[]) => {
				setPanel('none')
				void enqueuePaths(paths, 'file')
			},
			[enqueuePaths],
		),
	)

	/** Downloaded files remain explicitly URL-sourced after they land on disk. */
	const transcribeDownloads = useCallback(
		async (paths: string[]) => {
			await enqueuePaths(paths, 'url')
		},
		[enqueuePaths],
	)

	const link = useAudioDownload(transcribeDownloads)

	useEffect(() => {
		recordingShortcut.setNormalRecordingActive(recording.isRecording || savingRecording)
		return () => recordingShortcut.setNormalRecordingActive(false)
	}, [recording.isRecording, savingRecording, recordingShortcut.setNormalRecordingActive])

	useEffect(() => {
		if (recordingShortcut.isShortcutRecording) setPanel('record')
	}, [recordingShortcut.isShortcutRecording])

	useEffect(() => {
		if (!recording.isRecording) {
			setRecordElapsed(0)
			return
		}
		setRecordElapsed(0)
		const startedAt = Date.now()
		const timer = window.setInterval(() => setRecordElapsed(Math.floor((Date.now() - startedAt) / 1000)), 500)
		return () => window.clearInterval(timer)
	}, [recording.isRecording])

	// A recording becomes a durable project first. Transcription is an optional second step which
	// updates that same project, so a failed/disabled transcription never costs the user the audio.
	useEffect(() => {
		const unlisten: Promise<UnlistenFn> = listen<RecordingFinished>('record_finish', async ({ payload }) => {
			if (hotkeyRecordingActive) return
			setSavingRecording(true)
			recording.setIsRecording(false)
			stopKeepAwake(KEEP_AWAKE.record)
			if (payload.warning) toast.warning(m.recordingRecoveredWarning(), { description: payload.warning, position: 'bottom-center' })

			try {
				const { preference: current, hydrate, transcribeJob, realtime } = recordingCompletionRef.current
				const { saved, record, isRealtime, error, transcribeAfterRecording } = await saveRecordingProject(payload, current, realtime)
				if (!saved) {
					toast.error('录音项目保存失败', { description: `录音仍保留在 ${payload.path}`, position: 'bottom-center' })
					return
				}

				const jobId = hydrate(record, saved.recordPath, saved.mediaPath, 'record', true, isRealtime && !error && record.segments.length > 0)
				setPanel('none')
				notifyTranscriptsChanged()
				if (error) toast.warning('实时转录未完整完成', { description: error, position: 'bottom-center' })
				if (isRealtime && !error && jobId && record.segments.length) setPendingLiveProofreading(jobId)
				if (transcribeAfterRecording && jobId) transcribeJob(jobId)
			} catch {
				toast.error('录音项目保存失败', { description: `录音仍保留在 ${payload.path}`, position: 'bottom-center' })
			} finally {
				setSavingRecording(false)
			}
		})
		return () => {
			unlisten.then((fn) => fn())
		}
	}, [recording.setIsRecording])

	useEffect(() => {
		if (!pendingLiveProofreading) return
		const job = queue.jobs.find((item) => item.id === pendingLiveProofreading)
		if (!job) return
		setPendingLiveProofreading(null)
		void proofreading.generate(job)
	}, [pendingLiveProofreading, queue.jobs, proofreading.generate])

	useEffect(() => {
		const unlisten: Promise<UnlistenFn> = listen<string | { message?: string }>('record_error', ({ payload }) => {
			if (hotkeyRecordingActive) return
			const message = typeof payload === 'string' ? payload : payload?.message || m.error()
			recording.setIsRecording(false)
			stopKeepAwake(KEEP_AWAKE.record)
			void recordingCompletionRef.current.realtime.abort()
			setPanel('none')
			toast.error(m.error(), { description: message, position: 'bottom-center' })
			setErrorModal?.({ log: message, open: true })
		})
		return () => {
			unlisten.then((fn) => fn())
		}
	}, [recording.setIsRecording, setErrorModal])

	const browse = useCallback(async () => {
		/**
		 * One picker for both: macOS' open panel takes files and folders together, so the native
		 * command handles it there. Everywhere else it returns null and the plugin dialog (files
		 * only) stands in — folders still arrive by drag and drop.
		 */
		let picked: string[] | null = null
		try {
			picked = await invoke<string[] | null>('pick_media_paths', { extensions: mediaExtensions })
		} catch (error) {
			console.warn('native picker unavailable:', error)
		}
		if (!picked) {
			const selected = await dialog.open({ multiple: true, filters: [{ name: 'Audio or Video files', extensions: mediaExtensions }] })
			if (!selected) return
			picked = Array.isArray(selected) ? selected : [selected]
		}
		if (!picked.length) return
		setPanel('none')
		await enqueuePaths(picked, 'file')
	}, [enqueuePaths])

	const startNew = useCallback(() => {
		if (inputBusy) return
		composer.clear()
		queue.openComposer()
		setPanel('none')
	}, [queue, composer.clear, inputBusy])
	const resumeInput = useCallback(() => {
		queue.openComposer()
		setPanel('none')
	}, [queue.openComposer])

	// Same guards the old home page ran on mount.
	useEffect(() => {
		async function checkIfCrashedRecently() {
			try {
				if (await invoke<boolean>('is_crashed_recently')) {
					dialog.message(m.crashedRecently())
					await invoke('rename_crash_file')
				}
			} catch (error) {
				console.error(error)
			}
		}

		/** A truncated or corrupt file is not a model, so say so instead of letting server fail on it. */
		function reportCorruptModels(corrupt: InstalledModel[]) {
			for (const model of corrupt) {
				console.error(`corrupt model file ${model.path}: ${model.reason}`)
				toast.error(m.modelFileCorrupt(), {
					description: m.modelFileCorruptDescription({ name: model.name }),
					action: {
						label: m.reDownload(),
						// Re-downloading writes over the broken file rather than beside it.
						onClick: () =>
							model.name === 'Qwen3-ASR-1.7B'
								? window.dispatchEvent(new CustomEvent('vibe:open-settings', { detail: { scrollTo: 'models' } }))
								: navigate('/setup', { state: { replacePath: model.path } }),
					},
				})
			}
		}

		async function checkModelExists() {
			if (preference.transcriptionService && preference.transcriptionService !== 'local') return
			try {
				const modelsFolder = await invoke<string>('get_models_folder')
				// Partial downloads cannot be resumed, so a leftover `.part` is only wasted space.
				await cleanupPartialDownloads(modelsFolder)
				const installed = await listInstalledModels(modelsFolder)
				const models = installed.filter((model) => model.valid)
				reportCorruptModels(installed.filter((model) => !model.valid))
				if (models.length === 0) {
					preference.setModelPath(null)
					if (!preference.skippedSetup) {
						preference.setSkippedSetup(true)
						window.dispatchEvent(new CustomEvent('vibe:open-settings', { detail: { scrollTo: 'models' } }))
					}
					return
				}
				if (!preference.modelPath || !models.some((model) => model.path === preference.modelPath)) {
					preference.setModelPath(models[0].path)
				}
			} catch (error) {
				console.error(error)
				window.dispatchEvent(new CustomEvent('vibe:open-settings', { detail: { scrollTo: 'models' } }))
			}
		}

		async function showWindow() {
			const currentWindow = webviewWindow.getCurrentWebviewWindow()
			await currentWindow.show()
			if (import.meta.env.PROD) await currentWindow.setFocus()
		}

		void checkIfCrashedRecently()
		void checkModelExists()
		void showWindow()
	}, [])

	// Results persist the moment they exist, so closing only warns when something would
	// actually be lost: a run in flight, or finished results that never reached disk
	// (saving disabled or failed).
	const hasUnsavedResults = queue.jobs.some((job) => (job.status === 'done' || job.status === 'cancelled') && job.segments.length > 0 && !job.hydrated && !job.savedPath)
	useConfirmExit(preference.closeToTray, hasUnsavedPersonal || hasUnsavedActions || hasUnsavedNotes || queue.jobs.some((job) => job.noteUnsaved) || recording.isRecording || busy || hasUnsavedResults || Object.values(illustrations.pending).some(Boolean) || Object.keys(proofreading.pending).length > 0 || Object.keys(summaries.pending).length > 0 || Object.keys(summaries.asking).length > 0 || Object.values(chat.runs).some((run) => run.pending))

	const mode: SessionMode = queue.jobs.length === 0 ? 'idle' : queue.running || queue.jobs.some((job) => job.status === 'queued') ? 'working' : 'done'

	const value = useMemo<Session>(
		() => ({
			mode,
			queue,
			composer,
			busy,
			inputBusy,
			summaries,
			proofreading,
			illustrations,
			chat,
			preference,
			dragging,
			panel,
			setPanel,
			recording,
			savingRecording,
			realtime: recordingShortcut.realtime,
			recordElapsed,
			link,
			collectingFolder,
			browse,
			startNew,
			resumeInput,
		}),
		[mode, queue, composer, busy, inputBusy, summaries, proofreading, illustrations, chat, preference, dragging, panel, recording, savingRecording, recordingShortcut.realtime, recordElapsed, link, collectingFolder, browse, startNew, resumeInput],
	)

	return <SessionContext.Provider value={value}><CloudNotesOnboarding />{children}</SessionContext.Provider>
}
