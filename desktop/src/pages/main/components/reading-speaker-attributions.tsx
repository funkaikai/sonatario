import { useEffect, useRef, useState } from 'react'
import { articleUsageId } from '~/lib/article-identity'
import { Button } from '~/components/ui/button'
import type { ReadingDraft } from '~/lib/ai/reading-draft'
import { identifyReadingSpeakers, isSpeakerAttributionSource, type ReadingSpeakerAttribution } from '~/lib/ai/reading-speaker-attribution'
import { formatTimestamp } from '~/lib/transcript'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job } from '../hooks/transcribe-queue-types'
import { useSession } from '../session'

interface Preview {
	draft: ReadingDraft
	attribution: ReadingSpeakerAttribution
}

export default function ReadingSpeakerAttributions({ job }: { job: Job }) {
	const { queue } = useSession()
	const preference = usePreferenceProvider()
	const lookup = useRef<AbortController | null>(null)
	const [busy, setBusy] = useState(false)
	const [preview, setPreview] = useState<Preview>()
	const [message, setMessage] = useState('')
	useEffect(() => () => lookup.current?.abort(), [])

	const draft = job.readingDraft
	const currentPreview = preview && draft?.text === preview.draft.text && draft?.source === preview.draft.source
		&& draft?.speakerAttribution === preview.draft.speakerAttribution ? preview : undefined
	const attribution = currentPreview?.attribution ?? draft?.speakerAttribution
	const speakers = [...new Set(job.segments.flatMap(({ speaker }) => Number.isSafeInteger(speaker) && speaker! >= 0 ? [speaker!] : []))]
	const isNamed = (speaker: number) => Boolean(job.speakerNames?.[speaker]?.trim() || attribution?.confirmedNames?.[speaker])
	const canFind = isSpeakerAttributionSource(job.sourceUrl) && speakers.some((speaker) => !isNamed(speaker))
	if (!draft || (!attribution && !canFind)) return null

	const identified = attribution?.candidates.filter(({ speaker, confidence }) => speakers.includes(speaker) && !isNamed(speaker) && confidence === 'high') ?? []
	const roles = attribution?.roles.filter(({ speaker, confidence }) => confidence === 'high' && speakers.includes(speaker) && !isNamed(speaker) && !identified.some((item) => item.speaker === speaker)) ?? []
	const uncertain = attribution?.candidates.filter(({ speaker, confidence }) => !isNamed(speaker) && confidence === 'ambiguous') ?? []
	const candidates = [...new Set([
		...uncertain.map(({ name }) => name),
		...(attribution?.unassignedCandidates.map(({ name }) => name) ?? []),
	])].filter((name) => !identified.some((item) => item.name === name)
		&& !Object.values(job.speakerNames ?? {}).includes(name)
		&& !Object.values(attribution?.confirmedNames ?? {}).includes(name))
	const unresolved = speakers.filter((speaker) => !isNamed(speaker) && !identified.some((item) => item.speaker === speaker))

	async function find() {
		if (!draft || busy) return
		const controller = new AbortController()
		lookup.current = controller
		setMessage('')
		setBusy(true)
		try {
			const identity = articleUsageId(queue, job)
			const articleId = identity instanceof Promise ? await identity : identity
			if (controller.signal.aborted) return
			const result = await identifyReadingSpeakers(job.segments, job.speakerNames, job.sourceUrl, preference.ai.connection.agent === 'dsh', controller.signal, articleId)
			if (!controller.signal.aborted && result) setPreview({
				draft,
				attribution: { ...result, confirmedNames: draft.speakerAttribution?.confirmedNames },
			})
		} catch {
			if (!controller.signal.aborted) setMessage('暂时无法获取署名线索。')
		} finally {
			if (!controller.signal.aborted) setBusy(false)
			if (lookup.current === controller) lookup.current = null
		}
	}

	function apply(speaker?: number, name?: string) {
		if (!draft || !attribution) return
		const value = speaker === undefined || !name ? attribution
			: { ...attribution, confirmedNames: { ...attribution.confirmedNames, [speaker]: name } }
		if (queue.setJobReadingSpeakerAttribution(job.id, currentPreview?.draft ?? draft, value)) {
			setPreview(undefined)
			setMessage('')
		} else setMessage('阅读稿已更新，请重新打开署名线索。')
	}

	const hasEvidence = identified.length > 0 || roles.length > 0 || candidates.length > 0
	if (!canFind && !hasEvidence && !message) return null
	return (
		<div className="mb-5 text-sm text-muted-foreground">
			{!currentPreview && !hasEvidence && canFind && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void find()}>
				{busy ? '正在查找署名线索…' : '识别发言人'}
			</Button>}
			{attribution && (currentPreview || hasEvidence) && (
				<details open={currentPreview ? true : undefined} className="rounded-lg border border-border px-3 py-2">
					<summary className="cursor-pointer">{currentPreview ? '发言人署名预览' : '发言人署名依据'}</summary>
					<ul className="mt-2 space-y-1">
						{[...identified.map((item) => ({ ...item, label: item.name })), ...roles.map((item) => ({ ...item, label: item.role }))].map(({ speaker, label, evidence }) => {
							const cue = evidence.find(({ start }) => start !== undefined)
							return <li key={speaker}>发言人 {speaker + 1} → {label}{cue?.start !== undefined && ` · ${formatTimestamp(cue.start, false, '.', false)} · ${cue.quote}`}</li>
						})}
					</ul>
					{candidates.length > 0 && unresolved.length > 0 && <div className="mt-2 space-y-2">
						<ul className="space-y-1" aria-label="待确认的姓名线索">
							{candidates.map((name) => {
								const spoken = uncertain.find((item) => item.name === name)
								const quoted = spoken?.evidence.find(({ kind }) => kind === 'self_introduction')
									?? attribution.unassignedCandidates.find((item) => item.name === name)?.evidence[0]
								return <li key={name} className="break-words">{name}{spoken && ` · 发言人 ${spoken.speaker + 1} 待确认`}{quoted && ` · ${quoted.quote}`}</li>
							})}
						</ul>
						{unresolved.map((speaker) => <div key={speaker} className="flex flex-wrap items-center gap-2">
							<label className="flex items-center gap-2">发言人 {speaker + 1}
								<select className="max-w-full rounded-md border bg-background px-2 py-1" value="" onChange={(event) => apply(speaker, event.target.value)}>
									<option value="">选择姓名</option>
									{candidates.filter((name) => !attribution.candidates.some((item) => item.name === name && item.confidence === 'high' && item.speaker !== speaker))
										.map((name) => <option key={name}>{name}</option>)}
								</select>
							</label>
						</div>)}
					</div>}
					{currentPreview && <div className="mt-2 flex items-center gap-2">
						{hasEvidence
							? <Button size="sm" variant="outline" onClick={() => apply()}>应用署名结果</Button>
							: <p>没有找到足以署名的线索。</p>}
						<Button size="sm" variant="ghost" onClick={() => setPreview(undefined)}>关闭预览</Button>
					</div>}
					{!currentPreview && unresolved.length > 0 && canFind && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void find()}>
						{busy ? '正在查找署名线索…' : '重新查找线索'}
					</Button>}
				</details>
			)}
			{message && <p role="status">{message}</p>}
		</div>
	)
}
