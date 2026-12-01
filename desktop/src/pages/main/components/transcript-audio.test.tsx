// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from '../hooks/transcribe-queue-types'
import { PLAYER_SEEK_EVENT, PLAYER_TIME_EVENT, PLAYER_TOGGLE_EVENT, type PlayerTimeDetail } from './player-bar'
import TranscriptAudio from './transcript-audio'

vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (path: string) => `asset:${path}` }))
vi.mock('~/lib/config-store', () => ({ usePersisted: () => [1.5, vi.fn()] }))
vi.mock('./player-bar', () => ({
	PLAYER_SEEK_EVENT: 'vibe:player-seek', PLAYER_TIME_EVENT: 'vibe:player-time', PLAYER_TOGGLE_EVENT: 'vibe:player-toggle',
}))

class FakeAudio extends EventTarget {
	static instances: FakeAudio[] = []
	preload = ''
	currentTime = 0
	duration = Number.NaN
	readyState = 0
	paused = true
	playbackRate = 1
	preservesPitch = false
	play = vi.fn(() => {
		this.paused = false
		this.dispatchEvent(new Event('play'))
		return Promise.resolve()
	})
	pause = vi.fn(() => {
		this.paused = true
		this.dispatchEvent(new Event('pause'))
	})
	constructor(public src: string) {
		super()
		FakeAudio.instances.push(this)
	}
	metadata(duration = 120) {
		this.readyState = 1
		this.duration = duration
		this.dispatchEvent(new Event('loadedmetadata'))
	}
}

const job = (id = 'first', path = '/first.wav'): Job => ({ id, path, name: id, status: 'done', progress: 100, segments: [] })
const seek = (seconds: unknown) => window.dispatchEvent(new CustomEvent(PLAYER_SEEK_EVENT, { detail: { seconds } }))
const toggle = () => window.dispatchEvent(new CustomEvent(PLAYER_TOGGLE_EVENT))
let updates: PlayerTimeDetail[]
const onTime = (event: Event) => updates.push((event as CustomEvent<PlayerTimeDetail>).detail)

beforeEach(() => {
	FakeAudio.instances = []
	updates = []
	vi.stubGlobal('Audio', FakeAudio)
	window.addEventListener(PLAYER_TIME_EVENT, onTime)
})
afterEach(() => {
	cleanup()
	window.removeEventListener(PLAYER_TIME_EVENT, onTime)
	vi.unstubAllGlobals()
})

describe('hidden transcript audio controller', () => {
	it('renders no player and does not preload or start audio; retains the playback preference', () => {
		const { container } = render(<TranscriptAudio job={job()} />)
		const audio = FakeAudio.instances[0]
		expect(container.childElementCount).toBe(0)
		expect(audio.src).toBe('asset:/first.wav')
		expect(audio.preload).toBe('none')
		expect(audio.play).not.toHaveBeenCalled()
		expect(audio.playbackRate).toBe(1.5)
		expect(audio.preservesPitch).toBe(true)
		expect(updates[updates.length - 1]).toEqual({ seconds: 0, playing: false })
	})

	it('starts on the first timestamp click and applies the latest requested position after metadata', () => {
		render(<TranscriptAudio job={job()} />)
		const audio = FakeAudio.instances[0]
		act(() => { seek(18); seek(42) })
		expect(audio.play).toHaveBeenCalledOnce()
		expect(audio.currentTime).toBe(0)
		act(() => audio.metadata())
		expect(audio.currentTime).toBe(42)
		expect(updates[updates.length - 1]).toEqual({ seconds: 42, playing: true })
		act(() => { audio.currentTime = 43; audio.dispatchEvent(new Event('timeupdate')) })
		expect(updates[updates.length - 1]).toEqual({ seconds: 43, playing: true })
	})

	it('supports timestamp seeks while playing and clamps positions to the known duration', () => {
		render(<TranscriptAudio job={job()} />)
		const audio = FakeAudio.instances[0]
		act(() => { audio.metadata(60); seek(12) })
		expect(audio.currentTime).toBe(12)
		act(() => seek(100))
		expect(audio.currentTime).toBe(60)
		act(() => seek(-8))
		expect(audio.currentTime).toBe(0)
		expect(audio.play).toHaveBeenCalledOnce()
	})

	it('retries a timestamp when the seekable range arrives after metadata', () => {
		render(<TranscriptAudio job={job()} />)
		const audio = FakeAudio.instances[0]
		let position = 0
		let seekable = false
		Object.defineProperty(audio, 'currentTime', {
			get: () => position,
			set: (value: number) => { if (!seekable) throw new Error('no seekable range'); position = value },
		})
		act(() => { audio.metadata(); seek(28) })
		expect(audio.play).toHaveBeenCalledOnce()
		expect(position).toBe(0)
		act(() => { seekable = true; audio.dispatchEvent(new Event('canplay')) })
		expect(position).toBe(28)
		expect(updates[updates.length - 1]).toEqual({ seconds: 28, playing: true })
	})

	it('toggles playback and keeps a deferred timestamp paused after the user stops loading playback', () => {
		render(<TranscriptAudio job={job()} />)
		const audio = FakeAudio.instances[0]
		act(() => seek(20))
		act(() => toggle())
		expect(audio.pause).toHaveBeenCalledOnce()
		act(() => audio.metadata())
		expect(audio.currentTime).toBe(20)
		expect(updates[updates.length - 1]).toEqual({ seconds: 20, playing: false })
		act(() => toggle())
		expect(audio.play).toHaveBeenCalledTimes(2)
		expect(updates[updates.length - 1]).toEqual({ seconds: 20, playing: true })
	})

	it.each([Number.NaN, Number.POSITIVE_INFINITY, undefined, '12'])('ignores invalid timestamp %s', (seconds) => {
		render(<TranscriptAudio job={job()} />)
		act(() => seek(seconds))
		expect(FakeAudio.instances[0].play).not.toHaveBeenCalled()
		expect(FakeAudio.instances[0].currentTime).toBe(0)
	})

	it('pauses and releases the old source on task/path changes, and ignores its later events', () => {
		const { rerender, unmount } = render(<TranscriptAudio job={job()} />)
		const first = FakeAudio.instances[0]
		act(() => { first.metadata(); seek(15) })
		rerender(<TranscriptAudio job={job('second', '/second.wav')} />)
		const second = FakeAudio.instances[1]
		expect(first.pause).toHaveBeenCalledOnce()
		expect(first.src).toBe('')
		expect(second.preload).toBe('none')
		expect(second.playbackRate).toBe(1.5)
		const count = updates.length
		act(() => { first.currentTime = 99; first.dispatchEvent(new Event('timeupdate')); first.metadata() })
		expect(updates).toHaveLength(count)
		act(() => { second.metadata(); seek(7) })
		expect(first.play).toHaveBeenCalledOnce()
		expect(second.currentTime).toBe(7)
		unmount()
		expect(second.pause).toHaveBeenCalledOnce()
		expect(second.src).toBe('')
		act(() => { seek(10); toggle() })
		expect(second.play).toHaveBeenCalledOnce()
		expect(updates[updates.length - 1]).toEqual({ seconds: 0, playing: false })
	})

	it('also replaces playback when a different task references the same media path', () => {
		const { rerender } = render(<TranscriptAudio job={job()} />)
		const audio = FakeAudio.instances[0]
		act(() => toggle())
		rerender(<TranscriptAudio job={job('second', '/first.wav')} />)
		expect(audio.pause).toHaveBeenCalledOnce()
		expect(FakeAudio.instances).toHaveLength(2)
		expect(FakeAudio.instances[1].play).not.toHaveBeenCalled()
	})

	it('resets the spoken highlight at the end and safely handles media errors', () => {
		render(<TranscriptAudio job={job()} />)
		const audio = FakeAudio.instances[0]
		act(() => { audio.metadata(); seek(35); audio.dispatchEvent(new Event('ended')) })
		expect(audio.currentTime).toBe(0)
		expect(updates[updates.length - 1]).toEqual({ seconds: 0, playing: false })
		act(() => { toggle(); audio.dispatchEvent(new Event('error')) })
		expect(audio.pause).toHaveBeenCalled()
		expect(updates[updates.length - 1]).toEqual({ seconds: 0, playing: false })
	})

	it('reports stopped playback on a rejected play request and ignores a late rejection from the old source', async () => {
		const { rerender } = render(<TranscriptAudio job={job()} />)
		const audio = FakeAudio.instances[0]
		audio.play.mockRejectedValueOnce(new Error('autoplay rejected'))
		await act(async () => toggle())
		expect(updates[updates.length - 1]).toEqual({ seconds: 0, playing: false })
		let reject!: (reason: unknown) => void
		audio.play.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
		act(() => toggle())
		rerender(<TranscriptAudio job={job('second', '/second.wav')} />)
		const next = FakeAudio.instances[1]
		act(() => toggle())
		const count = updates.length
		await act(async () => reject(new Error('late rejection')))
		expect(next.paused).toBe(false)
		expect(updates).toHaveLength(count)
	})
})
