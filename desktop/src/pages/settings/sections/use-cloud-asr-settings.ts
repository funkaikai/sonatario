import { useEffect, useRef, useState } from 'react'
import {
	getCloudAsrSettings, saveCloudAsrProvider, saveCloudAsrStorage,
	type CloudProviderUpdate, type CloudSettingsView, type CloudStorageUpdate,
} from '~/lib/cloud-asr'

/** Each settings page reads once; only explicit actions refresh or save credentials. */
export function useCloudAsrSettings() {
	const [settings, setSettings] = useState<CloudSettingsView | null>(null)
	const [busy, setBusy] = useState(true)
	const [error, setError] = useState('')
	const active = useRef(false)
	const pending = useRef(false)
	const revision = useRef(0)

	async function run(operation: () => Promise<CloudSettingsView>, message: string) {
		if (!active.current || pending.current) return false
		pending.current = true
		const current = ++revision.current
		setBusy(true); setError('')
		try {
			const next = await operation()
			if (!active.current || current !== revision.current) return false
			setSettings(next)
			return true
		} catch {
			// Native errors may contain credentials or signed URLs; expose fixed guidance only.
			if (active.current && current === revision.current) setError(message)
			return false
		} finally {
			if (active.current && current === revision.current) { pending.current = false; setBusy(false) }
		}
	}
	const refresh = () => run(getCloudAsrSettings, '无法读取云转录配置，请重新检查后重试。')
	useEffect(() => {
		active.current = true
		void refresh()
		return () => { active.current = false; pending.current = false; revision.current += 1 }
	}, [])
	const saveProvider = (update: CloudProviderUpdate) => run(() => saveCloudAsrProvider(update), '保存服务配置失败，请核对模型、地域和凭据后重试。')
	const saveStorage = (update: CloudStorageUpdate) => run(() => saveCloudAsrStorage(update), '保存存储配置失败，请核对官方 Endpoint、桶名和访问凭据后重试。')
	return { settings, busy, error, refresh, saveProvider, saveStorage }
}
