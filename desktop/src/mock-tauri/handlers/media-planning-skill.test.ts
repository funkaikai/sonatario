import { beforeEach, describe, expect, it, vi } from 'vitest'
import content from '~/lib/ai/skills/vibe-media-planner/SKILL.md?raw'
import type { MediaPlanningSkillSnapshot, MediaPlanningSkillStatus } from '~/lib/media-planning-skill'
import { virtualFs } from '../state'
import { mediaPlanningSkillHandlers as handlers, resetMediaPlanningSkillMock } from './media-planning-skill'

const file = '/mock/documents/test-SKILL.md'
beforeEach(() => { resetMediaPlanningSkillMock(); virtualFs.delete(file) })

describe('browser demonstration media planning Skill', () => {
	it('copies a virtual rule and freezes a snapshot without using real disk or network', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'))
		try {
			const initial = await handlers.media_planning_skill_snapshot({}) as MediaPlanningSkillSnapshot
			expect(initial).toMatchObject({ name: 'vibe-media-planner', version: '1.0.1', source: 'default', content })
			expect(initial.sha256).toMatch(/^[a-f0-9]{64}$/)
			expect(initial).not.toHaveProperty('path')
			const replacement = content.replace('version: 1.0.1', 'version: 2.0.0')
			virtualFs.set(file, replacement)
			const imported = await handlers.media_planning_skill_import({ path: file }) as MediaPlanningSkillStatus
			expect(imported.source).toBe('custom')
			expect(imported.version).toBe('2.0.0')
			expect(imported.path).not.toBe(file)
			expect(imported).not.toHaveProperty('content')
			virtualFs.set(file, 'changed original')
			const selected = await handlers.media_planning_skill_snapshot({}) as MediaPlanningSkillSnapshot
			expect(selected.content).toBe(replacement)
			expect(selected.sha256).not.toBe(initial.sha256)
			await handlers.media_planning_skill_reset({})
			expect((await handlers.media_planning_skill_status({}) as MediaPlanningSkillStatus).source).toBe('default')
			expect(selected.content).toBe(replacement)
			expect(fetch).not.toHaveBeenCalled()
		} finally { fetch.mockRestore() }
	})

	it.each([
		undefined, '', 'not a skill', content.replace('vibe-media-planner', 'other-skill'),
		content.replace('  version: 1.0.1', '  version: ""'), `${content}${'字'.repeat(22_000)}`,
	])('rejects missing, malformed or oversized virtual files without replacing the selected rule (%#)', async (value) => {
		if (value !== undefined) virtualFs.set(file, value)
		await expect(handlers.media_planning_skill_import({ path: file })).rejects.toMatchObject({ code: 'invalid_skill' })
		expect((await handlers.media_planning_skill_status({}) as MediaPlanningSkillStatus).source).toBe('default')
	})
})
