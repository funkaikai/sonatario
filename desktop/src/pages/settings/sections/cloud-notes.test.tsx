// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CloudNotesSettings } from '~/lib/cloud-notes'
import { CloudNotesSection } from './cloud-notes'

const mocks = vi.hoisted(() => ({ get: vi.fn(), initialize: vi.fn(), authorize: vi.fn(), check: vi.fn(), enable: vi.fn(), pause: vi.fn(), prompt: vi.fn(), open: vi.fn() }))
vi.mock('~/lib/cloud-notes', () => ({
	useCloudNotesSettings: () => undefined,
	useCloudNotesAuthorization: mocks.prompt,
	getCloudNotesSettings: mocks.get,
	initializeCloudNotesCli: mocks.initialize,
	authorizeCloudNotes: mocks.authorize,
	checkCloudNotes: mocks.check,
	requestCloudNotesEnable: mocks.enable,
	setCloudNotesPaused: mocks.pause,
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.open }))

const initial: CloudNotesSettings = { kind: null, configured: false, paused: false, enabled: false, cliAvailable: true }
const configured: CloudNotesSettings = { ...initial, kind: 'larkCli', configured: true }
const checked: CloudNotesSettings = { ...configured, accountId: 'ou_example', tenantId: 'tenant_example', currentTranscript: '测试转录' }

beforeEach(() => {
	vi.resetAllMocks()
	mocks.get.mockResolvedValue(initial)
	mocks.initialize.mockResolvedValue(configured)
	mocks.authorize.mockResolvedValue(undefined)
	mocks.check.mockResolvedValue(checked)
	mocks.enable.mockResolvedValue(undefined)
})
afterEach(cleanup)

it('initializes and checks the bundled CLI before the explicit Wiki creation action', async () => {
	render(<CloudNotesSection />)
	const initialize = screen.getByRole('button', { name: '初始化飞书连接' }) as HTMLButtonElement
	await waitFor(() => expect(initialize.disabled).toBe(false))
	const create = screen.getByRole('button', { name: '创建知识库并启用同步' }) as HTMLButtonElement
	expect((screen.getByRole('button', { name: '授权飞书' }) as HTMLButtonElement).disabled).toBe(true)
	fireEvent.click(initialize)
	await screen.findByText('飞书连接已初始化，可以授权账号。')
	expect(mocks.initialize).toHaveBeenCalledOnce()
	expect(create.disabled).toBe(true)
	fireEvent.click(screen.getByRole('button', { name: '授权飞书' }))
	await screen.findByText(/当前转录《测试转录》/)
	expect(mocks.check).toHaveBeenCalledOnce()
	expect(mocks.enable).not.toHaveBeenCalled()
	fireEvent.click(create)
	await waitFor(() => expect(mocks.enable).toHaveBeenCalledExactlyOnceWith('Sonatario'))
})

it('shows a scanned or clickable device prompt only for a Feishu or Lark HTTPS URL', async () => {
	const target = 'https://accounts.feishu.cn/oauth/device?code=example'
	mocks.prompt.mockReturnValue({ url: target, qrDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' })
	const view = render(<CloudNotesSection />)
	const open = await screen.findByRole('button', { name: '打开飞书授权页面' })
	expect(screen.getByRole('img', { name: '飞书授权二维码' })).toBeTruthy()
	fireEvent.click(open)
	await waitFor(() => expect(mocks.open).toHaveBeenCalledExactlyOnceWith(target))
	mocks.prompt.mockReturnValue({ url: 'https://feishu.cn.example.com/oauth' })
	view.rerender(<CloudNotesSection />)
	expect(screen.queryByRole('button', { name: '打开飞书授权页面' })).toBeNull()
})
