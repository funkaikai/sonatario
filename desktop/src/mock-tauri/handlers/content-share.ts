// Browser demo only. No browser extension is contacted and no article is uploaded.
import type { CommandHandlerMap } from '../types'

let hasToken = false
const status = () => ({ serverUrl: 'ws://127.0.0.1:19527/browser-demo', hasToken, connected: false })
export const contentShareHandlers: CommandHandlerMap = {
	share_connection_status: status,
	share_connection_save: ({ token }) => {
		if (typeof token !== 'string' || token.trim().length > 8192) throw { code: 'share_token' }
		if (token.trim()) hasToken = true
		return status()
	},
	share_csdn_auth: () => { throw { code: 'share_not_connected' } },
	share_save_csdn_draft: () => { throw { code: 'share_not_connected' } },
	share_platform_auth: () => { throw { code: 'share_not_connected' } },
	share_save_drafts: () => { throw { code: 'share_not_connected' } },
}
