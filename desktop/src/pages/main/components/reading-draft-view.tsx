import { Clipboard, Sparkles, X } from 'lucide-react'
import { useMemo } from 'react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { openSettingsSection } from '~/lib/app'
import { hasConfiguredAgent } from '~/lib/ai/config'
import { validReadingDraft } from '~/lib/ai/reading-draft'
import { cn } from '~/lib/style'
import { m } from '~/paraglide/messages.js'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job } from '../hooks/use-transcribe-queue'
import type { SpeakerNames } from '~/lib/transcript'
import { useProofreadingConfirmation } from '../hooks/use-proofreading-confirmation'
import { textSizeClass, type TranscriptTab, type TranscriptViewOptions } from '../hooks/use-transcript-view'
import { useSession } from '../session'
import ReadingAnnotatedText from './reading-annotated-text'
import ReadingSpeakerAttributions from './reading-speaker-attributions'
import { copyReadingSpeakerLabels, readingSpeakerLabels } from './reading-speaker-labels'

/** Share the same entry points between the toolbar and an empty reading view. */
export function ReadingDraftActions({ job, tab, setTab }: { job: Job; tab: TranscriptTab; setTab: (tab: TranscriptTab) => void }) {
	const { proofreading } = useSession()
	const preference = usePreferenceProvider()
	const pending = Boolean(proofreading.pending[job.id])
	const hasDraft = validReadingDraft(job.readingDraft, job.segments, job.speakerNames)
	const configured = hasConfiguredAgent(preference.ai.connection)
	const confirmation = useProofreadingConfirmation(job, proofreading, configured)
	const showActions = job.segments.length > 0 && job.status === 'done' && (configured || hasDraft || pending)
	return (
		<>
			{showActions && <div className="flex shrink-0 items-center gap-1">
				<div className="inline-flex rounded-full border border-border bg-muted/40 p-0.5" role="group" aria-label="文稿视图">
					{(['transcript', 'reading'] as const).map((value) => (
						<Button key={value} variant="ghost" size="sm" aria-pressed={tab === value} onClick={() => setTab(value)}
							className={cn('h-7 rounded-full px-2.5 text-xs', tab === value && 'bg-background shadow-sm')}>
							{value === 'transcript' ? '原始转录' : '阅读稿'}
						</Button>
					))}
				</div>
				{pending ? (
					<Button variant="ghost" size="sm" onClick={confirmation.requestCancel} className="rounded-full px-2 text-xs">
						<Spinner className="h-3.5 w-3.5" /><span className="hidden lg:inline">整理中</span><X className="h-3.5 w-3.5" /><span>取消整理</span>
					</Button>
				) : configured ? (
					<Button variant="ghost" size="sm" className="rounded-full px-2 text-xs" onClick={confirmation.requestGenerate}>
						<Sparkles className="h-3.5 w-3.5" />
						{hasDraft ? '重新整理' : '校对整理'}
					</Button>
				) : null}
			</div>}
			{confirmation.dialog}
		</>
	)
}

export default function ReadingDraftView({ job, query, options }: { job: Job; query: string; options: TranscriptViewOptions }) {
	const { proofreading, queue } = useSession()
	const preference = usePreferenceProvider()
	const configured = hasConfiguredAgent(preference.ai.connection)
	const confirmation = useProofreadingConfirmation(job, proofreading, configured)
	const pending = Boolean(proofreading.pending[job.id])
	const progress = proofreading.progress[job.id]
	const error = proofreading.errors[job.id]
	const hasDraft = validReadingDraft(job.readingDraft, job.segments, job.speakerNames)
	const text = pending ? proofreading.drafts[job.id] || (hasDraft ? job.readingDraft!.text : '') : hasDraft ? job.readingDraft!.text : ''
	const canGenerate = job.status === 'done' && job.segments.length > 0
	const attribution = hasDraft && !pending ? job.readingDraft?.speakerAttribution : undefined
	const speakerLabels = useMemo(() => {
		const inferred: SpeakerNames = {}
		const roles: SpeakerNames = {}
		const ambiguous = new Set<number>()
		for (const candidate of attribution?.candidates ?? []) {
			if (candidate.confidence !== 'high' || ambiguous.has(candidate.speaker)) continue
			if (inferred[candidate.speaker] && inferred[candidate.speaker] !== candidate.name) {
				delete inferred[candidate.speaker]
				ambiguous.add(candidate.speaker)
			} else inferred[candidate.speaker] = candidate.name
		}
		for (const { confidence, speaker, role } of attribution?.roles ?? []) {
			if (confidence === 'high') roles[speaker] = role
		}
		return readingSpeakerLabels(job.segments, job.speakerNames, attribution?.confirmedNames, inferred, roles)
	}, [attribution, job.segments, job.speakerNames])

	async function copy() {
		if (!hasDraft) return
		try {
			await writeText(copyReadingSpeakerLabels(job.readingDraft!.text, speakerLabels))
			toast.success(m.exportCopied(), { position: 'bottom-center' })
		} catch {
			toast.error('复制阅读稿失败，请重试。')
		}
	}

	return (
		<div className="h-full overflow-y-auto" dir={preference.textAreaDirection} data-reading-scroll>
			<article aria-label="阅读稿" aria-busy={pending} className="mx-auto w-full max-w-[86ch] px-8 py-10 xl:max-w-[96ch]">
				<div className="mb-8 flex flex-wrap items-center justify-between gap-4">
					<div>
						<p className="text-sm font-medium">阅读稿</p>
						<p className="mt-1 text-xs text-muted-foreground">轻度校对，按语义分段{hasDraft && !pending && ' · 选中文字可改色、加粗'}</p>
					</div>
					{hasDraft && !pending && <div className="flex shrink-0 items-center gap-1.5">
						<Button variant="ghost" size="sm" onClick={() => void copy()}><Clipboard className="h-3.5 w-3.5" />复制阅读稿</Button>
					</div>}
				</div>

				{hasDraft && !pending && <ReadingSpeakerAttributions key={job.id} job={job} />}

				{pending && (
					<p role="status" className="mb-6 flex items-center gap-2 text-sm text-muted-foreground">
						<Spinner className="h-3.5 w-3.5" />正在校对整理{progress ? ` · ${Math.min(progress.done + 1, progress.total)} / ${progress.total}` : '…'}
					</p>
				)}
				{error && <p role="alert" className="mb-6 text-sm text-destructive">{error}</p>}
				{text.trim() ? (
					<ReadingAnnotatedText key={job.id} text={text} query={query} disabled={pending}
						annotations={hasDraft && !pending ? job.readingDraft!.annotations : undefined}
						speakerLabels={speakerLabels}
						className={cn('select-text space-y-5 break-words text-foreground', textSizeClass[options.textSize])}
						onChange={(annotations) => queue.setJobReadingAnnotations(job.id, text, annotations)} />
				) : !pending ? (
					<div className="space-y-4 text-sm text-muted-foreground">
						<p>{job.readingDraft ? '原始转录已修改，请重新整理阅读稿。' : '转录完成后，由所选 CLI Agent 校对错字、标点和断句，生成连贯的阅读稿。'}</p>
						{!configured ? (
							<Button variant="outline" onClick={() => openSettingsSection('ai')}>配置 CLI Agent</Button>
						) : <Button variant="outline" disabled={!canGenerate} onClick={confirmation.requestGenerate}><Sparkles className="h-3.5 w-3.5" />{error ? '重试整理' : '生成阅读稿'}</Button>}
					</div>
				) : null}
			</article>
			{confirmation.dialog}
		</div>
	)
}
