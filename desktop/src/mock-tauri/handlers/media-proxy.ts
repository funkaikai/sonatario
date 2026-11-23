// Browser demonstration only: configuration stays in memory and never changes network routing.
import { DEFAULT_MEDIA_PROXY, normalizeMediaProxyConfig, validateMediaProxyConfig, type MediaProxyConfig } from '~/lib/media-proxy'
import type { CommandHandlerMap } from '../types'

let settings: MediaProxyConfig = { ...DEFAULT_MEDIA_PROXY }

export function resetMediaProxyMock() {
	settings = { ...DEFAULT_MEDIA_PROXY }
}

function validShape(value: unknown): value is MediaProxyConfig {
	if (!value || typeof value !== 'object') return false
	const config = value as MediaProxyConfig
	return typeof config.enabled === 'boolean' && typeof config.protocol === 'string' && typeof config.host === 'string' && typeof config.port === 'string'
}

export const mediaProxyHandlers: CommandHandlerMap = {
	media_proxy_settings: () => ({ ...settings }),
	media_proxy_save: ({ config }) => {
		if (!validShape(config) || Object.keys(validateMediaProxyConfig(config)).length > 0) {
			throw { code: 'media_proxy_config', message: '请检查代理协议、IP 地址与端口。' }
		}
		settings = normalizeMediaProxyConfig(config)
		return { ...settings }
	},
}
