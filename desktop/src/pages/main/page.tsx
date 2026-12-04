import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useState } from 'react'
import Layout, { SIDEBAR_STORAGE_KEY, TOGGLE_SIDEBAR_EVENT } from '~/components/layout'
import IdleHero from './components/idle-hero'
import TranscriptAudio from './components/transcript-audio'
import TranscriptChat from './components/transcript-chat'
import ProcessWorkspace from './components/process-workspace'
import RecentsSidebar from './components/recents-sidebar'
import SessionView from './components/session-view'
import { SessionProvider, useSession } from './session'
import { shouldShowComposer } from './lib/session-view'
import { FavoritesProvider } from '~/providers/favorites'
import FavoritesDialog from './components/favorites-dialog'
import MediaCollectionDialog from './components/media-collection-dialog'
import { NotebookProvider, useNotebook } from '~/providers/notebook'
import NotebookLibrary from './components/notebook-library'
import { PersonalWorkspaceProvider, usePersonalWorkspace } from '~/providers/personal-workspace'
import PersonalInbox from './components/personal-inbox'
import PersonalNoteEditor from './components/personal-note-editor'
import PersonalActions from './components/personal-actions'
import UsageOverview from './components/usage-overview'
import { PersonalNavigation, usePersonalMediaNavigation } from './components/personal-navigation'
import { useVoiceInbox } from './hooks/use-voice-inbox'

/** Collapsed = hidden entirely; the state lives in localStorage so it survives a reload. */
function useSidebarVisible() {
	const [visible, setVisible] = useState(() => {
		try {
			// Open by default: only an explicit collapse keeps it shut.
			return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) !== 'collapsed'
		} catch {
			return true
		}
	})

	useEffect(() => {
		function toggle() {
			setVisible((previous) => {
				const next = !previous
				try {
					window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? 'expanded' : 'collapsed')
				} catch {
					/* private mode — the toggle still works for this session */
				}
				return next
			})
		}
		window.addEventListener(TOGGLE_SIDEBAR_EVENT, toggle)
		return () => window.removeEventListener(TOGGLE_SIDEBAR_EVENT, toggle)
	}, [])

	return visible
}

function MainContent() {
	const session = useSession()
	const notebook = useNotebook()
	const personal = usePersonalWorkspace()
	const media = usePersonalMediaNavigation()
	const voice = useVoiceInbox()
	const { mode, dragging, busy, inputBusy } = session
	const showComposer = shouldShowComposer(session)

	return (
		<div className="relative flex h-full min-h-0 w-full min-w-0 flex-col">
			<div key={showComposer ? 'idle' : 'session'} className="flex min-h-0 flex-1 flex-col">
				{personal.section === 'inbox' ? <PersonalInbox onRecord={voice.begin} />
					: personal.section === 'note' ? <PersonalNoteEditor onOpenTranscript={media.openTranscript} />
					: personal.section === 'actions' ? <PersonalActions onOpenTranscript={media.openTranscript} />
					: notebook.open ? <NotebookLibrary /> : showComposer ? (
					<IdleHero />
				) : <SessionView />}
			</div>
			{voice.notice}

			{/* Dropping onto a running session appends to the queue — say so. */}
			<AnimatePresence>
				{dragging && mode !== 'idle' && (
					<motion.div
						initial={{ opacity: 0 }}
						animate={{ opacity: 1 }}
						exit={{ opacity: 0 }}
						transition={{ duration: 0.15, ease: 'easeOut' }}
						className="pointer-events-none absolute inset-3 rounded-[1.25rem] border-2 border-dashed border-ring/40 bg-background/60 backdrop-blur-[2px]">
						<div className="flex h-full items-center justify-center">
							<p className="text-sm font-medium text-muted-foreground">
								{(inputBusy ?? busy) ? '正在准备输入，请完成后再添加文件' : '松开以暂存文件，点击发送后开始转写'}
							</p>
						</div>
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	)
}

/** Document chat replaces the transport bar; timestamps retain on-demand playback. */
function ConversationSlot({ onFocusChange }: { onFocusChange: (focused: boolean) => void }) {
	const session = useSession()
	const notebook = useNotebook()
	const personal = usePersonalWorkspace()
	const selected = session.queue.selectedJob
	if (personal.section || notebook.open || !selected || shouldShowComposer(session)) return null
	return <><TranscriptAudio key={selected.id} job={selected} /><TranscriptChat onFocusChange={onFocusChange} /></>
}

function Shell() {
	const showSidebar = useSidebarVisible()
	const [chatFocused, setChatFocused] = useState(false)
	const session = useSession()
	const notebook = useNotebook()
	const personal = usePersonalWorkspace()
	const focusBottomBar = !personal.section && !notebook.open && chatFocused && Boolean(session.queue.selectedJob) && !shouldShowComposer(session)

	return (
		<><PersonalNavigation /><ProcessWorkspace renderLayout={(content, headerActions) => (
			<Layout
				workspaceOverlay={personal.usageOpen && <UsageOverview onBack={personal.toggleUsage} />}
				headerActions={focusBottomBar || personal.usageOpen ? null : headerActions}
				focusBottomBar={focusBottomBar}
				bottomBar={<ConversationSlot onFocusChange={setChatFocused} />}
				sidebar={
					<AnimatePresence initial={false}>
						{showSidebar && (
							<motion.div
								key="recents"
								initial={{ opacity: 0, width: 0 }}
								animate={{ opacity: 1, width: 'auto' }}
								exit={{ opacity: 0, width: 0 }}
								transition={{ duration: 0.2, ease: 'easeOut' }}
								className="flex min-h-0 overflow-hidden bg-background/90 dark:bg-background/55">
								<RecentsSidebar />
							</motion.div>
						)}
					</AnimatePresence>
				}>
				{content}
			</Layout>
		)}>
			<MainContent />
		</ProcessWorkspace></>
	)
}

export default function MainPage() {
	return (
		<SessionProvider>
			<FavoritesProvider>
				<PersonalWorkspaceProvider initialSection="inbox">
				<NotebookProvider>
					<Shell />
					<MediaCollectionDialog />
					<FavoritesDialog />
				</NotebookProvider>
				</PersonalWorkspaceProvider>
			</FavoritesProvider>
		</SessionProvider>
	)
}
