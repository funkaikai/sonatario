import { PLACEHOLDERS } from './config'

/** Output ceiling; the input side of the context is what is left after it and a margin. */
const MAX_OUTPUT_TOKENS = 8_192
const SAFETY_TOKENS = 1_024
const BYTES_PER_TOKEN = 4
export const MAX_PROMPT_BYTES = 1024 * 1024
// Leave room for CLI adapter framing as well as the task prompt itself.
const PROMPT_FRAMING_BYTES = 4_096

export function outputTokens(contextTokens: number) {
	return Math.max(1, Math.min(MAX_OUTPUT_TOKENS, Math.floor(contextTokens / 4)))
}

/** Bytes of prompt that fit beside the answer in this context. */
export function inputBudgetBytes(contextTokens: number) {
	return Math.min(MAX_PROMPT_BYTES - PROMPT_FRAMING_BYTES, Math.max(1, contextTokens - outputTokens(contextTokens) - SAFETY_TOKENS) * BYTES_PER_TOKEN)
}

export function utf8Bytes(value: string) {
	let bytes = 0
	for (const character of value) {
		const code = character.codePointAt(0)!
		bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4
	}
	return bytes
}

/** Fill `{transcript}`, `{text}`, `{language}`, `{speakers}`; `%s` still works for old prompts. */
export function fillPrompt(template: string, values: { transcript?: string; text?: string; language?: string; speakers?: string }) {
	const body = values.transcript ?? values.text ?? ''
	return template.replace(/\{(?:transcript|text|language|speakers)\}|%s/g, (placeholder) => {
		switch (placeholder) {
			case PLACEHOLDERS.transcript:
				return values.transcript ?? body
			case PLACEHOLDERS.text:
				return values.text ?? body
			case PLACEHOLDERS.language:
				return values.language ?? ''
			case PLACEHOLDERS.speakers:
				return values.speakers ?? ''
			default:
				return body
		}
	})
}

/** Count only placeholders in the template, never in inserted transcript or speaker text. */
export function countBodyPlaceholders(template: string) {
	return template.match(/\{(?:transcript|text)\}|%s/g)?.length ?? 0
}

/**
 * Split a transcript's lines into pieces that each fit the context beside the prompt,
 * preferring line boundaries. A single oversized paragraph is split between Unicode
 * code points so recordings with no punctuation can still be summarized.
 */
export function chunkLines(lines: string[], template: string, contextTokens: number, bodyCopies = countBodyPlaceholders(template)): string[] {
	const budget = Math.floor((inputBudgetBytes(contextTokens) - utf8Bytes(template)) / Math.max(1, bodyCopies))
	if (budget < 4) throw new Error('AI 提示词过长，请缩短提示词或增加上下文预算。')
	const chunks: string[] = []
	let current: string[] = []
	let size = 0
	for (const line of lines) {
		const bytes = utf8Bytes(line) + 1
		if (size + bytes > budget && current.length > 0) {
			chunks.push(current.join('\n'))
			current = []
			size = 0
		}
		if (bytes <= budget) {
			current.push(line)
			size += bytes
			continue
		}
		let part = ''
		let partBytes = 0
		for (const character of line) {
			const characterBytes = utf8Bytes(character)
			if (partBytes + characterBytes > budget) {
				chunks.push(part)
				part = ''
				partBytes = 0
			}
			part += character
			partBytes += characterBytes
		}
		if (partBytes === budget) chunks.push(part)
		else {
			current = [part]
			size = partBytes + 1
		}
	}
	if (current.length > 0) chunks.push(current.join('\n'))
	return chunks.length > 0 ? chunks : ['']
}
