import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaProxyConfig } from '~/lib/media-proxy'
import { mediaProxyHandlers, resetMediaProxyMock } from './media-proxy'

beforeEach(() => resetMediaProxyMock())
afterEach(() => vi.unstubAllGlobals())

describe('media proxy browser demonstration', () => {
	it('returns copies and never changes actual network settings', async () => {
		const fetch = vi.fn(() => { throw new Error('must not send requests') })
		vi.stubGlobal('fetch', fetch)
		const initial = await mediaProxyHandlers.media_proxy_settings({}) as MediaProxyConfig
		expect(initial).toEqual({ enabled: false, protocol: 'http', host: '', port: '' })
		initial.enabled = true
		expect((await mediaProxyHandlers.media_proxy_settings({}) as MediaProxyConfig).enabled).toBe(false)
		const config: MediaProxyConfig = { enabled: true, protocol: 'socks5', host: ' ::1 ', port: ' 1080 ' }
		const result = await mediaProxyHandlers.media_proxy_save({ config }) as MediaProxyConfig
		expect(result).toEqual({ ...config, host: '::1', port: '1080' })
		config.host = '1.1.1.1'
		result.host = '2.2.2.2'
		expect((await mediaProxyHandlers.media_proxy_settings({}) as MediaProxyConfig).host).toBe('::1')
		expect(fetch).not.toHaveBeenCalled()
	})
	it.each([undefined, {}, { enabled: 'false', protocol: 'http', host: '', port: '' }, { enabled: false, protocol: 'unknown', host: '', port: '' }, { enabled: true, protocol: 'http', host: '127.1', port: '1080' }, { enabled: false, protocol: 'http', host: '', port: '0' }])('rejects malformed updates %j without changing saved settings', async (config) => {
		await expect(async () => mediaProxyHandlers.media_proxy_save({ config })).rejects.toEqual({ code: 'media_proxy_config', message: '请检查代理协议、IP 地址与端口。' })
		expect(await mediaProxyHandlers.media_proxy_settings({})).toEqual({ enabled: false, protocol: 'http', host: '', port: '' })
	})
})
