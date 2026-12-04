import { validReadingDraft } from './ai/reading-draft'
import { normalizeCloudText } from './cloud-notes-state'
import { buildIllustratedSections, type IllustratedNote } from './illustrated-notes'
import { projectDisplayName } from './project-name'
import { formatTimestamp, type Segment, type SpeakerNames } from './transcript'
import type { ReadingDraft } from './ai/reading-draft'

export interface PublicationSource {
	name: string
	segments: Segment[]
	speakerNames?: SpeakerNames
	readingDraft?: ReadingDraft
}

export interface CloudPublication {
	title: string
	body: string
	kind: 'reading' | 'illustrated'
	illustrationDirectory?: string
	illustrations?: { afterLine: number; image: string }[]
}

/** Publish only completed derived content. The illustration layout matches the local viewer. */
export function cloudPublication(project: PublicationSource, illustrated?: IllustratedNote | null): CloudPublication | undefined {
	const title = projectDisplayName(project.name)
	if (illustrated?.frames.length) {
		const lines: string[] = []
		const illustrations: NonNullable<CloudPublication['illustrations']> = []
		for (const section of buildIllustratedSections(illustrated, project.segments)) {
			if (lines.length) lines.push('')
			lines.push(`${formatTimestamp(section.frame.time, false, '.', false)} – ${formatTimestamp(section.end, false, '.', false)}`)
			illustrations.push({ afterLine: lines.length - 1, image: section.frame.image })
			for (const segment of section.segments) {
				const text = normalizeCloudText(segment.text).trim()
				if (text) lines.push(...text.split('\n'))
			}
		}
		return { title, body: lines.join('\n'), kind: 'illustrated', illustrationDirectory: illustrated.directory, illustrations }
	}
	const draft = project.readingDraft
	if (draft && validReadingDraft(draft, project.segments, project.speakerNames)) {
		return { title, body: normalizeCloudText(draft.text), kind: 'reading' }
	}
	return undefined
}
