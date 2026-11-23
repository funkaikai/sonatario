// Browser demo only: files live in the virtual filesystem, never the user's disk.
import content from '~/lib/ai/skills/vibe-media-planner/SKILL.md?raw'
import type { MediaPlanningSkillSnapshot, MediaPlanningSkillStatus } from '~/lib/media-planning-skill'
import type { CommandHandlerMap } from '../types'
import { APP_LOCAL_DATA, virtualFs } from '../state'

const directory = `${APP_LOCAL_DATA}/skills/vibe-media-planner`
const defaultPath = `${directory}/SKILL.md`
const customPath = `${directory}/custom/SKILL.md`
let source: 'default' | 'custom' = 'default'

export function resetMediaPlanningSkillMock() {
	source = 'default'
	virtualFs.delete(customPath)
	virtualFs.set(defaultPath, content)
	virtualFs.set('/mock/documents/SKILL.md', content)
}

function versionOf(value: string) {
	const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(value)?.[1]
	const version = /^\s+version:\s*['"]?([0-9A-Za-z][0-9A-Za-z.+_-]{0,63})['"]?\s*$/m.exec(frontmatter ?? '')?.[1]
	if (new TextEncoder().encode(value).byteLength > 65_536 || !frontmatter
		|| !/^name:\s*vibe-media-planner\s*$/m.test(frontmatter)
		|| !/^description:\s*\S.+$/m.test(frontmatter) || !version) {
		throw { code: 'invalid_skill', message: '无效的媒体任务规划规则。' }
	}
	return version
}

async function snapshot(): Promise<MediaPlanningSkillSnapshot> {
	if (!virtualFs.has(defaultPath)) virtualFs.set(defaultPath, content)
	const selected = source
	const value = virtualFs.get(selected === 'default' ? defaultPath : customPath)
	if (typeof value !== 'string') throw { code: 'invalid_skill', message: '媒体任务规则暂不可用。' }
	const version = versionOf(value)
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
	return { name: 'vibe-media-planner', version, source: selected, content: value,
		sha256: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('') }
}

async function status(): Promise<MediaPlanningSkillStatus> {
	const { content: _content, ...identity } = await snapshot()
	return { ...identity, path: identity.source === 'default' ? defaultPath : customPath }
}

resetMediaPlanningSkillMock()

export const mediaPlanningSkillHandlers: CommandHandlerMap = {
	media_planning_skill_status: status,
	media_planning_skill_snapshot: snapshot,
	media_planning_skill_import: async ({ path }) => {
		const value = typeof path === 'string' ? virtualFs.get(path) : undefined
		if (typeof value !== 'string') throw { code: 'invalid_skill', message: '浏览器演示仅支持虚拟文件。' }
		versionOf(value)
		virtualFs.set(customPath, value)
		source = 'custom'
		return status()
	},
	media_planning_skill_reset: () => { resetMediaPlanningSkillMock(); return status() },
}
