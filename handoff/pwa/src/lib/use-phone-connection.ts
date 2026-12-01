import { useCallback, useEffect, useRef, useState } from 'react'
import { clearPeer, fetchCapabilities, LANG_KEY, loadPeer, parsePairingHash, savePeer, type Capabilities, type HandoffError, type Peer } from './handoff'

/** Pairing is shared by live and legacy sessions; it never initiates cloud work. */
export function usePhoneConnection() {
	const [peer, setPeer] = useState<Peer | null>(null)
	const [capabilities, setCapabilities] = useState<Capabilities | null>(null)
	const [error, setError] = useState<HandoffError | null>(null)
	const [loading, setLoading] = useState(false)
	const [lang, setLang] = useState('')
	const generation = useRef(0)
	const refresh = useCallback(async (target: Peer) => {
		const current = ++generation.current
		setLoading(true)
		setError(null)
		const result = await fetchCapabilities(target).catch((): HandoffError => ({
			type: 'error', code: 'transport', message: '无法连接电脑，请检查网络后重新检查。',
		}))
		if (generation.current !== current) return
		setLoading(false)
		if (result.type === 'error') { setCapabilities(null); setError(result) }
		else {
			setCapabilities(result)
			setPeer(loadPeer())
			setLang((value) => value && !result.languages.includes(value) ? '' : value)
		}
	}, [])
	useEffect(() => {
		const adopt = () => {
			const scanned = parsePairingHash(location.hash)
			if (scanned) {
				savePeer(scanned)
				history.replaceState(null, '', location.pathname + location.search)
			}
			const selected = scanned ?? loadPeer()
			setPeer(selected)
			setCapabilities(null)
			if (selected) void refresh(selected)
		}
		adopt()
		try { setLang(localStorage.getItem(LANG_KEY) ?? '') } catch { /* private mode */ }
		window.addEventListener('hashchange', adopt)
		return () => { generation.current++; window.removeEventListener('hashchange', adopt) }
	}, [refresh])
	const onLangChange = (value: string) => {
		setLang(value)
		try { localStorage.setItem(LANG_KEY, value) } catch { /* private mode */ }
	}
	const unpair = () => {
		generation.current++
		clearPeer()
		setPeer(null)
		setCapabilities(null)
		setLoading(false)
	}
	return { peer, capabilities, error, loading, lang, onLangChange, refresh, unpair }
}
