import { convertFileSrc } from '@tauri-apps/api/core'
import { useEffect, useRef } from 'react'
import { usePlaybackRate } from '~/lib/playback-rate'
import type { Job } from '../hooks/transcribe-queue-types'
import { PLAYER_SEEK_EVENT, PLAYER_TIME_EVENT, PLAYER_TOGGLE_EVENT, type PlayerTimeDetail } from './player-bar'

function broadcast(seconds: number, playing: boolean) {
	window.dispatchEvent(new CustomEvent<PlayerTimeDetail>(PLAYER_TIME_EVENT, { detail: { seconds, playing } }))
}

/** Keeps timestamp playback available without displaying or preloading a bottom player. */
export default function TranscriptAudio({ job }: { job: Job }) {
	const audioRef = useRef<HTMLAudioElement | null>(null)

	useEffect(() => {
		broadcast(0, false)
		let audio: HTMLAudioElement
		try {
			audio = new Audio(convertFileSrc(job.path))
			audio.preload = 'none'
		} catch {
			return
		}
		audioRef.current = audio
		let active = true
		let pendingSeek: number | null = null
		let wantsPlayback = false
		let playAttempt = 0
		const seconds = () => Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0
		const publish = () => { if (active) broadcast(seconds(), wantsPlayback && !audio.paused) }

		const failPlayback = () => {
			wantsPlayback = false
			publish()
		}
		const play = () => {
			wantsPlayback = true
			const attempt = ++playAttempt
			try {
				void audio.play().catch(() => {
					if (active && attempt === playAttempt) failPlayback()
				})
			} catch {
				if (active && attempt === playAttempt) failPlayback()
			}
		}
		const pause = () => {
			wantsPlayback = false
			playAttempt += 1
			try { audio.pause() } catch { /* Unavailable media must not interrupt the reader. */ }
			publish()
		}
		const applyPendingSeek = () => {
			if (!active || pendingSeek === null || audio.readyState === 0) return
			const limit = Number.isFinite(audio.duration) && audio.duration >= 0 ? audio.duration : Number.POSITIVE_INFINITY
			try {
				audio.currentTime = Math.min(pendingSeek, limit)
				pendingSeek = null
				publish()
			} catch {
				// A seek can become available only after metadata or the seekable range arrives.
			}
		}
		const onSeek = (event: Event) => {
			const target = (event as CustomEvent<{ seconds?: number }>).detail?.seconds
			if (!active || typeof target !== 'number' || !Number.isFinite(target)) return
			pendingSeek = Math.max(0, target)
			applyPendingSeek()
			// Call play during the original user gesture, then apply a deferred seek on metadata.
			if (audio.paused || !wantsPlayback) play()
		}
		const onToggle = () => {
			if (!active) return
			if (wantsPlayback || !audio.paused) pause()
			else play()
		}
		const onPlay = () => {
			if (!active) return
			if (!wantsPlayback) {
				pause()
				return
			}
			publish()
		}
		const onPause = () => {
			if (!active) return
			wantsPlayback = false
			publish()
		}
		const onEnded = () => {
			if (!active) return
			wantsPlayback = false
			pendingSeek = null
			playAttempt += 1
			try { audio.currentTime = 0 } catch { /* Playback may have lost its seekable range. */ }
			broadcast(0, false)
		}
		const onError = () => {
			pendingSeek = null
			pause()
		}
		const events: Array<[string, EventListener]> = [
			['timeupdate', publish], ['play', onPlay], ['pause', onPause], ['ended', onEnded], ['error', onError],
			['loadedmetadata', applyPendingSeek], ['canplay', applyPendingSeek], ['durationchange', applyPendingSeek],
		]
		for (const [name, handler] of events) audio.addEventListener(name, handler)
		window.addEventListener(PLAYER_SEEK_EVENT, onSeek)
		window.addEventListener(PLAYER_TOGGLE_EVENT, onToggle)

		return () => {
			active = false
			wantsPlayback = false
			playAttempt += 1
			for (const [name, handler] of events) audio.removeEventListener(name, handler)
			window.removeEventListener(PLAYER_SEEK_EVENT, onSeek)
			window.removeEventListener(PLAYER_TOGGLE_EVENT, onToggle)
			try { audio.pause(); audio.src = '' } catch { /* Release best-effort after media errors. */ }
			if (audioRef.current === audio) audioRef.current = null
			broadcast(0, false)
		}
	}, [job.id, job.path])

	usePlaybackRate(audioRef, `${job.id}:${job.path}`)
	return null
}
