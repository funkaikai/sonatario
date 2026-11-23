import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MEDIA_PROXY, isMediaProxyIp, mediaProxySettings, normalizeMediaProxyConfig, saveMediaProxy, validateMediaProxyConfig } from './media-proxy'

const native = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }))
beforeEach(() => vi.resetAllMocks())

describe('media proxy configuration', () => {
	it('defaults to direct connection without prefilled address or port', () => {
		expect(DEFAULT_MEDIA_PROXY).toEqual({ enabled: false, protocol: 'http', host: '', port: '' })
		expect(validateMediaProxyConfig({ ...DEFAULT_MEDIA_PROXY })).toEqual({})
	})
	it.each(['127.0.0.1', '0.0.0.0', '255.255.255.255', '::1', '::', '2001:db8::a', '2001:db8:0:0:0:0:0:1', '::ffff:192.0.2.1', '1:2:3:4:5:6:192.0.2.1'])('accepts an IP literal %s', (host) => {
		expect(isMediaProxyIp(host)).toBe(true)
		expect(validateMediaProxyConfig({ enabled: true, protocol: 'http', host, port: '1' })).toEqual({})
	})
	it.each(['', 'localhost', 'proxy.example', '127.1', '2130706433', '0177.0.0.1', '0x7f.0.0.1', '256.0.0.1', '1.2.3.4.', 'http://127.0.0.1', 'user:pass@127.0.0.1', '127.0.0.1:7890', '[::1]', 'fe80::1%en0', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7:8::', '1:::2', '192.0.2.1::', '::ffff:192.0.2.01', '::1/path', '::1?x=y'])('rejects a malformed IP or URL %s', (host) => {
		expect(isMediaProxyIp(host)).toBe(false)
		expect(validateMediaProxyConfig({ enabled: true, protocol: 'http', host, port: '1' }).host).toBeTruthy()
	})
	it.each(['0', '65536', '-1', '+1', '1.5', '0xff', '1e2', '80/path', ''])('rejects an invalid enabled port %s', (port) => {
		expect(validateMediaProxyConfig({ enabled: true, protocol: 'socks5', host: '::1', port }).port).toBeTruthy()
	})
	it('validates retained disabled fields individually and allows them to be cleared', () => {
		expect(validateMediaProxyConfig({ ...DEFAULT_MEDIA_PROXY, host: '::1' })).toEqual({})
		expect(validateMediaProxyConfig({ ...DEFAULT_MEDIA_PROXY, port: '65535' })).toEqual({})
		expect(validateMediaProxyConfig({ ...DEFAULT_MEDIA_PROXY, host: 'domain.example' }).host).toBeTruthy()
		expect(validateMediaProxyConfig({ ...DEFAULT_MEDIA_PROXY, port: 'invalid' }).port).toBeTruthy()
		expect(validateMediaProxyConfig({ ...DEFAULT_MEDIA_PROXY, protocol: 'https' as 'http' }).protocol).toBeTruthy()
	})
	it('uses only local IPC, trims submitted configuration and does not mutate the draft', async () => {
		const config = { enabled: true, protocol: 'socks5' as const, host: ' ::1 ', port: ' 1080 ' }
		const normalized = { ...config, host: '::1', port: '1080' }
		native.invoke.mockResolvedValue(normalized)
		await mediaProxySettings()
		expect(native.invoke).toHaveBeenNthCalledWith(1, 'media_proxy_settings')
		await saveMediaProxy(config)
		expect(native.invoke).toHaveBeenNthCalledWith(2, 'media_proxy_save', { config: normalized })
		expect(normalizeMediaProxyConfig(config)).toEqual(normalized)
		expect(config.host).toBe(' ::1 ')
	})
})
