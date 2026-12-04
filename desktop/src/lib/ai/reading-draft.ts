import skill from './skills/transcript-proofread/SKILL.md?raw'
import { createClient, AgentError } from './client'
import { isAgentId, type AgentId, type AiConnection } from './config'
import { inputBudgetBytes, utf8Bytes } from './text'
import type { Segment, SpeakerNames } from '../transcript'
import { parseReadingAnnotations, type ReadingAnnotation } from '../reading-annotations'
import { parseReadingSpeakerAttribution, type ReadingSpeakerAttribution } from './reading-speaker-attribution'

export const READING_SKILL_VERSION = '1.0.0'
const MAX_READING_BYTES = 2 * 1024 * 1024
const MAX_TARGET_CHARACTERS = 5_000
const CONTEXT_CHARACTERS = 160
const MAX_PARTS = 1_024
const DATA_MARKER = '\n转录数据（JSON）：\n'

export interface ReadingDraft {
	text: string
	/** Exact normalized source, without timestamps, used to reject stale results. */
	source: string
	agent: AgentId
	skillVersion: string
	/** Local reading marks anchored to this exact draft text. */
	annotations?: ReadingAnnotation[]
	speakerAttribution?: ReadingSpeakerAttribution
}

export function parseReadingDraft(value: unknown): ReadingDraft | undefined {
	if (typeof value !== 'object' || value === null) return undefined
	const draft = value as Record<string, unknown>
	if (typeof draft.text !== 'string' || typeof draft.source !== 'string' || typeof draft.skillVersion !== 'string' || !isAgentId(draft.agent)) return undefined
	const annotations = parseReadingAnnotations(draft.annotations, draft.text)
	const speakerAttribution = parseReadingSpeakerAttribution(draft.speakerAttribution)
	return {
		text: draft.text, source: draft.source, agent: draft.agent, skillVersion: draft.skillVersion,
		...(annotations.length ? { annotations } : {}),
		...(speakerAttribution ? { speakerAttribution } : {}),
	}
}

interface Part {
	before: string
	target: string
	after: string
}

interface ProofreadPart {
	text: string
	continuesPrevious: boolean
}

function sourceText(text: string) {
	return text.replace(/\s+/gu, ' ').trim()
}

/** Join spoken fragments without putting spaces in Chinese, or gluing English words together. */
function joinText(left: string, right: string) {
	if (!left) return right
	if (!right) return left
	const leftCharacters = [...left]
	const last = leftCharacters[leftCharacters.length - 1]
	const first = [...right][0]
	const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
	const closes = /[.,!?;:，。！？；：、）】》」』”’\])}]/u
	const opens = /[（【《「『“‘[({]/u
	const separator = cjk.test(last) || cjk.test(first) || closes.test(first) || opens.test(last) ? '' : ' '
	return `${left}${separator}${right}`
}

/** Merge transcription windows; only actual speaker changes create source paragraphs. */
export function readingSource(segments: Segment[], speakerNames?: SpeakerNames): string {
	const groups: Array<{ speaker: number | undefined; text: string }> = []
	for (const segment of segments) {
		const text = sourceText(segment.text)
		if (!text) continue
		const speaker = Number.isInteger(segment.speaker) && segment.speaker! >= 0 ? segment.speaker : undefined
		const previous = groups[groups.length - 1]
		if (previous && previous.speaker === speaker) previous.text = joinText(previous.text, text)
		else groups.push({ speaker, text })
	}
	const labeled = groups.some((group) => group.speaker !== undefined)
	return groups
		.map(({ speaker, text }) => {
			if (!labeled) return text
			const name = speaker === undefined ? '未标注发言人' : sourceText(speakerNames?.[speaker] ?? '') || `发言人 ${speaker + 1}`
			return `[${name}] ${text}`
		})
		.join('\n\n')
}

export function validReadingDraft(draft: ReadingDraft | undefined, segments: Segment[], names?: SpeakerNames): boolean {
	return Boolean(
		draft &&
			typeof draft.text === 'string' &&
			draft.text.trim() &&
			utf8Bytes(draft.text) <= MAX_READING_BYTES &&
			isAgentId(draft.agent) &&
			draft.skillVersion === READING_SKILL_VERSION &&
			draft.source === readingSource(segments, names),
	)
}

function prompt(part: Part, index: number, total: number) {
	return `${skill.trim()}\n\n执行内置规则 transcript-proofread，规则版本 ${READING_SKILL_VERSION}。这是第 ${index} / ${total} 块。必须按返回协议提交本块完整结果。${DATA_MARKER}${JSON.stringify({ part: index, total, ...part })}`
}

/** Keep every source character exactly once in target; context is never part of the output. */
function planParts(source: string, contextTokens: number): Part[] {
	const budget = inputBudgetBytes(contextTokens)
	const characters = [...source]
	const single = { before: '', target: source, after: '' }
	if (characters.length <= MAX_TARGET_CHARACTERS && utf8Bytes(prompt(single, 1, 1)) <= budget) return [single]
	const frameBytes = utf8Bytes(prompt({ before: '', target: '', after: '' }, MAX_PARTS, MAX_PARTS))
	// JSON may escape one Unicode character into six bytes. Reserve both contexts before
	// choosing the target, rather than letting a later overlap push a request over budget.
	const targetBudget = budget - frameBytes - CONTEXT_CHARACTERS * 2 * 6
	if (!Number.isFinite(targetBudget) || targetBudget < 128) throw new Error('校对上下文预算不足，请在 AI 设置中增加文本分块预算。')
	const parts: Part[] = []
	let start = 0
	while (start < characters.length) {
		let end = start
		let bytes = 0
		while (end < characters.length && end - start < MAX_TARGET_CHARACTERS) {
			const next = utf8Bytes(JSON.stringify(characters[end])) - 2
			if (bytes + next > targetBudget) break
			bytes += next
			end += 1
		}
		if (end === start) throw new Error('校对上下文预算不足，请在 AI 设置中增加文本分块预算。')
		if (end < characters.length) {
			// A nearby semantic boundary is preferable to arbitrary ASR window boundaries.
			const lower = start + Math.ceil((end - start) * 0.6)
			let sentenceBoundary = false
			for (let boundary = end; boundary >= lower; boundary -= 1) {
				if (/[。！？.!?；;\n]/u.test(characters[boundary - 1])) {
					end = boundary
					sentenceBoundary = true
					break
				}
			}
			if (!sentenceBoundary) {
				for (let boundary = end; boundary >= lower; boundary -= 1) {
					if (/\s/u.test(characters[boundary - 1])) {
						end = boundary
						break
					}
				}
			}
		}
		parts.push({
			before: characters.slice(Math.max(0, start - CONTEXT_CHARACTERS), start).join(''),
			target: characters.slice(start, end).join(''),
			after: characters.slice(end, end + CONTEXT_CHARACTERS).join(''),
		})
		if (parts.length > MAX_PARTS) throw new Error('转录内容过长，请分开处理后再生成阅读稿。')
		start = end
	}
	return parts
}

function meaningfulLength(text: string) {
	return [...text.matchAll(/[\p{L}\p{N}]/gu)].length
}

function parsePart(raw: string, target: string, first: boolean): ProofreadPart {
	if (utf8Bytes(raw) > MAX_READING_BYTES) throw new Error('CLI 校对结果过长，请重试。')
	let content = raw.trim()
	if (content.startsWith('```')) {
		const fenced = /^```[^\r\n]*\r?\n([\s\S]*)\r?\n```$/u.exec(content)
		if (!fenced) throw new Error('CLI 校对返回格式不完整，请重试。')
		content = fenced[1]
	}
	let value: unknown
	try {
		value = JSON.parse(content)
	} catch {
		throw new Error('CLI 校对返回格式不完整，请重试。')
	}
	if (
		!value || typeof value !== 'object' || Array.isArray(value) ||
		!('text' in value) || typeof value.text !== 'string' ||
		!('continuesPrevious' in value) || typeof value.continuesPrevious !== 'boolean' ||
		(first && value.continuesPrevious)
	) throw new Error('CLI 校对返回格式不完整，请重试。')
	const text = value.text.replace(/\r\n?/g, '\n').trim()
	if (!text) throw new Error('CLI 未返回完整校对文字，请重试。')
	const inputLength = meaningfulLength(target)
	const outputLength = meaningfulLength(text)
	// This only catches obvious truncation or expansion; it cannot prove semantic fidelity.
	const minimum = inputLength < 24 ? Math.max(inputLength ? 1 : 0, inputLength - 6) : inputLength * 0.65
	const maximum = inputLength < 24 ? inputLength + 6 : inputLength * 1.5
	if (outputLength < minimum || outputLength > maximum) throw new Error('CLI 校对结果可能有删节或扩写，已保留原始转录，请重试。')
	return { text, continuesPrevious: value.continuesPrevious }
}

function appendPart(previous: string, part: ProofreadPart, source: Part) {
	if (!previous) return part.text
	if (part.continuesPrevious && /[\p{L}\p{N}]$/u.test(source.before) && /^[\p{L}\p{N}]/u.test(source.target)) {
		return `${previous}${part.text}`
	}
	return part.continuesPrevious ? joinText(previous, part.text) : `${previous}\n\n${part.text}`
}

function ensureActive(signal: AbortSignal) {
	if (signal.aborted) throw new AgentError('cancelled')
}

export async function proofreadTranscript(
	connection: AiConnection,
	segments: Segment[],
	names: SpeakerNames | undefined,
	signal: AbortSignal,
	onProgress: (done: number, total: number) => void,
	onDraft: (text: string) => void,
	articleId?: string,
): Promise<ReadingDraft> {
	ensureActive(signal)
	if (!isAgentId(connection.agent)) throw new AgentError('not_selected')
	const source = readingSource(segments, names)
	if (!source) throw new Error('没有可校对的转录文字。')
	if (utf8Bytes(source) > MAX_READING_BYTES) throw new Error('转录内容过长，请分开处理后再生成阅读稿。')
	const parts = planParts(source, connection.contextTokens)
	const client = createClient(connection, articleId)
	let text = ''
	onProgress(0, parts.length)
	for (const [index, part] of parts.entries()) {
		ensureActive(signal)
		const request = prompt(part, index + 1, parts.length)
		if (utf8Bytes(request) > inputBudgetBytes(connection.contextTokens)) throw new Error('校对请求超过上下文预算，请增加文本分块预算。')
		const result = await client.ask(request, signal)
		ensureActive(signal)
		text = appendPart(text, parsePart(result, part.target, index === 0), part)
		if (utf8Bytes(text) > MAX_READING_BYTES) throw new Error('CLI 校对结果过长，请分开处理转录内容。')
		onProgress(index + 1, parts.length)
		ensureActive(signal)
		onDraft(text)
	}
	ensureActive(signal)
	return { text, source, agent: connection.agent, skillVersion: READING_SKILL_VERSION }
}
