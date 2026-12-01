// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acknowledgeCloudTranscription, cancelCloudTranscription, DEFAULT_CLOUD_CONFIGS, getRecoverableCloudTasks, resumeCloudTranscription, transcribeCloud } from '~/lib/cloud-asr'
import { CloudAsrRecovery } from './cloud-asr-recovery'

vi.mock('~/lib/cloud-asr', async (original) => ({
	...await original<typeof import('~/lib/cloud-asr')>(), getRecoverableCloudTasks: vi.fn(), resumeCloudTranscription: vi.fn(), transcribeCloud: vi.fn(), cancelCloudTranscription: vi.fn(), acknowledgeCloudTranscription: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn() }))
const task = { requestId: 'cloud-previous-file', config: DEFAULT_CLOUD_CONFIGS.iflytek, createdAt: 1_793_897_000 }
beforeEach(() => {
	vi.mocked(getRecoverableCloudTasks).mockResolvedValue([task])
	vi.mocked(resumeCloudTranscription).mockResolvedValue({ segments: [{ start: 0, stop: 200, text: '第一段完整原文。' }, { start: 200, stop: 400, text: '第二段完整原文。' }] })
	vi.mocked(writeText).mockResolvedValue(undefined)
	vi.mocked(cancelCloudTranscription).mockResolvedValue(undefined)
	vi.mocked(acknowledgeCloudTranscription).mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('cloud task recovery', () => {
	it('recovers a saved Qwen Filetrans task using only its existing id', async () => {
		const config = { ...DEFAULT_CLOUD_CONFIGS.aliyun, model: 'qwen-audio-3.1-asr-flash-filetrans' }
		vi.mocked(getRecoverableCloudTasks).mockResolvedValue([{ ...task, config }])
		render(<CloudAsrRecovery />)
		await screen.findByText(`阿里云百炼 · ${config.model}`)
		fireEvent.click(screen.getByRole('button', { name: '查询已有结果' }))
		await screen.findByLabelText('恢复的完整正文')
		expect(resumeCloudTranscription).toHaveBeenCalledExactlyOnceWith(task.requestId)
		expect(transcribeCloud).not.toHaveBeenCalled()
	})
	it('queries the recorded task id and copies every result without ever submitting audio again', async () => {
		render(<CloudAsrRecovery />)
		await screen.findByText(task.requestId)
		expect(resumeCloudTranscription).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '查询已有结果' }))
		await screen.findByLabelText('恢复的完整正文')
		expect(resumeCloudTranscription).toHaveBeenCalledExactlyOnceWith(task.requestId)
		expect(transcribeCloud).not.toHaveBeenCalled()
		const complete = '第一段完整原文。\n\n第二段完整原文。'
		expect((screen.getByLabelText('恢复的完整正文') as HTMLTextAreaElement).value).toBe(complete)
		expect(screen.getByText(task.requestId)).toBeTruthy()
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '复制恢复正文' }))
		await screen.findByRole('button', { name: '已复制正文' })
		expect(writeText).toHaveBeenCalledExactlyOnceWith(complete)
		expect(acknowledgeCloudTranscription).toHaveBeenCalledExactlyOnceWith(task.requestId)
		expect(screen.queryByText(task.requestId)).toBeNull()
	})
	it('retains an unacknowledged result when the panel closes before copying', async () => {
		const view = render(<CloudAsrRecovery />)
		fireEvent.click(await screen.findByRole('button', { name: '查询已有结果' }))
		await screen.findByLabelText('恢复的完整正文')
		view.unmount()
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
		expect(cancelCloudTranscription).not.toHaveBeenCalled()
	})
	it('keeps the recoverable task when clipboard copying fails', async () => {
		vi.mocked(writeText).mockRejectedValue(new Error('clipboard unavailable'))
		render(<CloudAsrRecovery />)
		fireEvent.click(await screen.findByRole('button', { name: '查询已有结果' }))
		await screen.findByLabelText('恢复的完整正文')
		fireEvent.click(screen.getByRole('button', { name: '复制恢复正文' }))
		expect((await screen.findByRole('alert')).textContent).toContain('未能复制')
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
		expect(screen.getByText(task.requestId)).toBeTruthy()
	})
	it('does not acknowledge when the panel closes while clipboard copying is pending', async () => {
		let complete!: () => void
		vi.mocked(writeText).mockImplementation(() => new Promise((resolve) => { complete = resolve }))
		const view = render(<CloudAsrRecovery />)
		fireEvent.click(await screen.findByRole('button', { name: '查询已有结果' }))
		await screen.findByLabelText('恢复的完整正文')
		fireEvent.click(screen.getByRole('button', { name: '复制恢复正文' }))
		view.unmount()
		await act(async () => complete())
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
	})
	it('preserves the task when acknowledgement fails after a successful copy', async () => {
		vi.mocked(acknowledgeCloudTranscription).mockRejectedValue(new Error('native failure'))
		render(<CloudAsrRecovery />)
		fireEvent.click(await screen.findByRole('button', { name: '查询已有结果' }))
		await screen.findByLabelText('恢复的完整正文')
		fireEvent.click(screen.getByRole('button', { name: '复制恢复正文' }))
		expect((await screen.findByRole('alert')).textContent).toContain('正文已复制，但任务确认失败')
		expect(screen.getByText(task.requestId)).toBeTruthy()
	})
	it('keeps a failed task for manual query and never exposes raw credentials from the native rejection', async () => {
		vi.mocked(resumeCloudTranscription).mockRejectedValue(new Error('sensitive-signed-url'))
		render(<CloudAsrRecovery />)
		fireEvent.click(await screen.findByRole('button', { name: '查询已有结果' }))
		const alert = await screen.findByRole('alert')
		expect(alert.textContent).not.toContain('sensitive-signed-url')
		expect(screen.getByText(task.requestId)).toBeTruthy()
		expect(screen.getByRole('button', { name: '查询已有结果' }).hasAttribute('disabled')).toBe(false)
		expect(getRecoverableCloudTasks).toHaveBeenCalledTimes(1)
		expect(transcribeCloud).not.toHaveBeenCalled()
	})
	it('ignores late query results after the panel closes', async () => {
		let complete!: (value: { segments: [] }) => void
		vi.mocked(resumeCloudTranscription).mockImplementation(() => new Promise((resolve) => { complete = resolve }))
		const view = render(<CloudAsrRecovery />)
		fireEvent.click(await screen.findByRole('button', { name: '查询已有结果' }))
		await waitFor(() => expect(resumeCloudTranscription).toHaveBeenCalledTimes(1))
		view.unmount()
		expect(cancelCloudTranscription).toHaveBeenCalledExactlyOnceWith(task.requestId)
		await act(async () => complete({ segments: [] }))
		expect(writeText).not.toHaveBeenCalled()
		expect(acknowledgeCloudTranscription).not.toHaveBeenCalled()
		expect(transcribeCloud).not.toHaveBeenCalled()
	})
})
