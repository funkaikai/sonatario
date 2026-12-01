// Browser demonstration only. Never persist a submitted key or send it to a provider.
import type { PrivateCodexApiSettings } from '~/lib/private-codex'
import type { CommandHandlerMap } from '../types'

let settings: PrivateCodexApiSettings = {
	available: true,
	executable: '/mock/vibe/codex',
	baseUrl: 'https://api.openai.com/v1',
	hasApiKey: false,
}

export const privateCodexHandlers: CommandHandlerMap = {
	private_codex_api_settings: () => ({ ...settings }),
	save_private_codex_api_settings: (args) => {
		const baseUrl = String(args.baseUrl ?? '').trim()
		const parsed = new URL(baseUrl)
		const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
		if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) || parsed.username || parsed.password || parsed.search || parsed.hash) {
			throw { code: 'invalid_base_url', message: '请填写有效的 Base URL。' }
		}
		const key = typeof args.apiKey === 'string' ? args.apiKey : ''
		if ((!key && !settings.hasApiKey) || key.length > 8192 || /\s/u.test(key)) {
			throw { code: 'invalid_api_key', message: '请填写有效的 API Key。' }
		}
		settings = { ...settings, baseUrl, hasApiKey: true }
		return { ...settings }
	},
}
