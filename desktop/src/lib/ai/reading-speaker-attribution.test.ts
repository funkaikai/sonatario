import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Segment } from '../transcript'
import { identifyReadingSpeakers, parseReadingSpeakerAttribution } from './reading-speaker-attribution'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const sourceUrl = 'https://www.youtube.com/watch?v=abcDEfGhijk'
const otherSpeaker = { start: 400, stop: 620, text: '谢谢大家。', speaker: 1 }
const known: Segment = { start: 0, stop: 300, text: '大家好，我叫张三。', speaker: 0 }
const signal = () => new AbortController().signal

beforeEach(() => invoke.mockReset())

describe('reading speaker attribution', () => {
	it('passes article accounting only to the model lookup, without article text or title', async () => {
		const articleId = '11111111-1111-4111-8111-111111111111'
		invoke.mockResolvedValueOnce({ sourceUrl, title: '公开访谈', public: true }).mockResolvedValueOnce({ sources: [] })
		await identifyReadingSpeakers([otherSpeaker], undefined, sourceUrl, true, signal(), articleId)
		expect(invoke).toHaveBeenNthCalledWith(1, 'get_public_media_metadata', { request: { sourceUrl } })
		expect(invoke).toHaveBeenNthCalledWith(2, 'lookup_public_speaker_evidence', { request: { sourceUrl, articleId } })
	})

	it('skips all network calls for local files, unsupported sources and transcripts without speaker IDs', async () => {
		expect(await identifyReadingSpeakers([known], undefined, undefined, true, signal())).toBeUndefined()
		expect(await identifyReadingSpeakers([known], undefined, 'https://www.youtube.com.evil.example/watch?v=abcDEfGhijk', true, signal())).toBeUndefined()
		expect(await identifyReadingSpeakers([{ ...known, speaker: undefined }], undefined, sourceUrl, true, signal())).toBeUndefined()
		expect(invoke).not.toHaveBeenCalled()
	})

	it('skips lookup when direct evidence and manual names cover every speaker', async () => {
		const result = await identifyReadingSpeakers([known, otherSpeaker], { 1: '李四' }, sourceUrl, true, signal())
		expect(result?.candidates).toEqual([expect.objectContaining({ speaker: 0, name: '张三', confidence: 'high' })])
		expect(invoke).not.toHaveBeenCalled()
	})

	it('sends only the canonical video URL to search and retains web candidates for user confirmation', async () => {
		invoke.mockResolvedValueOnce({ sourceUrl, title: '访谈节目', public: true })
			.mockResolvedValueOnce({ sources: [{ url: 'https://example.org/episode', title: '访谈李四' }] })
		const result = await identifyReadingSpeakers([known, otherSpeaker], undefined, `${sourceUrl}&si=private-parameter`, true, signal())
		expect(invoke).toHaveBeenNthCalledWith(2, 'lookup_public_speaker_evidence', { request: { sourceUrl } })
		expect(result?.unresolvedSpeakers).toContain(1)
		expect(result?.unassignedCandidates).toEqual([expect.objectContaining({ name: '李四' })])
	})

	it.each([[false, true], [true, false]])('skips web search without both public visibility (%s) and DSH (%s)', async (isPublic, useWeb) => {
		invoke.mockResolvedValueOnce({ sourceUrl, title: '访谈李四', public: isPublic })
		expect(await identifyReadingSpeakers([otherSpeaker], undefined, sourceUrl, useWeb, signal())).toMatchObject({ unresolvedSpeakers: [1] })
		expect(invoke).toHaveBeenCalledOnce()
	})

	it('keeps platform evidence when online search fails', async () => {
		invoke.mockResolvedValueOnce({ sourceUrl, title: '访谈李四', public: true }).mockRejectedValueOnce(new Error('offline'))
		const result = await identifyReadingSpeakers([otherSpeaker], undefined, sourceUrl, true, signal())
		expect(result?.unassignedCandidates).toEqual([expect.objectContaining({ name: '李四' })])
	})

	it('drops unsupported persisted names and keeps confirmed names and timed evidence', async () => {
		const result = await identifyReadingSpeakers([known], undefined, sourceUrl, false, signal())
		const parsed = parseReadingSpeakerAttribution({ ...result, confirmedNames: { 3: '李四', '01': '张三' }, candidates: [
			...(result?.candidates ?? []), { speaker: 3, name: '李四', confidence: 'high', evidence: [{ kind: 'public_metadata', quote: '嘉宾李四' }] },
		] })
		expect(parsed?.confirmedNames).toEqual({ 3: '李四' })
		expect(parsed?.candidates).toEqual([expect.objectContaining({ speaker: 0, name: '张三', evidence: [expect.objectContaining({ start: 0, stop: 300 })] })])
	})
})
