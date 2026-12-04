import { useEffect } from 'react'
import { toast } from 'sonner'
import { openSettingsSection } from '~/lib/app'
import { useCloudNotesSettings } from '~/lib/cloud-notes'

const DISMISSED_KEY = 'sonatario:cloud-notes-onboarding-dismissed'
const TOAST_ID = 'cloud-notes-onboarding'
let dismissedThisSession = false

function dismissed() {
	try { return dismissedThisSession || window.localStorage.getItem(DISMISSED_KEY) === '1' }
	catch { return dismissedThisSession }
}

function dismiss() {
	dismissedThisSession = true
	try { window.localStorage.setItem(DISMISSED_KEY, '1') }
	catch { /* Keep the choice for this session if WebView storage is unavailable. */ }
}

export function CloudNotesOnboarding() {
	const settings = useCloudNotesSettings()
	const shouldOffer = settings?.configured === false && settings.cliAvailable !== false
	useEffect(() => {
		if (!shouldOffer || dismissed()) return
		let active = true
		const timer = window.setTimeout(() => {
			if (dismissed()) return
			toast.info('把转录保存到飞书', {
				id: TOAST_ID,
				duration: Infinity,
				closeButton: false,
				onDismiss: () => { if (active) dismiss() },
				description: '授权后，Sonatario 会将新转录归档到你的飞书知识库。',
				action: { label: '配置飞书', onClick: () => { dismiss(); openSettingsSection('cloud-notes') } },
				cancel: { label: '跳过', onClick: dismiss },
			})
		}, 0)
		return () => {
			active = false
			window.clearTimeout(timer)
			toast.dismiss(TOAST_ID)
		}
	}, [shouldOffer])
	return null
}
