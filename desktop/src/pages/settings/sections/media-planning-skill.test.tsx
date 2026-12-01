// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaPlanningSkillStatus } from '~/lib/media-planning-skill'
import { MediaPlanningSkillSettings } from './media-planning-skill'

const api = vi.hoisted(() => ({ status: vi.fn(), import: vi.fn(), reset: vi.fn(), open: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: api.open }))
vi.mock('~/lib/media-planning-skill', () => ({
	mediaPlanningSkillStatus: api.status, importMediaPlanningSkill: api.import, resetMediaPlanningSkill: api.reset,
}))

const original: MediaPlanningSkillStatus = { name: 'vibe-media-planner', source: 'default', version: '1.0.0',
	sha256: 'a'.repeat(64), path: '/vibe/skills/vibe-media-planner/SKILL.md' }
const custom: MediaPlanningSkillStatus = { ...original, source: 'custom', version: '2.0.0', sha256: 'b'.repeat(64),
	path: '/vibe/skills/vibe-media-planner/custom/SKILL.md' }

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: Error) => void
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
	return { promise, resolve, reject }
}
async function ready() {
	const view = render(<MediaPlanningSkillSettings />)
	await waitFor(() => expect(screen.getByRole('button', { name: '选择本地 Skill' }).hasAttribute('disabled')).toBe(false))
	return view
}

beforeEach(() => {
	vi.resetAllMocks()
	api.status.mockResolvedValue(original)
	api.import.mockResolvedValue(custom)
	api.reset.mockResolvedValue(original)
	api.open.mockResolvedValue('/user/SKILL.md')
})
afterEach(cleanup)

describe('Sonatario media planning Skill settings', () => {
	it('shows local source, version and fingerprint without polling or changing settings', async () => {
		await ready()
		expect(screen.getByText('使用软件默认规则')).toBeTruthy()
		expect(screen.getByText('版本 1.0.0 · 指纹 aaaaaaaaaaaa')).toBeTruthy()
		expect(screen.getByText(original.path)).toBeTruthy()
		expect(screen.getByText(/不依赖全局 Skill 仓库/)).toBeTruthy()
		expect(screen.getByText(/进行中的任务使用提交时的固定版本/)).toBeTruthy()
		fireEvent.focus(window)
		expect(api.status).toHaveBeenCalledOnce()
		expect(api.import).not.toHaveBeenCalled()
		expect(api.reset).not.toHaveBeenCalled()
	})
	it('imports a selected Markdown file and can restore the bundled rules', async () => {
		await ready()
		fireEvent.click(screen.getByRole('button', { name: '选择本地 Skill' }))
		expect(await screen.findByText('已导入本地规则')).toBeTruthy()
		expect(api.open).toHaveBeenCalledExactlyOnceWith({ title: '选择媒体任务规划 SKILL.md', multiple: false,
			directory: false, filters: [{ name: 'Markdown Skill', extensions: ['md'] }] })
		expect(api.import).toHaveBeenCalledExactlyOnceWith('/user/SKILL.md')
		expect(screen.getByText(custom.path)).toBeTruthy()
		expect(screen.getByText('版本 2.0.0 · 指纹 bbbbbbbbbbbb')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: '恢复默认规则' }))
		expect(await screen.findByText('已恢复软件默认规则。')).toBeTruthy()
		expect(api.reset).toHaveBeenCalledExactlyOnceWith()
		expect(screen.getByText('使用软件默认规则')).toBeTruthy()
	})

	it('keeps the current rule when the file picker is cancelled', async () => {
		api.open.mockResolvedValue(null)
		await ready()
		fireEvent.click(screen.getByRole('button', { name: '选择本地 Skill' }))
		await waitFor(() => expect(screen.getByRole('button', { name: '选择本地 Skill' }).hasAttribute('disabled')).toBe(false))
		expect(api.import).not.toHaveBeenCalled()
		expect(screen.getByText('使用软件默认规则')).toBeTruthy()
		expect(screen.queryByRole('alert')).toBeNull()
	})

	it.each(['read', 'import', 'reset'] as const)('sanitizes a failed %s and permits retry', async (operation) => {
		const method = operation === 'read' ? api.status : api[operation]
		method.mockRejectedValueOnce(new Error('/private/path secret API_KEY=123'))
		render(<MediaPlanningSkillSettings />)
		if (operation !== 'read') {
			await screen.findByText('使用软件默认规则')
			fireEvent.click(screen.getByRole('button', { name: operation === 'import' ? '选择本地 Skill' : '恢复默认规则' }))
		}
		const error = await screen.findByRole('alert')
		expect(error.textContent).not.toMatch(/secret|private|123/)
		if (operation === 'read') fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
		else fireEvent.click(screen.getByRole('button', { name: operation === 'import' ? '选择本地 Skill' : '恢复默认规则' }))
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
		if (operation === 'import') await screen.findByText('已导入本地规则')
	})

	it('prevents parallel mutations while a picker is pending', async () => {
		const picker = deferred<string | null>()
		api.open.mockReturnValue(picker.promise)
		await ready()
		fireEvent.click(screen.getByRole('button', { name: '选择本地 Skill' }))
		fireEvent.click(screen.getByRole('button', { name: '正在导入…' }))
		fireEvent.click(screen.getByRole('button', { name: '恢复默认规则' }))
		fireEvent.click(screen.getByRole('button', { name: '刷新状态' }))
		expect(api.open).toHaveBeenCalledOnce()
		expect(api.reset).not.toHaveBeenCalled()
		expect(api.status).toHaveBeenCalledOnce()
		await act(async () => picker.resolve('/user/SKILL.md'))
		await screen.findByText('已导入本地规则')
	})

	it('does not import a late file selection after the settings panel is closed', async () => {
		const picker = deferred<string | null>()
		api.open.mockReturnValue(picker.promise)
		const { unmount } = await ready()
		fireEvent.click(screen.getByRole('button', { name: '选择本地 Skill' }))
		unmount()
		await act(async () => picker.resolve('/user/SKILL.md'))
		expect(api.import).not.toHaveBeenCalled()
	})

	it.each(['resolve', 'reject'] as const)('ignores a late import %s after unmount', async (completion) => {
		const pending = deferred<MediaPlanningSkillStatus>()
		api.import.mockReturnValue(pending.promise)
		const { unmount } = await ready()
		fireEvent.click(screen.getByRole('button', { name: '选择本地 Skill' }))
		await waitFor(() => expect(api.import).toHaveBeenCalledOnce())
		unmount()
		await act(async () => completion === 'resolve' ? pending.resolve(custom) : pending.reject(new Error('secret')))
		expect(screen.queryByRole('alert')).toBeNull()
	})

	it('ignores a stale response during Strict Mode remount', async () => {
		const old = deferred<MediaPlanningSkillStatus>()
		api.status.mockReturnValueOnce(old.promise).mockResolvedValueOnce(custom)
		render(<StrictMode><MediaPlanningSkillSettings /></StrictMode>)
		await screen.findByText('已导入本地规则')
		await act(async () => old.resolve(original))
		expect(screen.queryByText('使用软件默认规则')).toBeNull()
	})
})
