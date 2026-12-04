import { useEffect, useRef } from 'react'
import { executeCloudNotes, bindCloudNotesSpace, checkCloudNotes, getCloudNotesSettings, getCloudNotesCachedSettings, registerCloudNoteActions, setCloudNoteStatus, setCloudNotesContext, useCloudNotesSettings, type ComparedVersions, type Decision, CloudNotesError } from '~/lib/cloud-notes'
import { contentHash, loadCloudNotesJournal, normalizeCloudText, saveCloudNotesJournal, snapshotBaseline, type CloudDocument, type CloudSpace, type CloudSnapshot, type Link } from '~/lib/cloud-notes-state'
import { cloudPublication, type CloudPublication } from '~/lib/cloud-note-publication'
import { loadIllustratedNote, type IllustratedNote } from '~/lib/illustrated-notes'
import { noteText } from '~/lib/notes'
import { projectDisplayName } from '~/lib/project-name'
import { listTranscripts, readTranscript, TRANSCRIPTS_CHANGED_EVENT } from '~/lib/transcripts-store'
import { noteEditorDraft, noteDraftSaving, subscribeNoteDrafts } from '../components/note-editor-state'
import type { Job, TranscribeQueue } from './transcribe-queue-types'

const CHECK_INTERVAL = 5 * 60_000
const POLL_BUDGET = 8
const WAITING_FOR_PUBLICATION = { state: 'pending', message: '等待图文笔记或阅读稿生成后同步。' } as const

function noteVersion(job: Job) { return { title: projectDisplayName(job.name), body: normalizeCloudText(noteText(job)) } }
function sameNote(a: { title: string; body: string }, b: { title: string; body: string }) { return a.title === b.title && a.body === b.body }
function imageRequest(publication: Pick<CloudPublication, 'illustrationDirectory' | 'illustrations'>) {
	return publication.illustrations ? { illustrationDirectory: publication.illustrationDirectory, illustrations: publication.illustrations } : {}
}
function imagesMatch(snapshot: CloudSnapshot, count: number | undefined) { return count === undefined || snapshot.images?.length === count }
function sourceKey(publication: CloudPublication) {
	const generation = publication.illustrationDirectory?.split(/[/\\]/u).pop()
	return contentHash(JSON.stringify([publication.kind, publication.body, generation, publication.illustrations]))
}
function presentation(local: ReturnType<typeof noteVersion>, remote: CloudSnapshot) {
	return { localTitle: local.title, localBody: local.body, remoteTitle: remote.title, remoteBody: remote.body }
}
function isEditing(job: Job) { return job.noteUnsaved || job.savingMedia || noteEditorDraft(job.id) || noteDraftSaving(job.id) }
function matchesReview(expected: ComparedVersions | undefined, actual: ComparedVersions) {
	return expected && expected.localTitle === actual.localTitle && expected.localBody === actual.localBody
		&& expected.remoteTitle === actual.remoteTitle && expected.remoteBody === actual.remoteBody
}
function documentUrl(document?: CloudDocument) { return document ? `https://applink.feishu.cn/client/docs/open?token=${encodeURIComponent(document.nodeToken)}` : undefined }

export function useCloudNoteSync(queue: TranscribeQueue, projectsPath?: string | null, illustrations?: { notes: Record<string, IllustratedNote>; pending: Record<string, boolean> }) {
	const current = useRef({ queue, projectsPath, illustrations })
	current.current = { queue, projectsPath, illustrations }
	const settings = useCloudNotesSettings()
	const alreadyQueued = useRef(new Set<string>())
	const knownCompletion = useRef(new Map<string, boolean>())
	const versions = useRef(new Map<string, string>())
	const lane = useRef<Promise<unknown>>(Promise.resolve())
	const active = useRef(false)
	const poll = useRef<() => void>(() => {})
	const submit = useRef<(job: Job, decision?: Decision, expected?: ComparedVersions) => Promise<void>>(async () => {})
	const nextAutomatic = useRef(new Set<string>())
	const requested = useRef(new Set<string>())
	const rerun = useRef(new Set<string>())

	useEffect(() => {
		active.current = true
		let cursor = 0
		let scanning = false
		function serialized<T>(action: () => Promise<T>) {
			const result = lane.current.catch(() => undefined).then(action)
			lane.current = result
			return result
		}
		function loadConnection() {
			const connection = getCloudNotesCachedSettings()
			if (!connection?.enabled || connection.paused || !connection.connectionId || !connection.spaceId) throw new Error('请先启用云笔记同步。')
			return { connectionId: connection.connectionId, spaceId: connection.spaceId }
		}
		function getJob(id: string, fallback?: Job) { return current.current.queue.getCloudProject?.(id) ?? fallback }
		async function matchingProjects(id: string, path?: string) {
			let failed = false
			const listed = await listTranscripts(current.current.projectsPath, () => { failed = true })
			if (failed) throw new Error('无法核验本机转录目录中的同步身份。')
			const candidates = new Set([...listed.map((item) => item.path), ...(path ? [path] : [])])
			const matches: Array<{ record: NonNullable<Awaited<ReturnType<typeof readTranscript>>>; path: string }> = []
			for (const candidate of candidates) {
				const record = await readTranscript(candidate)
				if (record?.cloudNoteId === id) matches.push({ record, path: candidate })
				if (matches.length > 1) throw new Error('有多个本机项目使用同一同步身份。')
			}
			return matches[0]
		}
		async function findProject(id: string, path?: string): Promise<Job | undefined> {
			const live = current.current.queue.jobs.filter((job) => job.cloudNoteId === id)
			if (live.length > 1) throw new Error('有多个本机项目使用同一同步身份。')
			if (live.length === 1) return live[0]
			const record = path ? await readTranscript(path) : undefined
			const match = path && record?.cloudNoteId === id ? { path, record } : await matchingProjects(id, path)
			if (!match) return undefined
			const jobId = current.current.queue.hydrate(match.record, match.path, undefined, undefined, false)
			if (!jobId) return undefined
			return getJob(jobId, { ...match.record, path: match.record.sourcePath, savedPath: match.path, id: jobId, status: 'done', progress: 100 })
		}
		async function synchronize(initial: Job, decision?: Decision, expected?: ComparedVersions) {
			const { connectionId, spaceId } = loadConnection()
			let job = getJob(initial.id, initial)!
			if (isEditing(job) || job.status !== 'done' || !job.segments.length) throw new Error('请先保存并退出笔记编辑。')
			const id = await current.current.queue.prepareCloudNote(job.id)
			job = getJob(job.id, job)!
			const disk = job.savedPath ? await readTranscript(job.savedPath) : undefined
			if (!disk || disk.cloudNoteId !== id) throw new Error('未找到与同步身份匹配的已保存项目。')
			job = { ...job, ...disk, cloudNoteId: id }
			const journal = await loadCloudNotesJournal()
			if (journal.connectionId && journal.connectionId !== connectionId) throw new Error('云笔记记录属于另一个连接。')
			journal.connectionId = connectionId
			const link: Link = journal.links[id] ??= { operationId: crypto.randomUUID() }
			const previousPath = link.path
			link.path = job.savedPath
			const checkpoint = () => saveCloudNotesJournal(journal)
			const show = (state: Parameters<typeof setCloudNoteStatus>[1]) => {
				setCloudNoteStatus(initial.id, undefined)
				setCloudNoteStatus(id, state && { url: documentUrl(link.document), ...state })
			}
			const accept = async (remote: CloudSnapshot, publication?: Link['publication']) => {
				link.baseline = await snapshotBaseline(remote)
				if (publication) link.publication = publication
				link.pending = undefined
				await checkpoint()
				show({ state: 'synced' })
			}
			try {
				const illustrated = await loadIllustratedNote(job.savedPath!).catch(() => null)
				const generated = cloudPublication(job, illustrated)
				const generatedKey = generated && await sourceKey(generated)
				const publication = generated && generatedKey ? { key: generatedKey, kind: generated.kind } : undefined
				const resumingSeed = link.pending?.kind === 'seed' && link.pending.body !== undefined && link.pending.original !== undefined
				if (!link.baseline && !resumingSeed && (!generated || current.current.illustrations?.pending[job.id] && !illustrated)) {
					await checkpoint()
					show(WAITING_FOR_PUBLICATION)
					return
				}
				const useNote = Boolean(link.publication?.useNote && job.note)
				const canPublish = Boolean(generated || useNote)
				const local = !useNote && generated ? { title: generated.title, body: generated.body } : noteVersion(job)
				show({ state: 'syncing' })
				if (!link.baseline || decision || link.path !== previousPath) await matchingProjects(id, job.savedPath)
				if (!link.document) {
					const op = link.attempted ? 'recoverDoc' : 'create'
					link.attempted = true
					await checkpoint()
					const doc = await executeCloudNotes<CloudDocument | null>({ op, spaceId, operationId: link.operationId })
					if (!doc) { show({ state: 'attention', message: '未找到本次建文档的记录。请核对飞书后再恢复。' }); return }
					link.document = doc
					await checkpoint()
				}
				const target = { ...link.document, layout: link.baseline?.layout, knownImages: link.baseline?.images }
				const bodyHash = await contentHash(local.body)
				if (!link.baseline) {
					const pending = resumingSeed ? link.pending! : undefined
					const moved = pending?.illustrationDirectory && illustrated?.directory
						&& pending.illustrationDirectory.split(/[/\\]/u).pop() === illustrated.directory.split(/[/\\]/u).pop()
					const archived = pending
						? { title: pending.title, body: pending.body!, original: pending.original!, ...imageRequest({ ...pending,
							illustrationDirectory: moved ? illustrated!.directory : pending.illustrationDirectory }) }
						: { ...local, original: '', ...imageRequest(generated!) }
					const seededPublication = pending ? pending.publication : publication
					const { original } = archived
					const originalHash = await contentHash(original)
					link.pending = { id: link.operationId, kind: 'seed', ...archived, publication: seededPublication, bodyHash: await contentHash(archived.body), originalHash }
					await checkpoint()
					const remote = await executeCloudNotes<CloudSnapshot>({ op: 'seed', ...target, ...archived, operationId: link.operationId })
					if (!sameNote(remote, archived) || remote.original !== original || !imagesMatch(remote, archived.illustrations?.length)) throw new CloudNotesError('cloud_notes_result_unknown')
					await accept(remote, seededPublication)
					if (generated && !sameNote(local, remote)) show({ state: 'attention', message: '首次归档已恢复。请核对之后的新版本。', ...presentation(local, remote), canPush: true, canPull: true })
					return
				}
				if (!decision && link.pending?.kind === 'write' && link.pending.illustrations?.length
					&& link.pending.body !== undefined && link.pending.original !== undefined && link.pending.expectedHash) {
					const pending = link.pending
					const moved = pending.illustrationDirectory && illustrated?.directory
						&& pending.illustrationDirectory.split(/[/\\]/u).pop() === illustrated.directory.split(/[/\\]/u).pop()
					if (moved && pending.illustrationDirectory !== illustrated!.directory) {
						pending.illustrationDirectory = illustrated!.directory
						await checkpoint()
					}
					const replay = await executeCloudNotes<CloudSnapshot>({ op: 'write', ...target, title: pending.title,
						body: pending.body, original: pending.original, operationId: pending.id,
						expectedRevision: pending.expectedRevision, expectedHash: pending.expectedHash, expectedImageHash: pending.expectedImageHash,
						...imageRequest(pending) })
					if (!sameNote(replay, { title: pending.title, body: pending.body! }) || replay.original !== pending.original
						|| !imagesMatch(replay, pending.illustrations?.length)) throw new CloudNotesError('cloud_notes_result_unknown')
					await accept(replay, pending.publication)
					return
				}
				const remote = await executeCloudNotes<CloudSnapshot>({ op: 'read', ...target })
				const remoteBaseline = await snapshotBaseline(remote)
				if (remoteBaseline.originalHash !== link.baseline.originalHash) {
					show({ state: 'attention', message: '飞书中的原始转录已改动，请打开文档核对。' })
					return
				}
				const imageChanged = (remote.imageHash ?? undefined) !== (link.baseline.imageHash ?? undefined) && Boolean(remote.images?.length || link.baseline.images?.length)
				if (imageChanged) { show({ state: 'attention', message: '飞书中的图片已变动，请在飞书核对。' }); return }
				const needsImages = !useNote && Boolean(generated?.illustrations?.length && !remote.images?.length)
				const sourceChanged = !useNote && Boolean(publication && link.publication?.key !== publication.key)
				const regenerateImages = sourceChanged && Boolean(generated?.illustrations?.length && remote.images?.length)
				if (regenerateImages) { show({ state: 'attention', message: '本机图文已重新生成，飞书中的现有图片已保留，请核对。' }); return }
				if (sameNote(local, remote) && !needsImages) { await accept(remote, sourceChanged ? publication : undefined); return }
				const localChanged = local.title !== link.baseline.title || bodyHash !== link.baseline.bodyHash
				const remoteChanged = remote.title !== link.baseline.title || remoteBaseline.bodyHash !== link.baseline.bodyHash
				const compared = presentation(local, remote)
				const live = getJob(job.id, job)!
				if (isEditing(live) || !sameNote(local, useNote || !generated ? noteVersion(live) : cloudPublication(live, illustrated) ?? noteVersion(live))) {
					show({ state: 'pending', message: '等待本机编辑保存后重新检查。' }); return
				}
				if (decision && !matchesReview(expected, compared)) {
					show({ state: 'attention', message: '对比之后内容发生了变化，请重新确认。', ...compared, canPush: canPublish, canPull: true }); return
				}
				const canUpgrade = sourceChanged && !remoteChanged && (!link.publication
					? remote.body === remote.original && Boolean(remote.original) && (!job.note || noteVersion(job).body === remote.body)
					: !remote.images?.length && !link.publication.useNote)
				if (canPublish && (decision === 'push' || (!decision && canUpgrade))) {
					const operationId = link.pending?.kind === 'write' && link.pending.bodyHash === bodyHash && link.pending.title === local.title
						? link.pending.id : crypto.randomUUID()
					const images = !useNote && generated ? imageRequest(generated) : {}
					const expectedSnapshot = { expectedRevision: remote.revision, expectedHash: remote.hash, expectedImageHash: remote.imageHash }
					link.pending = { id: operationId, kind: 'write', ...local, original: remote.original, bodyHash, originalHash: remoteBaseline.originalHash,
						publication: !useNote ? publication : undefined, ...expectedSnapshot, ...images }
					await checkpoint()
					const pushed = await executeCloudNotes<CloudSnapshot>({ op: 'write', ...target, ...local, original: remote.original, operationId,
						...expectedSnapshot, ...images })
					if (!sameNote(pushed, local) || pushed.original !== remote.original || !imagesMatch(pushed, !useNote ? generated?.illustrations?.length : undefined)) throw new CloudNotesError('cloud_notes_result_unknown')
					await accept(pushed, !useNote ? publication : undefined)
					return
				}
				if (decision === 'pull' || typeof decision === 'object' || (!localChanged && !needsImages && remoteChanged && !link.pending)) {
					const next = typeof decision === 'object' ? { title: decision.title.trim(), body: normalizeCloudText(decision.body) } : remote
					if (!await current.current.queue.applyCloudNote(job.id, noteVersion(live), next)) {
						show({ state: 'attention', message: '本机记录已变化或无法保存。请重新检查后处理。', ...compared, canPush: true, canPull: true }); return
					}
					const acceptedSource = publication ?? link.publication
					await accept(remote, acceptedSource ? { ...acceptedSource, useNote: true } : undefined)
					if (!sameNote(next, remote)) show({ state: 'attention', message: '合并已保存到本机。请核对后更新飞书。', ...presentation(next, remote), canPush: true, canPull: true })
					return
				}
				show({ state: 'attention', message: '请核对两端内容后选择同步方向。', ...compared, canPush: canPublish, canPull: true })
			} catch (error) {
				if (error instanceof CloudNotesError && ['cloud_auth_required', 'identity_changed', 'cloud_notes_identity'].includes(error.code)) {
					await getCloudNotesSettings().catch(() => undefined)
				}
				show({ state: 'error', message: error instanceof Error ? error.message : '同步失败，请重新检查。' })
			}
		}
		function enqueue(job: Job, decision?: Decision, expected?: ComparedVersions) {
			const key = job.id
			if (alreadyQueued.current.has(key) && !decision) { rerun.current.add(key); return Promise.resolve() }
			alreadyQueued.current.add(key)
			requested.current.add(job.id)
			setCloudNoteStatus(job.cloudNoteId ?? key, { state: 'pending' })
			void serialized(async () => {
				try { if (active.current) await synchronize(job, decision, expected) }
				catch (error) { setCloudNoteStatus(getJob(job.id)?.cloudNoteId ?? key, { state: 'error', message: error instanceof Error ? error.message : '同步失败。' }) }
				finally {
					alreadyQueued.current.delete(key)
					const latest = getJob(job.id, job)
					if (rerun.current.delete(key) && latest && active.current && !isEditing(latest)) void enqueue(latest)
				}
			})
			return Promise.resolve()
		}
		submit.current = enqueue
		async function finishInitialization(journal: Awaited<ReturnType<typeof loadCloudNotesJournal>>) {
			const initialization = journal.initializing
			if (!initialization) return
			if (initialization.projectId) journal.links[initialization.projectId] ??= { operationId: crypto.randomUUID(), path: initialization.projectPath }
			journal.initializing = undefined
			await saveCloudNotesJournal(journal)
			setCloudNotesContext({ recoveryPending: false })
			if (initialization.projectId) {
				const job = await findProject(initialization.projectId, initialization.projectPath)
				if (job) await enqueue(job)
			}
		}
		const unbind = registerCloudNoteActions({ sync: enqueue, enable: (name) => serialized(async () => {
			if (!name.trim() || [...name].length > 90) throw new Error('请输入 1 至 90 字的知识库名称。')
			const selected = current.current.queue.selectedJob
			setCloudNotesContext({ initializing: true })
			try {
				const connection = await checkCloudNotes()
				if (!connection.connectionId || !connection.accountId) throw new Error('请先完成飞书用户授权。')
				const journal = await loadCloudNotesJournal()
				if (journal.initializing && journal.connectionId !== connection.connectionId) throw new Error('本机有另一个连接的建库任务需要核对。')
				if (!journal.initializing && selected?.status === 'done' && selected.segments.length && isEditing(selected)) throw new Error('请先保存当前转录的编辑内容。')
				if (!journal.initializing) {
					const projectId = selected?.status === 'done' && selected.segments.length ? await current.current.queue.prepareCloudNote(selected.id) : undefined
					journal.connectionId = connection.connectionId
					journal.initializing = { id: crypto.randomUUID(), name: name.trim(), accountId: connection.accountId, tenantId: connection.tenantId,
						...(projectId && selected ? { projectId, projectPath: getJob(selected.id)?.savedPath } : {}) }
					await saveCloudNotesJournal(journal)
				}
				const initialization = journal.initializing
				if (initialization.accountId !== connection.accountId || initialization.tenantId !== connection.tenantId) throw new Error('请使用发起建库时授权的飞书账户。')
				if (!connection.spaceId) {
					const op = initialization.attempted ? 'recoverSpace' : 'init'
					initialization.attempted = true
					await saveCloudNotesJournal(journal)
					setCloudNotesContext({ recoveryPending: true })
					const space = await executeCloudNotes<CloudSpace | null>({ op, name: initialization.name, operationId: initialization.id })
					if (!space || space.visibility !== 'private') throw new Error('未找到本次创建的私有知识库，请在飞书核对。')
					await bindCloudNotesSpace(connection.connectionId, connection.accountId, space.spaceId, space.name)
				}
				await finishInitialization(journal)
			} finally { setCloudNotesContext({ initializing: false }) }
		}) })
		poll.current = () => {
			if (scanning || !active.current || !getCloudNotesCachedSettings()?.enabled || getCloudNotesCachedSettings()?.paused) return
			scanning = true
			void serialized(async () => {
				const journal = await loadCloudNotesJournal()
				const keys = Object.keys(journal.links)
				for (let count = 0; count < Math.min(keys.length, POLL_BUDGET); count++) {
					const id = keys[cursor++ % keys.length]
					try {
						const job = await findProject(id, journal.links[id].path)
						if (job && !isEditing(job)) await enqueue(job)
						if (!job) setCloudNoteStatus(id, { state: 'attention', message: '本机未找到已关联的转录。' })
					} catch (error) { setCloudNoteStatus(id, { state: 'attention', message: error instanceof Error ? error.message : '无法找到已关联转录。' }) }
				}
			}).catch(() => undefined).finally(() => { scanning = false })
		}
		const focus = () => poll.current()
		const timer = window.setInterval(focus, CHECK_INTERVAL)
		window.addEventListener('focus', focus)
		void Promise.all([getCloudNotesSettings(), loadCloudNotesJournal()]).then(([connection, journal]) => {
			if (!active.current) return
			setCloudNotesContext({ recoveryPending: Boolean(journal.initializing) })
			if (journal.initializing && connection.enabled && journal.connectionId === connection.connectionId
				&& journal.initializing.accountId === connection.accountId && journal.initializing.tenantId === connection.tenantId) {
				return serialized(() => finishInitialization(journal)).then(focus)
			}
			focus()
		}).catch(() => undefined)
		return () => { active.current = false; unbind(); window.clearInterval(timer); window.removeEventListener('focus', focus) }
	}, [])

	const selected = queue.selectedJob
	const selectedTitle = selected?.status === 'done' && selected.segments.length ? projectDisplayName(selected.name) : undefined
	useEffect(() => { setCloudNotesContext({ currentTranscript: selectedTitle }) }, [selectedTitle])
	useEffect(() => { if (settings?.enabled && !settings.paused) poll.current() }, [settings?.enabled, settings?.paused])

	useEffect(() => {
		function observe() {
			const connection = getCloudNotesCachedSettings()
			for (const job of current.current.queue.jobs) {
				const previous = knownCompletion.current.get(job.id)
				knownCompletion.current.set(job.id, Boolean(job.cloudArchiveReady))
				if (!previous && job.cloudArchiveReady && connection?.enabled) nextAutomatic.current.add(job.id)
				if (!connection?.enabled || connection.paused || job.status !== 'done' || !job.savedPath || !job.segments.length || isEditing(job)) continue
				const illustrated = current.current.illustrations?.notes[job.id]
				const waitingForPictures = job.generateIllustrations && !job.hydrated && !illustrated && current.current.illustrations?.pending[job.id]
				const generated = cloudPublication(job, illustrated)
				if (nextAutomatic.current.has(job.id) && (!generated || waitingForPictures)) {
					setCloudNoteStatus(job.cloudNoteId ?? job.id, WAITING_FOR_PUBLICATION)
					continue
				}
				const automatic = nextAutomatic.current.delete(job.id)
				if (!automatic && !job.cloudNoteId && !requested.current.has(job.id)) continue
				const version = JSON.stringify([job.name, job.readingDraft?.text, job.note?.text, illustrated?.directory, Boolean(waitingForPictures)])
				const before = versions.current.get(job.id)
				versions.current.set(job.id, version)
				if (automatic || before !== undefined && before !== version) void submit.current(job)
			}
		}
		observe()
		window.addEventListener(TRANSCRIPTS_CHANGED_EVENT, observe)
		const drafts = subscribeNoteDrafts(observe)
		return () => { drafts(); window.removeEventListener(TRANSCRIPTS_CHANGED_EVENT, observe) }
	}, [queue.jobs, illustrations?.notes, illustrations?.pending, settings?.enabled, settings?.paused])
}
