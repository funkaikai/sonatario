import { ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { m } from '~/paraglide/messages.js'
import {
	ArrowLeft,
	ArrowUpRight,
	Bot,
	Captions,
	Cloud,
	Cpu,
	Globe,
	HardDrive,
	Keyboard,
	Mic,
	ShieldCheck,
	Share2,
	SlidersHorizontal,
	Smartphone,
	Sparkles,
	Network,
	Wrench,
	X,
} from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { siBilibili, siTiktok, siYoutube } from 'simple-icons'
import { BrandGlyph } from '~/components/brand-glyph'
import { FAVORITES_LABELS, FAVORITES_PLATFORMS, FAVORITES_SETTINGS_LABELS, type FavoritesPlatform } from '~/lib/favorites'
import * as config from '~/lib/config'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { ModifyState } from '~/lib/types'
import { viewModel } from './view-model'
import { Button } from '~/components/ui/button'
import { AdvancedSection } from './sections/advanced'
import { AutoExportSection } from './sections/auto-export'
import { ApiSection } from './sections/api'
import { DictationSection } from './sections/dictation'
import { GeneralSection } from './sections/general'
import { ModelsSection } from './sections/models'
import { PhoneSection } from './sections/phone'
import { PrivacySection } from './sections/privacy'
import { RecordingSection } from './sections/recording'
import { AiSection, type AiTaskId } from './sections/ai'
import { AiPromptSection } from './sections/ai-prompt'
import { TranscriptionSection } from './sections/transcription'
import { TuningSection } from './sections/tuning'
import { WhisperOptionsSection } from './sections/whisper-options'
import { AudioProcessingSection } from './sections/audio-processing'
import { CloudStorageSection } from './sections/cloud-storage'
import { CloudNotesSection } from './sections/cloud-notes'
import { CloudAsrProviderPage } from './sections/cloud-asr-provider-page'
import { NetworkProxySection } from './sections/network-proxy'
import { ContentSharingSection } from './sections/content-sharing'
import { FavoritesSection } from './sections/favorites'
import { SubtitlesSection } from './sections/subtitles'
import { CLOUD_PROVIDER_LABELS, isCloudProvider, type CloudProvider } from '~/lib/cloud-asr'

interface SettingsPageProps {
	setVisible: ModifyState<boolean>
	scrollTo?: string
}

type SectionId = `favorites-${FavoritesPlatform}` | 'general' | 'transcription' | 'subtitles' | 'cloud-storage' | 'cloud-notes' | 'models' | 'ai' | 'tuning' | 'recording' | 'dictation' | 'phone' | 'content-sharing' | 'network-proxy' | 'privacy' | 'advanced'

type Subpage = 'auto-export' | 'ai-summary' | 'ai-dictation' | 'whisper-options' | 'audio-processing' | 'phone-pairing' | 'developer-api' | `cloud-${CloudProvider}`

interface SettingsSection {
	id: SectionId
	label: string
	icon: ReactNode
}

/** Sidebar items, split into visually separated runs — no group headings. */
type SettingsGroup = SettingsSection[]

const favoritesMarks = { bilibili: siBilibili, youtube: siYoutube, douyin: siTiktok }
const favoritesMenu: SettingsGroup = FAVORITES_PLATFORMS.map((platform) => ({
	id: `favorites-${platform}`,
	label: FAVORITES_SETTINGS_LABELS[platform],
	icon: <BrandGlyph path={favoritesMarks[platform].path} title={FAVORITES_LABELS[platform]} className="h-4 w-4" />,
}))

export default function SettingsPage({ setVisible, scrollTo }: SettingsPageProps) {
	const vm = viewModel()

	const groups: SettingsGroup[] = [
		[
			{ id: 'general', label: m.general(), icon: <Globe className="h-4 w-4" /> },
			{ id: 'privacy', label: m.privacy(), icon: <ShieldCheck className="h-4 w-4" /> },
		],
		[
			{ id: 'subtitles', label: '字幕与转录', icon: <Captions className="h-4 w-4" /> },
			{ id: 'transcription', label: m.navCloudEngines(), icon: <SlidersHorizontal className="h-4 w-4" /> },
			{ id: 'cloud-storage', label: '音频对象存储', icon: <HardDrive className="h-4 w-4" /> },
			{ id: 'models', label: m.navModels(), icon: <Bot className="h-4 w-4" /> },
			{ id: 'tuning', label: m.navTuning(), icon: <Cpu className="h-4 w-4" /> },
		],
		[
			{ id: 'recording', label: m.recordingSettings(), icon: <Mic className="h-4 w-4" /> },
			{ id: 'dictation', label: m.navDictation(), icon: <Keyboard className="h-4 w-4" /> },
			{ id: 'ai', label: m.aiSection(), icon: <Sparkles className="h-4 w-4" /> },
			{ id: 'phone', label: m.phone(), icon: <Smartphone className="h-4 w-4" /> },
			{ id: 'content-sharing', label: '内容转发', icon: <Share2 className="h-4 w-4" /> },
			{ id: 'cloud-notes', label: '云笔记', icon: <Cloud className="h-4 w-4" /> },
		],
		favoritesMenu,
		[
			{ id: 'network-proxy', label: m.navNetworkProxy(), icon: <Network className="h-4 w-4" /> },
			{ id: 'advanced', label: m.advanced(), icon: <Wrench className="h-4 w-4" /> },
		],
	]
	const sections = groups.flat()

	// Pages under a section, each with its own title and a way back; no dialog over the modal.
	const subpages: Record<Subpage, { section: SectionId; title: string }> = {
		'developer-api': { section: 'advanced', title: '开发者接口' },
		'whisper-options': { section: 'tuning', title: m.whisperOptions() },
		'audio-processing': { section: 'tuning', title: m.audioProcessing() },
		'auto-export': { section: 'transcription', title: m.autoExport() },
		'phone-pairing': { section: 'phone', title: m.pairAPhone() },
		'ai-summary': { section: 'ai', title: m.aiSummaryTask() },
		'ai-dictation': { section: 'ai', title: m.aiDictationTask() },
		'cloud-aliyun': { section: 'transcription', title: CLOUD_PROVIDER_LABELS.aliyun },
		'cloud-volcengine': { section: 'transcription', title: CLOUD_PROVIDER_LABELS.volcengine },
		'cloud-tencent': { section: 'transcription', title: CLOUD_PROVIDER_LABELS.tencent },
		'cloud-iflytek': { section: 'transcription', title: CLOUD_PROVIDER_LABELS.iflytek },
	}
	const isSubpage = (value: string | undefined): value is Subpage => value !== undefined && Object.prototype.hasOwnProperty.call(subpages, value)
	const initialPage = scrollTo === 'favorites' || scrollTo === 'media-auth' ? 'favorites-bilibili' : scrollTo === 'api' ? 'developer-api' : scrollTo
	const [activeSection, setActiveSection] = useState<SectionId>(
		isSubpage(initialPage) ? subpages[initialPage].section : sections.some((s) => s.id === initialPage) ? (initialPage as SectionId) : 'general',
	)
	const [subpage, setSubpage] = useState<Subpage | null>(isSubpage(initialPage) ? initialPage : null)
	const [animateInnerNavigation, setAnimateInnerNavigation] = useState(false)
	const reducedMotion = useReducedMotion()
	const contentRef = useRef<HTMLDivElement>(null)
	const viewportRef = useRef<HTMLDivElement>(null)
	const previousHeightRef = useRef<number | null>(null)
	const navigationSpring = reducedMotion || !animateInnerNavigation ? { duration: 0 } : { type: 'spring' as const, stiffness: 450, damping: 42, mass: 1 }

	useLayoutEffect(() => {
		const previousHeight = previousHeightRef.current
		previousHeightRef.current = null
		const viewport = viewportRef.current
		const content = contentRef.current
		if (previousHeight === null || !viewport || !content || reducedMotion) return
		// Only inner-page navigation animates; ordinary control changes use natural height.
		const animation = viewport.animate([{ height: `${previousHeight}px` }, { height: `${content.getBoundingClientRect().height}px` }], {
			duration: 240,
			easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
		})
		return () => animation.cancel()
	}, [activeSection, subpage, reducedMotion])

	function goTo(section: SectionId) {
		previousHeightRef.current = null
		setAnimateInnerNavigation(false)
		setSubpage(null)
		setActiveSection(section)
	}
	function navigateInside(page: Subpage | null) {
		previousHeightRef.current = viewportRef.current?.getBoundingClientRect().height ?? null
		setAnimateInnerNavigation(true)
		setSubpage(page)
	}
	function openSubpage(page: Subpage) {
		setActiveSection(subpages[page].section)
		navigateInside(page)
	}
	const openPrompt = (task: AiTaskId) => openSubpage(task === 'summary' ? 'ai-summary' : 'ai-dictation')
	const cloudProvider = subpage?.startsWith('cloud-') ? subpage.slice(6) : undefined
	const favoritesPlatform = FAVORITES_PLATFORMS.find((platform) => activeSection === `favorites-${platform}`)

	return (
		<div className="flex min-h-screen items-center justify-center p-6">
			<div
				onMouseDown={(event) => event.stopPropagation()}
				className="flex h-[640px] max-h-[calc(100dvh-3rem)] w-full max-w-3xl overflow-hidden rounded-2xl border border-border/60 bg-card shadow-2xl">
				<div className="flex w-56 shrink-0 flex-col border-r border-border/55 bg-muted/40 p-3">
					<div className="mb-2 flex items-center justify-between px-1 pb-1">
						<span className="text-sm font-semibold">{m.settings()}</span>
						<Button onMouseDown={() => setVisible(false)} variant="ghost" size="iconSm" className="h-7 w-7 rounded-lg">
							<X className="h-4 w-4" />
						</Button>
					</div>
					<nav aria-label={m.settings()} className="flex-1 overflow-y-auto">
						{groups.map((group, index) => (
							<div key={group[0].id} className={`space-y-0.5 ${index > 0 ? 'mt-3 border-t border-border/50 pt-3' : ''}`}>
								{group.map((section) => (
									<button
										key={section.id}
										type="button"
										aria-current={activeSection === section.id ? 'page' : undefined}
										onClick={() => goTo(section.id)}
										className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm font-medium ${
											activeSection === section.id
												? 'bg-primary/10 text-primary'
												: 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
										}`}>
										<span aria-hidden className={activeSection === section.id ? 'text-primary' : 'text-muted-foreground'}>{section.icon}</span>
										<span className="truncate">{section.label}</span>
									</button>
								))}
							</div>
						))}
					</nav>
					{/* 当前版本尚无独立发布记录，版本入口打开本产品功能说明。 */}
					<div className="mt-2 border-t border-border/55 pt-3">
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									onClick={() => openUrl(config.featureMapURL)}
									className="group flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground/60 transition-colors hover:text-foreground">
									<span className="truncate">{vm.appVersion}</span>
									<ArrowUpRight
										aria-hidden="true"
										className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
										strokeWidth={2}
									/>
								</button>
							</TooltipTrigger>
							<TooltipContent side="top">功能说明</TooltipContent>
						</Tooltip>
					</div>
				</div>

				<div className="min-w-0 flex-1 overflow-y-auto p-6">
					<div className="mb-5 flex items-center border-b border-border/55 pb-3">
						<AnimatePresence initial={false}>
							{subpage && (
								<motion.div
									key="back"
									initial={{ width: 0 }}
									animate={{ width: 32 }}
									exit={{ width: 0 }}
									transition={navigationSpring}
									className="shrink-0 overflow-hidden">
									<Button
										variant="ghost"
										size="iconSm"
										className="h-7 w-6 rounded-lg"
										onClick={() => navigateInside(null)}
										aria-label={m.back()}>
										<ArrowLeft className="h-4 w-4" />
									</Button>
								</motion.div>
							)}
						</AnimatePresence>
						<h2 className="text-xl font-semibold">{subpage ? subpages[subpage].title : sections.find((s) => s.id === activeSection)?.label}</h2>
					</div>
					<div ref={viewportRef} className="overflow-hidden">
						<div ref={contentRef} className="flow-root">
							{subpage === 'developer-api' && <ApiSection vm={vm} />}
							{subpage === 'whisper-options' && <WhisperOptionsSection vm={vm} />}
							{subpage === 'audio-processing' && <AudioProcessingSection vm={vm} />}
							{subpage === 'auto-export' && <AutoExportSection vm={vm} />}
							{subpage === 'ai-summary' && <AiPromptSection vm={vm} task="summary" />}
							{subpage === 'ai-dictation' && <AiPromptSection vm={vm} task="dictation" />}
							{isCloudProvider(cloudProvider) && <CloudAsrProviderPage key={cloudProvider} provider={cloudProvider} onOpenStorage={() => goTo('cloud-storage')} />}
							{!subpage && activeSection === 'general' && <GeneralSection vm={vm} />}

							{!subpage && activeSection === 'transcription' && (
								<TranscriptionSection vm={vm} onOpenAutoExport={() => openSubpage('auto-export')} onOpenProvider={(provider) => openSubpage(`cloud-${provider}`)} />
							)}

							{!subpage && activeSection === 'models' && <ModelsSection vm={vm} />}
							{!subpage && activeSection === 'subtitles' && <SubtitlesSection />}
							{!subpage && activeSection === 'cloud-storage' && <CloudStorageSection />}

							{!subpage && activeSection === 'ai' && <AiSection vm={vm} onOpenPrompt={openPrompt} />}

							{!subpage && activeSection === 'tuning' && (
								<TuningSection
									vm={vm}
									onOpenWhisper={() => openSubpage('whisper-options')}
									onOpenAudio={() => openSubpage('audio-processing')}
								/>
							)}

							{!subpage && activeSection === 'recording' && <RecordingSection />}

							{!subpage && activeSection === 'dictation' && <DictationSection vm={vm} onOpenCleanup={() => openSubpage('ai-dictation')} />}

							{activeSection === 'phone' && (
								<PhoneSection pairingOpen={subpage === 'phone-pairing'} onPairingChange={(open) => navigateInside(open ? 'phone-pairing' : null)} />
							)}

							{!subpage && activeSection === 'network-proxy' && <NetworkProxySection />}
							{!subpage && favoritesPlatform && <FavoritesSection key={favoritesPlatform} platform={favoritesPlatform} />}
							{!subpage && activeSection === 'content-sharing' && <ContentSharingSection />}
							{!subpage && activeSection === 'cloud-notes' && <CloudNotesSection />}

							{!subpage && activeSection === 'privacy' && <PrivacySection vm={vm} />}

							{!subpage && activeSection === 'advanced' && <AdvancedSection vm={vm} onOpenApi={() => openSubpage('developer-api')} />}
						</div>
					</div>
				</div>
			</div>
		</div>
	)
}
