import { useVirtualizer } from '@tanstack/react-virtual'
import { invoke } from '@tauri-apps/api/core'
import * as pathApi from '@tauri-apps/api/path'
import * as dialog from '@tauri-apps/plugin-dialog'
import * as fs from '@tauri-apps/plugin-fs'
import { ArrowLeft, Download, FolderInput, MoreHorizontal, Plus, Search, Settings, Smartphone, X } from 'lucide-react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { m } from '~/paraglide/messages.js'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '~/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { cn } from '~/lib/style'
import { projectDisplayName } from '~/lib/project-name'
import { CLOUD_STAGE_LABELS } from '~/lib/cloud-asr'
import {
	deleteTranscript,
	listTranscripts,
	readTranscript,
	renameTranscript,
	resolveProjectAudio,
	notifyTranscriptsChanged,
	TRANSCRIPTS_CHANGED_EVENT,
	type TranscriptEntry,
} from '~/lib/transcripts-store'

import { openSettingsSection } from '~/lib/app'
import { TOGGLE_SIDEBAR_EVENT } from '~/components/layout'
import { getTextDirection } from '~/paraglide/runtime.js'
import { UpdaterContext } from '~/providers/updater'
import { Spinner } from '~/components/ui/spinner'
import { FavoritesEntry } from '~/providers/favorites'
import { NotebookEntry, useOptionalNotebook } from '~/providers/notebook'
import { useSession, type Session } from '../session'
import RetranscribeDialog from './retranscribe-dialog'
import type { Job } from '../hooks/use-transcribe-queue'
import MediaSourceMark from './media-source-mark'
import { useTranscriptionCancel } from '../hooks/use-transcription-cancel'
import { useRecentCollectionRows } from '../hooks/use-recent-collection-rows'
import RecentCollectionHeader from './recent-collection-header'
import MoveTranscriptDialog from './move-transcript-dialog'
import { writeTranscriptGrouping, type TranscriptGroup } from '~/lib/transcript-grouping'
import { availableRecentGroups, effectiveRecentGroup } from '../lib/recent-collections'
import { PersonalEntries, UsageSidebarEntry } from './personal-navigation'
import { useOptionalPersonalWorkspace } from '~/providers/personal-workspace'

/** Resize bounds: never narrower than the rows need, never much wider than the default. */
const DEFAULT_WIDTH = 288
const MIN_WIDTH = 248
const MAX_WIDTH = 380
/**
 * Closing is a separate gesture from resizing: the panel stops following the pointer at MIN_WIDTH,
 * and only collapses once the pointer is dragged this close to the window edge — far enough past
 * the minimum that it can't happen by accident.
 */
const CLOSE_EDGE = 56
/** A recent row is two lines of text plus its padding; the virtualizer measures the real height after mount. */
const ROW_HEIGHT = 52
const WIDTH_STORAGE_KEY = 'vibe_sidebar_width'

function clampWidth(width: number) {
	return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width))
}

/** Pointer-drag resize on the sidebar's trailing edge; the width survives a reload. */
function useResizableWidth() {
	const [width, setWidth] = useState(() => {
		try {
			const stored = Number(window.localStorage.getItem(WIDTH_STORAGE_KEY))
			return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : DEFAULT_WIDTH
		} catch {
			return DEFAULT_WIDTH
		}
	})
	const [dragging, setDragging] = useState(false)
	const start = useRef({ x: 0, width: DEFAULT_WIDTH })
	// Tracks the un-clamped width so we can tell "dragged well past the minimum" from "at the minimum".
	const raw = useRef(width)
	// The collapse fires mid-drag; this keeps a stray move event from toggling it straight back open.
	const collapsed = useRef(false)

	function persist(value: number) {
		try {
			window.localStorage.setItem(WIDTH_STORAGE_KEY, String(value))
		} catch {
			/* private mode — the width still holds for this session */
		}
	}

	function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
		if (event.button !== 0) return
		event.preventDefault()
		event.currentTarget.setPointerCapture(event.pointerId)
		start.current = { x: event.clientX, width }
		raw.current = width
		collapsed.current = false
		setDragging(true)
	}

	function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
		if (!dragging || collapsed.current) return
		// The panel is always docked to the window's left edge, so dragging right always widens it.
		raw.current = start.current.width + (event.clientX - start.current.x)
		// The panel stops moving at MIN_WIDTH; only a pointer dragged to the very window edge closes it.
		if (event.clientX < CLOSE_EDGE) {
			collapsed.current = true
			setDragging(false)
			if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
			// The width we reopen at stays untouched.
			window.dispatchEvent(new CustomEvent(TOGGLE_SIDEBAR_EVENT))
			return
		}
		setWidth(clampWidth(raw.current))
	}

	function endDrag(event: React.PointerEvent<HTMLDivElement>) {
		if (!dragging) return
		if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
		setDragging(false)
		persist(clampWidth(raw.current))
	}

	function onDoubleClick() {
		setWidth(DEFAULT_WIDTH)
		raw.current = DEFAULT_WIDTH
		persist(DEFAULT_WIDTH)
	}

	// While dragging, the whole window should show the resize cursor and stop selecting text.
	useEffect(() => {
		if (!dragging) return
		const previousCursor = document.body.style.cursor
		const previousSelect = document.body.style.userSelect
		document.body.style.cursor = 'col-resize'
		document.body.style.userSelect = 'none'
		return () => {
			document.body.style.cursor = previousCursor
			document.body.style.userSelect = previousSelect
		}
	}, [dragging])

	return { width, dragging, handleProps: { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag, onDoubleClick } }
}

/** "just now" / "14m ago" / "3h ago" / "2d ago" / "Aug 19" / "Aug 19, 2024" */
function relativeDate(date: Date) {
	const time = date.getTime()
	if (!time) return ''
	const minutes = Math.floor((Date.now() - time) / 60_000)
	if (minutes < 1) return m.justNow()
	if (minutes < 60) return m.minutesAgo({ minutes: String(minutes) })
	const hours = Math.floor(minutes / 60)
	if (hours < 24) return m.hoursAgo({ hours: String(hours) })
	const days = Math.floor(hours / 24)
	if (days < 7) return m.daysAgo({ days: String(days) })
	const sameYear = date.getFullYear() === new Date().getFullYear()
	return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}

interface RowMenuState {
	/** media to re-transcribe: the original file, else the project folder's copy; null when neither */
	sourcePath: string | null
	sourceExists: boolean
}
type LiveSession = RefObject<Pick<Session, 'queue' | 'proofreading' | 'illustrations'>>

/** Project folders cannot move or disappear while queued/running tasks still reference them. */
function projectInUse(recordPath: string, jobs: Job[]) {
	const normalize = (path: string) => {
		const parts: string[] = []
		for (const part of path.replace(/\\/g, '/').split('/')) {
			if (part === '.') continue
			if (part === '..') parts.pop()
			else parts.push(part)
		}
		const normalized = parts.join('/')
		return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
	}
	const record = normalize(recordPath)
	const folder = record.endsWith('/transcript.vibe.json') ? record.slice(0, record.lastIndexOf('/') + 1) : null
	return jobs.some((job) => (job.status === 'queued' || job.status === 'running') && (
		(job.savedPath && normalize(job.savedPath) === record) || (folder && normalize(job.path).startsWith(folder))
	))
}

function RecentRow({
	entry,
	active,
	disabled,
	latest,
	onOpen,
	onDeleted,
	onRenamed,
	onMove,
}: {
	entry: TranscriptEntry
	active: boolean
	disabled: boolean
	latest: LiveSession
	onOpen: () => void
	onDeleted: () => void
	onRenamed: () => void
	onMove: () => void
}) {
	const { queue } = latest.current
	const isInUse = () => projectInUse(entry.path, latest.current.queue.jobs) || latest.current.queue.jobs.some((job) =>
		job.savedPath === entry.path && latest.current.illustrations?.pending[job.id])
	const inUse = isInUse()
	const [menu, setMenu] = useState<RowMenuState>({ sourcePath: null, sourceExists: false })
	const [renaming, setRenaming] = useState(false)
	const [retranscribing, setRetranscribing] = useState(false)
	const [draftName, setDraftName] = useState(entry.name)
	const displayName = projectDisplayName(entry.name)

	// The list is built from names only, so the media is located lazily — the first time the row's
	// menu opens — to decide whether "Re-transcribe" can do anything. The original file wins; the
	// project folder's copy keeps re-transcribing possible once the original is gone.
	const loadSource = useCallback(async () => {
		const record = await readTranscript(entry.path)
		if (!record) {
			setMenu({ sourcePath: null, sourceExists: false })
			return
		}
		let sourceExists = false
		try {
			sourceExists = !!record.sourcePath && (await fs.exists(record.sourcePath))
		} catch (error) {
			console.warn('failed to check source file:', error)
		}
		if (sourceExists) {
			setMenu({ sourcePath: record.sourcePath, sourceExists: true })
			return
		}
		const copy = await resolveProjectAudio(entry.path, record)
		setMenu({ sourcePath: copy ?? (record.sourcePath || null), sourceExists: !!copy })
	}, [entry.path])

	async function reveal() {
		try {
			await invoke('open_path', { path: await pathApi.dirname(entry.path) })
		} catch (error) {
			console.warn('failed to reveal transcript:', error)
		}
	}

	async function remove() {
		if (isInUse()) return
		const confirmed = await dialog.ask(m.deleteTranscriptBody({ name: entry.name }), {
			title: m.deleteTranscript(),
			kind: 'warning',
		})
		if (!confirmed || isInUse()) return
		for (const job of latest.current.queue.jobs) {
			if (job.savedPath === entry.path && latest.current.proofreading.pending[job.id]) latest.current.proofreading.cancel(job.id)
		}
		await deleteTranscript(entry.path)
		onDeleted()
	}

	function retranscribe() {
		if (!menu.sourcePath || !menu.sourceExists) return
		queue.enqueue([{ name: entry.name, path: menu.sourcePath, projectName: entry.name, collection: entry.collection }])
	}

	async function commitRename() {
		const next = draftName.trim()
		setRenaming(false)
		if (!next || next === entry.name || isInUse()) return
		const opened = latest.current.queue.jobs.find((job) => job.savedPath === entry.path)
		const renamed = opened ? await latest.current.queue.renameJob(opened.id, next) : await renameTranscript(entry.path, next)
		if (renamed) onRenamed()
	}

	if (renaming) {
		return (
			<div className="flex items-center rounded-xl bg-muted px-2 py-1.5">
				<input
					autoFocus
					value={draftName}
					onChange={(event) => setDraftName(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter') void commitRename()
						if (event.key === 'Escape') setRenaming(false)
					}}
					onBlur={() => void commitRename()}
					aria-label={m.transcriptName()}
					className="h-7 w-full min-w-0 select-text rounded-lg border border-ring/40 bg-background px-2 text-[13px] text-foreground outline-none"
				/>
			</div>
		)
	}

	return (
		<div className={cn('group relative flex items-center rounded-xl transition-colors duration-150', active ? 'bg-muted' : 'hover:bg-muted/60')}>
			<RetranscribeDialog open={retranscribing} onOpenChange={setRetranscribing} name={entry.name} onConfirm={retranscribe} />
			<button
				type="button"
				onClick={onOpen}
				disabled={disabled}
				title={displayName}
				className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-3 py-2 text-start disabled:cursor-default disabled:opacity-50">
				<MediaSourceMark name={entry.name} savedPath={entry.path} />
				<div className="min-w-0 flex-1">
					<p className="truncate text-[13px] font-medium text-foreground">{displayName}</p>
					<p className="mt-0.5 truncate text-[11px] text-muted-foreground">{relativeDate(entry.createdAt)}</p>
				</div>
			</button>

			<DropdownMenu
				onOpenChange={(open) => {
					if (open) void loadSource()
				}}>
				<DropdownMenuTrigger asChild>
					<button
						type="button"
						aria-label={m.transcriptActions()}
						className={cn(
							'me-1.5 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-opacity duration-150',
							'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:text-foreground',
						)}>
						<MoreHorizontal className="h-4 w-4" />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-48">
					<DropdownMenuItem disabled={disabled || !menu.sourceExists} onSelect={() => setRetranscribing(true)}>
						{m.reTranscribe()}
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={inUse}
						onSelect={() => {
							if (isInUse()) return
							setDraftName(entry.name)
							setRenaming(true)
						}}>
						{m.rename()}
					</DropdownMenuItem>
					<DropdownMenuItem disabled={inUse} onSelect={() => { if (!isInUse()) onMove() }}>
						<FolderInput className="me-2 h-3.5 w-3.5" />移动到分组
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => void reveal()}>{m.showInFolder()}</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem disabled={inUse} className="text-destructive focus:text-destructive" onSelect={() => void remove()}>
						{m.delete()}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	)
}

/** One job from the running session — it shows up the moment it is queued, not when it is saved. */
function SessionRow({ job, active, onOpen, onCancel }: { job: Job; active: boolean; onOpen: () => void; onCancel: () => void }) {
	const displayName = projectDisplayName(job.name)
	const pending = job.status === 'running' || job.status === 'queued'
	const status =
		job.status === 'running'
			? job.cancelling ? m.aborting() : job.cloudStage
				? (CLOUD_STAGE_LABELS[job.cloudStage as keyof typeof CLOUD_STAGE_LABELS] ?? '云端正在处理') + (job.cloudProgress != null ? ` · ${Math.round(job.cloudProgress)}%` : '')
				: `${m.transcribing()} ${Math.round(job.progress)}%`
			: job.status === 'queued'
				? m.queued()
				: job.status === 'error'
					? m.error()
					: job.status === 'cancelled'
						? m.cancel()
						: m.transcribed()

	return (
		<div className={cn('group relative flex items-center rounded-xl transition-colors duration-150', active ? 'bg-muted' : 'hover:bg-muted/60')}>
			<button type="button" onClick={onOpen} title={displayName} aria-pressed={active} className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-3 py-2 text-start">
				<MediaSourceMark name={job.name} source={job.source} sourceUrl={job.sourceUrl} sourcePath={job.path} />
				<div className="min-w-0 flex-1">
					<p className="truncate text-[13px] font-medium text-foreground">{displayName}</p>
					{status && (
						<p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
							{job.status === 'running' && <Spinner className="h-3 w-3" />}
							{status}
						</p>
					)}
				</div>
			</button>
			{pending && <button type="button" aria-label={`取消 ${displayName}`} title={`取消 ${displayName}`}
				disabled={job.cancelling} onClick={onCancel}
				className="me-1.5 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-destructive disabled:cursor-default disabled:opacity-40">
				<X className="h-3.5 w-3.5" aria-hidden="true" />
			</button>}
		</div>
	)
}

/**
 * The recents list, windowed: only the rows near the viewport are mounted, so a folder holding
 * hundreds of projects costs the same to render as one holding ten.
 */
function RecentsList({
	entries,
	jobs,
	activePath,
	activeName,
	disabled,
	latest,
	onOpen,
	onChanged,
	onSelectJob,
	onCancelJob,
	query,
}: {
	entries: TranscriptEntry[]
	jobs: Job[]
	activePath: string | null
	activeName: string | null
	disabled: boolean
	latest: LiveSession
	onOpen: (entry: TranscriptEntry) => void
	onChanged: () => void
	onSelectJob: (id: string) => void
	onCancelJob: (id: string) => void
	query: string
}) {
	const scrollRef = useRef<HTMLDivElement>(null)
	const { rows, collapsed, toggle, expand } = useRecentCollectionRows(entries, jobs, query)
	const [moving, setMoving] = useState<TranscriptEntry | null>(null)
	const groups = useMemo(() => availableRecentGroups(entries, jobs), [entries, jobs])
	const latestEntries = useRef(entries)
	latestEntries.current = entries
	async function move(group: TranscriptGroup | null) {
		if (!moving) return false
		const entry = latestEntries.current.find((item) => item.path === moving.path)
		if (!entry || projectInUse(entry.path, latest.current.queue.jobs)) return false
		const target = group ? availableRecentGroups(latestEntries.current, latest.current.queue.jobs).find((item) => item.id === group.id) : null
		if (group && !target) return false
		try {
			await writeTranscriptGrouping(entry.path, { group: target ?? null, order: Date.now() })
			if (target) expand(target.id)
			notifyTranscriptsChanged()
			return true
		} catch { return false }
	}
	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scrollRef.current,
		estimateSize: () => ROW_HEIGHT,
		getItemKey: (index) => rows[index]?.key ?? index,
		// A row grows when its name wraps, and shrinks while it is being renamed.
		measureElement: (element) => element.getBoundingClientRect().height,
		overscan: 8,
	})

	return (
		<div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
			<MoveTranscriptDialog open={moving !== null} onOpenChange={(open) => { if (!open) setMoving(null) }}
				name={moving ? projectDisplayName(moving.name) : ''} groups={groups} currentGroupId={moving ? effectiveRecentGroup(moving)?.id ?? null : null} onMove={move} />
			{!rows.length && <p className="px-3 py-2 text-[13px] text-muted-foreground">{entries.length || jobs.length ? m.noMatches() : m.noRecentTranscripts()}</p>}
			<div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
				{virtualizer.getVirtualItems().map((item) => {
					const row = rows[item.index]
					if (!row) return null
					const entry = row.kind === 'record' ? row.entry : null
					const active = entry?.path === activePath
					return (
						<div
							key={item.key}
							ref={virtualizer.measureElement}
							data-index={item.index}
							className={cn('absolute inset-x-0 top-0', row.kind !== 'collection' && row.group && 'ps-5')}
							style={{ transform: `translateY(${item.start}px)` }}>
							{row.kind === 'collection' ? <RecentCollectionHeader group={row} expanded={Boolean(query.trim()) || !collapsed.has(row.key)} onToggle={() => toggle(row.key)} />
								: row.kind === 'job' ? <SessionRow job={row.job} active={latest.current.queue.selectedId === row.job.id}
									onOpen={() => onSelectJob(row.job.id)} onCancel={() => onCancelJob(row.job.id)} />
								: entry && <RecentRow
								entry={active && activeName ? { ...entry, name: activeName } : entry}
								active={active}
								disabled={disabled}
								latest={latest}
								onOpen={() => onOpen(entry)}
								onDeleted={onChanged}
								onRenamed={onChanged}
								onMove={() => setMoving(entry)}
							/>}
						</div>
					)
				})}
			</div>
		</div>
	)
}

export default function RecentsSidebar() {
	const { queue, proofreading, illustrations, startNew, resumeInput, composer, preference, busy: sessionBusy, inputBusy } = useSession()
	const notebook = useOptionalNotebook()
	const personal = useOptionalPersonalWorkspace()
	const cancellation = useTranscriptionCancel(queue)
	const hasPendingInput = Boolean(composer && (composer.preparing || composer.deciding || composer.text.trim() || composer.files.length
		|| composer.error || composer.notice || composer.items.some((item) => item.stage === 'error' || item.stage === 'cancelled')))
	// Remains live even if a history row moves into the active group while a dialog is open.
	const latest = useRef({ queue, proofreading, illustrations })
	latest.current = { queue, proofreading, illustrations }
	const busy = inputBusy ?? sessionBusy
	const { updateApp, availableUpdate } = useContext(UpdaterContext)
	const { width, dragging, handleProps } = useResizableWidth()
	const [entries, setEntries] = useState<TranscriptEntry[]>([])
	const [historyUnavailable, setHistoryUnavailable] = useState(false)
	const [query, setQuery] = useState('')

	const refresh = useCallback(() => {
		let failed = false
		void listTranscripts(preference.projectsPath, () => { failed = true }).then((next) => {
			setHistoryUnavailable(failed)
			if (!failed) setEntries(next)
		})
	}, [preference.projectsPath])

	useEffect(() => {
		refresh()
		// Saves happen inside the queue; deletes happen in other rows. Both announce themselves.
		window.addEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
		window.addEventListener('focus', refresh)
		return () => {
			window.removeEventListener(TRANSCRIPTS_CHANGED_EVENT, refresh)
			window.removeEventListener('focus', refresh)
		}
	}, [refresh])

	// Active saved projects share the task list; completed saved projects belong only to recents.
	const liveJobs = useMemo(() => queue.jobs.filter((job) => job.status === 'queued' || job.status === 'running' || !job.savedPath && !job.hydrated), [queue.jobs])
	const hasGroup = (job: Job) => effectiveRecentGroup({ ...job, grouping: entries.find((entry) => entry.path === job.savedPath)?.grouping })
	const ungroupedLive = liveJobs.filter((job) => !hasGroup(job))
	const pendingJobs = ungroupedLive.filter((job) => job.status === 'queued' || job.status === 'running')
	const collectionJobs = liveJobs.filter((job) => hasGroup(job))
	const recentEntries = entries.filter((entry) => !ungroupedLive.some((job) => job.savedPath === entry.path))

	const mediaVisible = !personal?.usageOpen && !personal?.section && !notebook?.open
	const activePath = mediaVisible ? queue.selectedJob?.savedPath ?? null : null

	async function open(entry: TranscriptEntry) {
		personal?.close()
		if (busy) return
		const record = await readTranscript(entry.path)
		if (!record) return
		// The folder entry is the canonical project title. Older records may still contain the
		// original media extension even though the sidebar and project folder do not.
		const projectRecord = record.name === entry.name ? record : { ...record, name: entry.name }
		// Resolved here rather than in the queue so `hydrate` stays synchronous.
		queue.hydrate(projectRecord, entry.path, await resolveProjectAudio(entry.path, record))
		notebook?.close()
	}

	return (
		<aside className="relative flex h-full shrink-0 select-none flex-col border-r border-border" style={{ width, direction: getTextDirection() }}>
			{cancellation.dialog}
			{/* Titlebar strip: hosts the toggle beside the macOS traffic lights (ChatGPT style). */}
			<div data-tauri-drag-region className="h-14 shrink-0" />
			{/* Codex-style: the wordmark gets its own row under the titlebar strip. */}
			<div className="px-4 pt-0.5 pb-2">
				<img src="/sonatario-wordmark.svg" alt={m.appTitle()} className="h-auto w-[164px] select-none dark:hidden" draggable={false} />
				<img src="/sonatario-wordmark-dark.svg" alt={m.appTitle()} className="hidden h-auto w-[164px] select-none dark:block" draggable={false} />
			</div>
			<div className="px-2">
				<button
					type="button"
					onClick={() => { personal?.close(); notebook?.close(); startNew() }}
					disabled={busy}
					className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-[13px] font-medium text-foreground transition-colors duration-150 hover:bg-muted/60">
					<Plus className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
					{m.newTranscription()}
				</button>
				<PersonalEntries /><NotebookEntry />
				<FavoritesEntry />
				{queue.selectedJob && hasPendingInput && <button type="button" onClick={() => { personal?.close(); notebook?.close(); resumeInput() }}
					className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-[13px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
					<ArrowLeft className="h-4 w-4" strokeWidth={1.75} />
					返回待处理输入
				</button>}
			</div>

			{(entries.length > 8 || collectionJobs.length > 0 || entries.some((entry) => effectiveRecentGroup(entry))) && (
				<div className="relative mt-2 px-3">
					<Search className="pointer-events-none absolute start-6 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
					<input
						autoComplete="off"
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={m.searchRecents()}
						className="h-8 w-full select-text rounded-full border border-border bg-transparent ps-7 pe-3 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-ring/40"
					/>
				</div>
			)}

			{ungroupedLive.length > 0 && (
				<section aria-label="本次转录任务" className="flex max-h-[40%] min-h-0 shrink-0 flex-col">
					<div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
						<p className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{pendingJobs.length ? m.inProgress() : '本次任务'}</p>
						{pendingJobs.length > 0 && <button type="button" onClick={cancellation.requestCancelAll}
							disabled={pendingJobs.every((job) => job.cancelling)}
							className="cursor-pointer text-[11px] text-muted-foreground hover:text-destructive disabled:cursor-default disabled:opacity-40">取消全部</button>}
					</div>
					<div className="min-h-0 overflow-y-auto px-2">
						{ungroupedLive.map((job) => (
							<SessionRow key={job.id} job={job} active={mediaVisible && job.id === queue.selectedId} onOpen={() => { personal?.close(); notebook?.close(); queue.selectJob(job.id) }} onCancel={() => cancellation.requestCancel(job.id)} />
						))}
					</div>
				</section>
			)}

			<p className="px-4 pt-4 pb-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">{m.recents()}</p>
			{historyUnavailable && <div role="alert" className="mx-3 mb-2 rounded-lg border border-border p-3 text-xs text-muted-foreground">
				<p>无法读取项目文件夹。请检查目录是否可用，并在系统提示中允许 Sonatario 访问“文稿”文件夹。</p>
				<button type="button" onClick={refresh} className="mt-2 cursor-pointer font-medium text-foreground underline">重新读取</button>
			</div>}

				<RecentsList
					entries={recentEntries}
					jobs={collectionJobs}
					query={query}
					activePath={activePath}
					activeName={queue.selectedJob?.name ?? null}
					// Selecting a project changes the view while background tasks continue.
					disabled={busy}
					latest={latest}
					onOpen={(entry) => void open(entry)}
					onChanged={refresh}
					onSelectJob={(id) => { personal?.close(); notebook?.close(); queue.selectJob(id) }}
					onCancelJob={cancellation.requestCancel}
				/>

			<div role="group" aria-label="侧栏工具" className="mt-auto shrink-0 border-t border-border/60 p-2">
				<div className="flex items-center gap-1">
					<button
						type="button"
						onClick={() => openSettingsSection('')}
						className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium text-foreground transition-colors duration-150 hover:bg-muted/60">
						<Settings className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
						{m.settings()}
					</button>
					<UsageSidebarEntry />
					<Tooltip>
						<TooltipTrigger asChild>
							<button
								type="button"
								aria-label={m.phone()}
								onClick={() => openSettingsSection('phone')}
								className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl transition-colors duration-150 hover:bg-muted/60">
								<Smartphone className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
							</button>
						</TooltipTrigger>
						<TooltipContent side="top">{m.phone()}</TooltipContent>
					</Tooltip>
					{availableUpdate && (
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									aria-label={m.updateVersion()}
									onClick={updateApp}
									className="me-1 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity duration-150 hover:opacity-90">
									<Download className="h-3.5 w-3.5" />
								</button>
							</TooltipTrigger>
							<TooltipContent side="top">{m.updateVersion()}</TooltipContent>
						</Tooltip>
					)}
				</div>
			</div>

			{/* Drag edge: grab anywhere along the border to resize, double-click to reset. */}
			<div
				role="separator"
				aria-orientation="vertical"
				aria-label={m.resizeSidebar()}
				{...handleProps}
				className={cn(
					'absolute inset-y-0 right-0 z-20 w-1.5 translate-x-1/2 cursor-col-resize touch-none',
					'after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-primary/60 after:opacity-0 after:transition-opacity after:duration-150 hover:after:opacity-100',
					dragging && 'after:opacity-100',
				)}
			/>
		</aside>
	)
}
