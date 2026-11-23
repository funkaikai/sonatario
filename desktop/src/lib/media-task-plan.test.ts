import { describe, expect, it } from 'vitest'
import type { MediaCollectionPage } from './media-collection'
import type { MediaPlanningSkillSnapshot } from './media-planning-skill'
import { parseMediaTaskDecision, parseMediaTaskSelection, validateMediaTaskCatalog } from './media-task-plan'

const first = 'https://www.bilibili.com/video/BV1111111111/?p=1'
const second = 'https://www.bilibili.com/video/BV1111111111/?p=2'
const skill: Readonly<MediaPlanningSkillSnapshot> = Object.freeze({ name: 'vibe-media-planner', version: '1.0.0', sha256: 'a'.repeat(64), source: 'default', content: 'rules' })
const plan = { summary: '转录指定分集', includeFiles: false, sources: [{ url: first, scope: 'single', instruction: '转录' }] }
function decision(value: unknown = plan) { return JSON.stringify({ intent: 'transcribe', plan: value }) }
const page: MediaCollectionPage = {
	platform: 'bilibili', id: 'parts:BV1111111111', title: '课程', url: 'https://www.bilibili.com/video/BV1111111111/', hasMore: false,
	entries: [{ index: 1, title: '第一课', url: first }, { index: 2, title: '第二课', url: second }],
}

describe('strict media planning protocol', () => {
	it('preserves exact source addresses including same-BV part query, and orders them by input', () => {
		const sources = [plan.sources[0], { ...plan.sources[0], url: second }].reverse()
		const result = parseMediaTaskDecision(decision({ ...plan, sources }), [first, second], false, skill)
		expect(result.plan?.sources.map(({ url }) => url)).toEqual([first, second])
		expect(result.plan?.skill).toBe(skill)
	})

	it('allows explicit supported collection scope, and empty selection instructions for the manual picker', () => {
		const result = parseMediaTaskDecision(decision({ ...plan, sources: [{ url: first, scope: 'collection', instruction: '' }] }), [first], false, skill)
		expect(result.plan?.sources[0]).toEqual({ url: first, scope: 'collection', instruction: '' })
	})

	it('can select only attached media without adding URLs', () => {
		expect(parseMediaTaskDecision(decision({ ...plan, includeFiles: true, sources: [] }), [], true, skill).plan?.includeFiles).toBe(true)
	})

	it.each(['missing_source', 'out_of_scope', 'unclear', 'unsupported_action'])('accepts product result %s without a plan', (intent) => {
		expect(parseMediaTaskDecision(`{"intent":"${intent}"}`, [first], true, skill)).toEqual({ intent })
	})

	it.each([
		{ ...plan, action: 'download' }, { ...plan, includeFiles: true }, { ...plan, sources: [] },
		{ ...plan, summary: '' }, { ...plan, summary: 'x'.repeat(501) }, { ...plan, sources: 'not-array' },
		{ ...plan, sources: [{ ...plan.sources[0], url: second }] },
		{ ...plan, sources: [{ ...plan.sources[0], url: 'http://127.0.0.1/a.mp4' }] },
		{ ...plan, sources: [{ ...plan.sources[0], scope: 'download' }] },
		{ ...plan, sources: [{ ...plan.sources[0], command: 'anything' }] },
		{ ...plan, sources: [{ ...plan.sources[0], instruction: 'x'.repeat(4001) }] },
		{ ...plan, sources: [plan.sources[0], plan.sources[0]] },
		{ ...plan, sources: Array.from({ length: 21 }, () => plan.sources[0]) },
	])('rejects malformed or widened plan %#', (value) => {
		expect(() => parseMediaTaskDecision(decision(value), [first], false, skill)).toThrow()
	})

	it('rejects unsupported expansion even for a supplied safe source', () => {
		const url = 'https://www.youtube.com/watch?v=test'
		expect(() => parseMediaTaskDecision(decision({ ...plan, sources: [{ url, scope: 'collection', instruction: '全转录' }] }), [url], false, skill)).toThrow('不支持展开')
	})

	it.each(['{}', 'null', '[]', '{"intent":"transcribe"}', '{"intent":"out_of_scope","answer":"hello"}',
		'{"intent":"out_of_scope","plan":{}}', 'x'.repeat(32_001), '{"intent":"download"}'])('rejects free-form or invalid reply %#', (reply) => {
		expect(() => parseMediaTaskDecision(reply, [first], true, skill)).toThrow()
	})

	it('accepts a single JSON code fence without accepting prose', () => {
		expect(parseMediaTaskDecision(`\x60\x60\x60json\n${decision()}\n\x60\x60\x60`, [first], false, skill).intent).toBe('transcribe')
		expect(() => parseMediaTaskDecision(`Here is the result: ${decision()}`, [first], false, skill)).toThrow()
	})
})

describe('selection against actual catalog', () => {
	it('keeps original order, actual objects and distinct same-BV parts', () => {
		validateMediaTaskCatalog(page)
		const entries = parseMediaTaskSelection('{"indices":[2,1]}', page)
		expect(entries).toEqual(page.entries)
		expect(entries[0]).toBe(page.entries[0])
	})

	it.each(['{"indices":[0]}', '{"indices":[3]}', '{"indices":[1,1]}', '{"indices":[1.1]}', '{"indices":["1"]}',
		'{"indices":[]}', '{"indices":[1],"url":"other"}', '{"urls":[]}', JSON.stringify({ indices: Array.from({ length: 21 }, (_, i) => i + 1) })])('rejects nonexistent, duplicate, excessive or unresolvable selection %#', (reply) => {
		expect(() => parseMediaTaskSelection(reply, page)).toThrow()
	})

	it.each([
		{ ...page, hasMore: true }, { ...page, entries: [] }, { ...page, id: 'parts:BV2222222222' },
		{ ...page, entries: [page.entries[0], page.entries[0]] },
		{ ...page, entries: [{ ...page.entries[0], url: 'http://127.0.0.1/a.mp4' }] },
		{ ...page, entries: [{ ...page.entries[0], duration: -1 }] },
	])('does not select against incomplete or malformed catalog %#', (value) => {
		expect(() => validateMediaTaskCatalog(value)).toThrow()
	})
})
