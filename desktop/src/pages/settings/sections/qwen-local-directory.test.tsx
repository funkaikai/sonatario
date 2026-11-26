// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QwenLocalDirectory } from './qwen-local-directory'
import type { SettingsViewModel } from './shared'
import { lockModel } from '~/lib/model-lock'

const mocks = vi.hoisted(() => ({ open: vi.fn(), status: vi.fn(), save: vi.fn(), load: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open }))
vi.mock('~/lib/qwen', () => ({ getQwenModelStatus: mocks.status, isQwenModelPath: () => true }))
const modelPath = '/Volumes/Models/Chinese Speech'
beforeEach(() => {
	vi.resetAllMocks()
	mocks.open.mockResolvedValue(modelPath)
	mocks.status.mockResolvedValue({ path: modelPath, installed: true, reason: null })
	mocks.save.mockResolvedValue({ path: modelPath })
	mocks.load.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.useRealTimers() })
function show() {
	const vm = { preference: { modelPath: null }, saveQwenDirectory: mocks.save, loadModels: mocks.load } as unknown as SettingsViewModel
	const busy = vi.fn()
	const view = render(<QwenLocalDirectory vm={vm} disabled={false} onBusyChange={busy} />)
	return { ...view, busy }
}
async function choose() { fireEvent.click(screen.getByRole('button', { name: '选择模型目录' })); await screen.findByText('目录检查通过，点击“保存并使用”完成配置。') }

describe('existing local Qwen directory', () => {
	it('keeps folder selection as a draft until explicit save has finished', async () => {
		let finish!: (result: { path: string }) => void
		mocks.save.mockReturnValue(new Promise((resolve) => { finish = resolve }))
		const view = show()
		await choose()
		expect(mocks.status).toHaveBeenCalledWith(modelPath)
		expect(mocks.save).not.toHaveBeenCalled()
		expect(screen.getByLabelText('所选 Qwen 模型目录').textContent).toBe(modelPath)
		fireEvent.click(screen.getByRole('button', { name: '保存并使用' }))
		expect(mocks.save).toHaveBeenCalledExactlyOnceWith(modelPath)
		expect(screen.queryByText('模型目录已保存，当前使用本地 Qwen。')).toBeNull()
		expect(screen.getByRole('button', { name: '正在校验并保存…' }).hasAttribute('disabled')).toBe(true)
		await act(async () => finish({ path: modelPath }))
		expect(await screen.findByText('模型目录已保存，当前使用本地 Qwen。')).toBeTruthy()
		expect(mocks.load).toHaveBeenCalledOnce()
		expect(view.busy).toHaveBeenLastCalledWith(false)
	})

	it('rejects incomplete models and keeps the save button disabled', async () => {
		mocks.status.mockResolvedValue({ path: modelPath, installed: false, reason: '缺少模型权重分片' })
		show(); fireEvent.click(screen.getByRole('button', { name: '选择模型目录' }))
		expect((await screen.findByRole('alert')).textContent).toContain('缺少模型权重分片')
		expect(screen.getByRole('button', { name: '保存并使用' }).hasAttribute('disabled')).toBe(true)
		expect(mocks.save).not.toHaveBeenCalled()
	})

	it('retains the chosen directory after a save failure and supports retry', async () => {
		mocks.save.mockRejectedValueOnce(new Error('无法保存配置'))
		show(); await choose()
		fireEvent.click(screen.getByRole('button', { name: '保存并使用' }))
		expect((await screen.findByRole('alert')).textContent).toContain('无法保存配置')
		expect(screen.getByLabelText('所选 Qwen 模型目录').textContent).toBe(modelPath)
		fireEvent.click(screen.getByRole('button', { name: '保存并使用' }))
		expect(await screen.findByText('模型目录已保存，当前使用本地 Qwen。')).toBeTruthy()
	})

	it('does not import a late directory choice after closing the page', async () => {
		let finish!: (path: string) => void
		mocks.open.mockReturnValue(new Promise((resolve) => { finish = resolve }))
		const view = show(); fireEvent.click(screen.getByRole('button', { name: '选择模型目录' })); view.unmount()
		await act(async () => finish(modelPath))
		expect(mocks.status).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled()
	})

	it('keeps the prior valid selection when another directory picker is cancelled', async () => {
		show(); await choose(); mocks.open.mockResolvedValue(null)
		fireEvent.click(screen.getByRole('button', { name: '选择模型目录' }))
		await waitFor(() => expect(screen.getByRole('button', { name: '保存并使用' }).hasAttribute('disabled')).toBe(false))
		expect(screen.getByLabelText('所选 Qwen 模型目录').textContent).toBe(modelPath)
	})

	it('blocks registration while a running task holds the model lock', async () => {
		const unlock = lockModel()
		try { show(); expect(screen.getByRole('button', { name: '选择模型目录' }).hasAttribute('disabled')).toBe(true) }
		finally { await act(async () => unlock()) }
	})
})
