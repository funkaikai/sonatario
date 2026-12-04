import type { Segment, SpeakerNames } from '~/lib/transcript'

interface SpeakerLabel { label: string; subdued: boolean }
export type ReadingSpeakerLabels = ReadonlyMap<string, SpeakerLabel | null>

const speakerPrefixPattern = /^\[([^\]\r\n]{1,128})\][ \t]+(?=\S)/gmu

// null marks a source label that can be hidden for a single anonymous speaker.
export function readingSpeakerLabels(
	segments: Segment[], manual: SpeakerNames | undefined, confirmed?: SpeakerNames, inferred?: SpeakerNames, roles?: SpeakerNames,
): ReadingSpeakerLabels {
	const speakers = new Set<number | undefined>()
	for (const segment of segments) {
		if (segment.text.trim()) {
			speakers.add(Number.isInteger(segment.speaker) && segment.speaker! >= 0 ? segment.speaker : undefined)
		}
	}
	const labels = new Map<string, SpeakerLabel | null>()
	const normalized = (name: string | undefined) => name?.replace(/\s+/gu, ' ').trim() || undefined
	for (const speaker of speakers) {
		if (speaker === undefined) {
			if (speakers.size > 1) labels.set('未标注发言人', { label: '未标注发言人', subdued: true })
			continue
		}
		const fallback = `发言人 ${speaker + 1}`
		const named = normalized(manual?.[speaker]) ?? normalized(confirmed?.[speaker]) ?? normalized(inferred?.[speaker])
		const role = normalized(roles?.[speaker])
		const label = named ? { label: named, subdued: false } : role ? { label: role, subdued: true }
			: speakers.size === 1 ? null : { label: fallback, subdued: true }
		labels.set(fallback, label)
		labels.set(`发言人${speaker + 1}`, label)
		if (named) labels.set(named, { label: named, subdued: false })
		else if (role) labels.set(role, { label: role, subdued: true })
	}
	return labels
}

export function copyReadingSpeakerLabels(text: string, labels: ReadingSpeakerLabels) {
	if (!labels.size) return text
	return text.replace(speakerPrefixPattern, (prefix, name: string) => {
		const label = labels.get(name)
		return label === undefined ? prefix : label ? `${label.label}：` : ''
	})
}

export function renderReadingSpeakerLabels(paragraph: HTMLParagraphElement, text: string, labels?: ReadingSpeakerLabels) {
	paragraph.textContent = text
	if (!labels?.size) return
	const content = document.createDocumentFragment()
	let offset = 0
	for (const match of text.matchAll(speakerPrefixPattern)) {
		const label = labels.get(match[1])
		if (label === undefined) continue
		const position = match.index
		const wrapper = document.createElement('span')
		wrapper.className = 'vibe-reading-speaker'
		wrapper.dataset.readingSpeaker = label ? `${label.label}：` : ''
		if (label?.subdued) wrapper.classList.add('vibe-reading-speaker-subdued')
		const source = document.createElement('span')
		source.className = 'vibe-reading-speaker-source'
		source.textContent = match[0]
		wrapper.append(source)
		content.append(text.slice(offset, position), wrapper)
		offset = position + match[0].length
	}
	if (offset > 0) {
		content.append(text.slice(offset))
		paragraph.replaceChildren(content)
	}
}
