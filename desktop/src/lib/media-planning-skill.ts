import { invoke } from '@tauri-apps/api/core'

export interface MediaPlanningSkillIdentity {
	name: 'vibe-media-planner'
	version: string
	sha256: string
	source: 'default' | 'custom'
}

export interface MediaPlanningSkillSnapshot extends MediaPlanningSkillIdentity {
	content: string
}

export interface MediaPlanningSkillStatus extends MediaPlanningSkillIdentity {
	path: string
}

export function mediaPlanningSkillStatus() {
	return invoke<MediaPlanningSkillStatus>('media_planning_skill_status')
}

export function loadMediaPlanningSkill() {
	return invoke<MediaPlanningSkillSnapshot>('media_planning_skill_snapshot')
}

export function importMediaPlanningSkill(path: string) {
	return invoke<MediaPlanningSkillStatus>('media_planning_skill_import', { path })
}

export function resetMediaPlanningSkill() {
	return invoke<MediaPlanningSkillStatus>('media_planning_skill_reset')
}

/** Persist provenance only, never instructions or local filesystem paths in a transcript. */
export function parseMediaPlanningSkillIdentity(value: unknown): MediaPlanningSkillIdentity | undefined {
	if (!value || typeof value !== 'object') return undefined
	const identity = value as MediaPlanningSkillIdentity
	if (identity.name !== 'vibe-media-planner' || typeof identity.version !== 'string'
		|| !/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/.test(identity.version)
		|| !/^[0-9a-f]{64}$/.test(identity.sha256) || !['default', 'custom'].includes(identity.source)) return undefined
	return { name: identity.name, version: identity.version, sha256: identity.sha256, source: identity.source }
}
