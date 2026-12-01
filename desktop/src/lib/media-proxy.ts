import { invoke } from '@tauri-apps/api/core'

export interface MediaProxyConfig {
	enabled: boolean
	protocol: 'http' | 'socks5'
	host: string
	port: string
}

export interface MediaProxyValidation {
	protocol?: string
	host?: string
	port?: string
}

export const DEFAULT_MEDIA_PROXY: Readonly<MediaProxyConfig> = {
	enabled: false,
	protocol: 'http',
	host: '',
	port: '',
}

function isIpv4(value: string) {
	const parts = value.split('.')
	return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
}

/** Accept IP literals only; browser URL parsers also accept abbreviated/numeric IPv4 aliases. */
export function isMediaProxyIp(value: string) {
	if (!value.includes(':')) return isIpv4(value)
	if (!/^[0-9a-fA-F:.]+$/.test(value)) return false
	const sides = value.split('::')
	if (sides.length > 2) return false
	const parts = sides.flatMap((side) => side ? side.split(':') : [])
	let words = 0
	for (let index = 0; index < parts.length; index++) {
		const part = parts[index]
		if (part.includes('.')) {
			if (index !== parts.length - 1 || !value.endsWith(part) || !isIpv4(part)) return false
			words += 2
		} else {
			if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return false
			words += 1
		}
	}
	return sides.length === 2 ? words < 8 : words === 8
}

export function normalizeMediaProxyConfig(config: MediaProxyConfig): MediaProxyConfig {
	return { enabled: config.enabled, protocol: config.protocol, host: config.host.trim(), port: config.port.trim() }
}

export function validateMediaProxyConfig(config: MediaProxyConfig): MediaProxyValidation {
	const { enabled, protocol, host, port } = normalizeMediaProxyConfig(config)
	const errors: MediaProxyValidation = {}
	if (protocol !== 'http' && protocol !== 'socks5') errors.protocol = '请选择 HTTP 或 SOCKS5。'
	if ((enabled || host !== '') && !isMediaProxyIp(host)) errors.host = '请输入有效的 IPv4 或 IPv6 地址，不包含协议、域名或账号。'
	if ((enabled || port !== '') && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) errors.port = '请输入 1–65535 之间的整数端口。'
	return errors
}

export function mediaProxySettings() {
	return invoke<MediaProxyConfig>('media_proxy_settings')
}

export function saveMediaProxy(config: MediaProxyConfig) {
	return invoke<MediaProxyConfig>('media_proxy_save', { config: normalizeMediaProxyConfig(config) })
}
