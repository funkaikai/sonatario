// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MEDIA_PROXY, mediaProxySettings, saveMediaProxy, type MediaProxyConfig } from '~/lib/media-proxy'
import { NetworkProxySection } from './network-proxy'

vi.mock('~/lib/media-proxy', async (original) => ({
	...await original<typeof import('~/lib/media-proxy')>(), mediaProxySettings: vi.fn(), saveMediaProxy: vi.fn(),
}))

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
	return { promise, resolve, reject }
}
function host() { return screen.getByLabelText('IP 地址') as HTMLInputElement }
function port() { return screen.getByLabelText('端口') as HTMLInputElement }
function save() { fireEvent.click(screen.getByRole('button', { name: '保存代理配置' })) }
async function ready() {
	const view = render(<NetworkProxySection />)
	await screen.findByRole('switch', { name: '使用网络代理' })
	return view
}
function fill(hostValue = '127.0.0.1', portValue = '1080') {
	fireEvent.change(host(), { target: { value: hostValue } })
	fireEvent.change(port(), { target: { value: portValue } })
}

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
	vi.mocked(mediaProxySettings).mockResolvedValue({ ...DEFAULT_MEDIA_PROXY })
	vi.mocked(saveMediaProxy).mockImplementation(async (config) => ({ ...config, host: config.host.trim(), port: config.port.trim() }))
	Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('network proxy settings', () => {
	it('starts disabled with empty fields and does not poll, test networks or save automatically', async () => {
		await ready()
		expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
		expect(host().value).toBe('')
		expect(port().value).toBe('')
		expect(screen.getByRole('status').textContent).toBe('已保存 · 直接连接')
		expect(screen.getByRole('button', { name: '保存代理配置' }).hasAttribute('disabled')).toBe(true)
		expect(screen.getByText(/不继承系统、环境变量或下载器/)).toBeTruthy()
		expect(screen.getByText(/云端识别、OSS\/TOS、CLI Agent/)).toBeTruthy()
		expect(screen.queryByRole('button', { name: /测试/ })).toBeNull()
		fireEvent.focus(window)
		expect(mediaProxySettings).toHaveBeenCalledOnce()
		expect(saveMediaProxy).not.toHaveBeenCalled()
	})
	it('reads saved configuration and requires explicit save before enabling a changed draft', async () => {
		await ready()
		fireEvent.click(screen.getByRole('switch'))
		fill(' 127.0.0.1 ', ' 1080 ')
		expect(screen.getByRole('status').textContent).toBe('有未保存的更改')
		expect(saveMediaProxy).not.toHaveBeenCalled()
		save()
		await screen.findByText('已保存 · 使用网络代理')
		expect(saveMediaProxy).toHaveBeenCalledExactlyOnceWith({ enabled: true, protocol: 'http', host: ' 127.0.0.1 ', port: ' 1080 ' })
		expect(host().value).toBe('127.0.0.1')
		expect(port().value).toBe('1080')
	})
	it('saves SOCKS5 with IPv6 and allows disabling without losing the address', async () => {
		vi.mocked(mediaProxySettings).mockResolvedValue({ enabled: true, protocol: 'http', host: '::1', port: '1080' })
		await ready()
		fireEvent.keyDown(screen.getByRole('combobox', { name: '协议' }), { key: 'Enter' })
		fireEvent.keyDown(await screen.findByRole('option', { name: 'SOCKS5' }), { key: 'Enter' })
		save()
		await waitFor(() => expect(saveMediaProxy).toHaveBeenCalledWith({ enabled: true, protocol: 'socks5', host: '::1', port: '1080' }))
		await screen.findByText('已保存 · 使用网络代理')
		fireEvent.click(screen.getByRole('switch'))
		save()
		await screen.findByText('已保存 · 直接连接')
		expect(host().value).toBe('::1')
		expect(port().value).toBe('1080')
		fill('', '')
		save()
		await waitFor(() => expect(saveMediaProxy).toHaveBeenLastCalledWith({ enabled: false, protocol: 'socks5', host: '', port: '' }))
	})
	it('validates fields before IPC and never treats invalid values as direct mode', async () => {
		await ready()
		fireEvent.click(screen.getByRole('switch'))
		fill('http://localhost', '70000')
		save()
		expect(await screen.findByText(/请输入有效的 IPv4 或 IPv6/)).toBeTruthy()
		expect(host().getAttribute('aria-invalid')).toBe('true')
		expect(port().getAttribute('aria-invalid')).toBe('true')
		expect(saveMediaProxy).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('switch'))
		save()
		expect(saveMediaProxy).not.toHaveBeenCalled()
	})
	it('uses fixed read errors with an explicit retry and does not expose native text', async () => {
		vi.mocked(mediaProxySettings).mockRejectedValueOnce(new Error('secret-key /private/config'))
		render(<NetworkProxySection />)
		expect((await screen.findByRole('alert')).textContent).toBe('无法读取代理配置，请重试。')
		expect(screen.queryByText(/secret-key/)).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
		await screen.findByRole('switch')
		expect(mediaProxySettings).toHaveBeenCalledTimes(2)
		expect(screen.queryByRole('alert')).toBeNull()
	})
	it('retains a failed draft and prevents duplicate submissions while saving', async () => {
		const pending = deferred<MediaProxyConfig>()
		vi.mocked(saveMediaProxy).mockReturnValueOnce(pending.promise)
		await ready()
		fireEvent.click(screen.getByRole('switch'))
		fill()
		save(); save()
		expect(host().disabled).toBe(true)
		expect(saveMediaProxy).toHaveBeenCalledOnce()
		await act(async () => pending.reject(new Error('secret-native-data')))
		expect((await screen.findByRole('alert')).textContent).toBe('代理配置未能保存，请检查填写内容后重试。')
		expect(host().value).toBe('127.0.0.1')
		expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
		expect(screen.getByRole('status').textContent).toBe('有未保存的更改')
		save()
		await screen.findByText('已保存 · 使用网络代理')
		expect(saveMediaProxy).toHaveBeenCalledTimes(2)
	})
	it.each(['read', 'save'] as const)('ignores a late %s result after unmounting', async (operation) => {
		const pending = deferred<MediaProxyConfig>()
		if (operation === 'read') vi.mocked(mediaProxySettings).mockReturnValueOnce(pending.promise)
		else vi.mocked(saveMediaProxy).mockReturnValueOnce(pending.promise)
		const view = render(<NetworkProxySection />)
		if (operation === 'save') {
			await screen.findByRole('switch')
			fireEvent.click(screen.getByRole('switch'))
			fill()
			save()
		}
		view.unmount()
		await act(async () => pending.resolve({ enabled: true, protocol: 'http', host: '10.0.0.1', port: '8080' }))
		await ready()
		expect(host().value).toBe('')
		expect(port().value).toBe('')
		expect(screen.getByRole('status').textContent).toBe('已保存 · 直接连接')
	})
})
