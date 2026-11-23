// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readingSource, READING_SKILL_VERSION } from '~/lib/ai/reading-draft'
import type { Job } from '../hooks/use-transcribe-queue'
import { ReadingShareDialog } from './reading-share-dialog'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn().mockResolvedValue(undefined), settings: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.open }))
vi.mock('~/lib/app', () => ({ openSettingsSection: mocks.settings }))
function job(id: string): Job {
	const segments = [{ start: 0, stop: 100, text: '第一段。第二段。' }]
	return { id, name: 'Url-视频标题', path: '/audio.wav', status: 'done', progress: 100, segments,
		readingDraft: { text: '第一段 <script>。\n\n第二段。', source: readingSource(segments), agent: 'codex', skillVersion: READING_SKILL_VERSION } }
}
const connected = { serverUrl: 'ws://127.0.0.1:19527/mock-path', hasToken: true, connected: true }
const receipts = [
	{ platform: 'csdn', status: 'saved', draftUrl: 'https://editor.csdn.net/md?articleId=12345' },
	{ platform: 'zhihu', status: 'saved', draftUrl: 'https://zhuanlan.zhihu.com/p/23456/edit' },
	{ platform: 'juejin', status: 'saved', draftUrl: 'https://juejin.cn/editor/drafts/34567' },
]
beforeEach(() => {
	vi.clearAllMocks()
	mocks.invoke.mockImplementation(async (command: string, args: { platforms?: string[] }) => {
		if (command === 'share_connection_status') return connected
		if (command === 'share_platform_auth') return { authenticated: true, username: '测试用户' }
		if (command === 'share_save_drafts') return { results: receipts.filter((result) => args.platforms?.includes(result.platform)) }
		throw new Error('Unexpected command')
	})
})
afterEach(cleanup)
const ready = () => waitFor(() => expect((screen.getByRole('button', { name: '保存到 3 个平台草稿' }) as HTMLButtonElement).disabled).toBe(false))

describe('multi-platform reading draft share dialog', () => {
	it('previews literal text, checks all three accounts, and keeps credentials in settings', async () => {
		const { container } = render(<ReadingShareDialog job={job('multi-preview')} onClose={vi.fn()} />)
		await ready()
		expect((screen.getByRole('textbox', { name: '文章标题' }) as HTMLInputElement).value).toBe('视频标题')
		expect((screen.getByRole('textbox', { name: '文章正文' }) as HTMLTextAreaElement).value).toBe(job('multi-preview').readingDraft!.text)
		expect(container.querySelector('script')).toBeNull()
		expect(screen.queryByLabelText('扩展 Token')).toBeNull()
		for (const platform of ['csdn', 'zhihu', 'juejin']) expect(mocks.invoke).toHaveBeenCalledWith('share_platform_auth', { platform })
		expect(mocks.invoke.mock.calls.some(([command]) => command === 'share_save_drafts')).toBe(false)
	})
	it('saves three platforms in one request and preserves receipts when reopened', async () => {
		const value = job('multi-saved')
		const first = render(<ReadingShareDialog job={value} onClose={vi.fn()} />)
		await ready()
		fireEvent.change(screen.getByRole('textbox', { name: '文章标题' }), { target: { value: '新的文章标题' } })
		fireEvent.click(screen.getByRole('button', { name: '保存到 3 个平台草稿' }))
		await screen.findByText('3 个平台已保存 · 成功的平台不会重复发送')
		expect(mocks.invoke).toHaveBeenCalledWith('share_save_drafts', { platforms: ['csdn', 'zhihu', 'juejin'], article: { title: '新的文章标题', text: value.readingDraft!.text } })
		fireEvent.click(screen.getByRole('button', { name: '打开知乎草稿' }))
		expect(mocks.open).toHaveBeenCalledWith(receipts[1].draftUrl)
		first.unmount()
		render(<ReadingShareDialog job={value} onClose={vi.fn()} />)
		expect(screen.getAllByText('已保存草稿')).toHaveLength(3)
		expect((screen.getByRole('button', { name: '保存到 0 个平台草稿' }) as HTMLButtonElement).disabled).toBe(true)
		expect(mocks.invoke.mock.calls.filter(([command]) => command === 'share_save_drafts')).toHaveLength(1)
	})
	it('allows choosing one or two channels', async () => {
		render(<ReadingShareDialog job={job('multi-selected')} onClose={vi.fn()} />)
		await ready()
		fireEvent.click(screen.getByRole('checkbox', { name: '选择知乎' }))
		fireEvent.click(screen.getByRole('button', { name: '保存到 2 个平台草稿' }))
		await screen.findByText('2 个平台已保存 · 成功的平台不会重复发送')
		expect(mocks.invoke).toHaveBeenCalledWith('share_save_drafts', expect.objectContaining({ platforms: ['csdn', 'juejin'] }))
	})
	it('offers a settings shortcut when disconnected without displaying token or server fields', async () => {
		mocks.invoke.mockResolvedValue({ ...connected, hasToken: true, connected: false })
		const close = vi.fn()
		render(<ReadingShareDialog job={job('multi-setup')} onClose={close} />)
		await screen.findByText('请在设置中连接浏览器扩展，保存后会自动复用')
		expect(screen.queryByLabelText('扩展 Token')).toBeNull()
		expect(screen.queryByLabelText('扩展服务器地址')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '内容转发设置' }))
		expect(close).toHaveBeenCalledOnce()
		expect(mocks.settings).toHaveBeenCalledWith('content-sharing')
	})
	it('keeps successful drafts while requiring review of only the uncertain channel', async () => {
		mocks.invoke.mockImplementation(async (command: string) => {
			if (command === 'share_connection_status') return connected
			if (command === 'share_platform_auth') return { authenticated: true }
			return { results: [receipts[0], receipts[1], { platform: 'juejin', status: 'uncertain', error: { code: 'share_result_uncertain', message: 'sensitive details' } }] }
		})
		render(<ReadingShareDialog job={job('multi-uncertain')} onClose={vi.fn()} />)
		await ready()
		fireEvent.click(screen.getByRole('button', { name: '保存到 3 个平台草稿' }))
		await screen.findByRole('button', { name: '查看掘金草稿箱' })
		expect(screen.getAllByText('已保存草稿')).toHaveLength(2)
		expect(screen.getByRole('alert').textContent).not.toContain('sensitive')
		fireEvent.click(screen.getByRole('button', { name: '已核对未保存，允许重试掘金' }))
		expect(screen.getByRole('button', { name: '保存到 1 个平台草稿' })).toBeTruthy()
	})
	it('keeps authenticated platforms usable when another account check fails', async () => {
		mocks.invoke.mockImplementation(async (command: string, args: { platform?: string }) => {
			if (command === 'share_connection_status') return connected
			if (args.platform === 'zhihu') throw { code: 'share_auth_failed' }
			return { authenticated: true }
		})
		render(<ReadingShareDialog job={job('multi-auth-partial')} onClose={vi.fn()} />)
		await waitFor(() => expect((screen.getByRole('button', { name: '保存到 2 个平台草稿' }) as HTMLButtonElement).disabled).toBe(false))
		expect(screen.getByText('检查失败')).toBeTruthy()
		fireEvent.change(screen.getByRole('textbox', { name: '文章标题' }), { target: { value: '文'.repeat(101) } })
		expect((screen.getByRole('button', { name: '保存到 2 个平台草稿' }) as HTMLButtonElement).disabled).toBe(true)
		expect(within(screen.getByRole('dialog')).getByText('101 / 100 字')).toBeTruthy()
	})
	it('disables submission if a connection refresh fails after successful account checks', async () => {
		render(<ReadingShareDialog job={job('multi-refresh-disconnected')} onClose={vi.fn()} />)
		await ready()
		mocks.invoke.mockRejectedValue({ code: 'share_disconnected' })
		fireEvent.click(screen.getByRole('button', { name: '检查连接' }))
		await screen.findByRole('alert')
		expect((screen.getByRole('button', { name: '保存到 0 个平台草稿' }) as HTMLButtonElement).disabled).toBe(true)
		expect(mocks.invoke.mock.calls.some(([command]) => command === 'share_save_drafts')).toBe(false)
	})
	it('retains title and body edits across reopening and sends the edited copy without changing the reading draft', async () => {
		const value = job('editable-share-body')
		const original = value.readingDraft!.text
		const view = render(<ReadingShareDialog job={value} onClose={vi.fn()} />)
		await ready()
		fireEvent.change(screen.getByRole('textbox', { name: '文章标题' }), { target: { value: '编辑标题' } })
		fireEvent.change(screen.getByRole('textbox', { name: '文章正文' }), { target: { value: '修改第一段。\n\n第二段 <script>。' } })
		view.unmount()
		render(<ReadingShareDialog job={value} onClose={vi.fn()} />)
		await ready()
		expect((screen.getByRole('textbox', { name: '文章正文' }) as HTMLTextAreaElement).value).toBe('修改第一段。\n\n第二段 <script>。')
		fireEvent.click(screen.getByRole('button', { name: '保存到 3 个平台草稿' }))
		await screen.findByText('3 个平台已保存 · 成功的平台不会重复发送')
		expect(mocks.invoke).toHaveBeenCalledWith('share_save_drafts', expect.objectContaining({ article: { title: '编辑标题', text: '修改第一段。\n\n第二段 <script>。' } }))
		expect(value.readingDraft!.text).toBe(original)
	})
	it('opens a new editable version after saving while preserving the previous batch', async () => {
		render(<ReadingShareDialog job={job('editable-new-version')} onClose={vi.fn()} />)
		await ready()
		fireEvent.click(screen.getByRole('button', { name: '保存到 3 个平台草稿' }))
		await screen.findByText('3 个平台已保存 · 成功的平台不会重复发送')
		expect((screen.getByRole('textbox', { name: '文章正文' }) as HTMLTextAreaElement).readOnly).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: '编辑新版本' }))
		expect((screen.getByRole('textbox', { name: '文章正文' }) as HTMLTextAreaElement).readOnly).toBe(false)
		expect(screen.queryByText('已保存草稿')).toBeNull()
		fireEvent.change(screen.getByRole('textbox', { name: '文章正文' }), { target: { value: '新版本正文' } })
		fireEvent.click(screen.getByRole('button', { name: '保存到 3 个平台草稿' }))
		await screen.findByText('3 个平台已保存 · 成功的平台不会重复发送')
		expect(mocks.invoke).toHaveBeenLastCalledWith('share_save_drafts', expect.objectContaining({ article: { title: '视频标题', text: '新版本正文' } }))
	})
	it('blocks empty or oversized edited body before sending', async () => {
		render(<ReadingShareDialog job={job('editable-empty-body')} onClose={vi.fn()} />)
		await ready()
		fireEvent.change(screen.getByRole('textbox', { name: '文章正文' }), { target: { value: '  \n ' } })
		expect((screen.getByRole('button', { name: '保存到 3 个平台草稿' }) as HTMLButtonElement).disabled).toBe(true)
		fireEvent.change(screen.getByRole('textbox', { name: '文章正文' }), { target: { value: '文'.repeat(350000) } })
		expect(screen.getByRole('alert').textContent).toContain('正文超过 1 MB')
		expect((screen.getByRole('button', { name: '保存到 3 个平台草稿' }) as HTMLButtonElement).disabled).toBe(true)
		expect(mocks.invoke.mock.calls.some(([command]) => command === 'share_save_drafts')).toBe(false)
	})
})
