// Shared by the AudioWorklet and synthetic-audio tests. A windowed-sinc FIR
// removes frequencies above the 16 kHz output's Nyquist limit before sampling.
export class PcmEncoder {
	constructor(inputRate, onFrame) {
		if (!Number.isFinite(inputRate) || inputRate < 16000 || inputRate > 192000) throw new Error('Unsupported audio sample rate')
		this.rate = inputRate
		this.onFrame = onFrame
		this.ring = new Float32Array(128)
		this.frames = 0
		this.output = 0
		this.frame = new Int16Array(1600)
		this.used = 0
		this.coefficients = new Map()
		this.finished = false
		this.maxFrames = Math.floor(inputRate * 3600)
	}
	kernel(fraction) {
		const phase = Math.round(fraction * 256)
		if (this.coefficients.has(phase)) return this.coefficients.get(phase)
		const coeffs = new Float64Array(64)
		const cutoff = 0.9 * 16000 / this.rate
		let sum = 0
		for (let tap = 0; tap < 64; tap++) {
			const distance = tap - 31 - phase / 256
			const sinc = distance === 0 ? cutoff : Math.sin(Math.PI * cutoff * distance) / (Math.PI * distance)
			const window = 0.5 + 0.5 * Math.cos(Math.PI * distance / 33)
			coeffs[tap] = sinc * window
			sum += coeffs[tap]
		}
		for (let tap = 0; tap < 64; tap++) coeffs[tap] /= sum
		this.coefficients.set(phase, coeffs)
		return coeffs
	}
	encodeUntil(limit, available) {
		while (this.output < limit) {
			const position = this.output * this.rate / 16000
			const center = Math.floor(position)
			if (center + 32 >= available) break
			const coeffs = this.kernel(position - center)
			let value = 0
			for (let tap = 0; tap < 64; tap++) {
				const index = center + tap - 31
				if (index >= 0 && index < this.frames) value += this.ring[index % 128] * coeffs[tap]
			}
			value = Math.max(-1, Math.min(1, value))
			this.frame[this.used++] = Math.round(value < 0 ? value * 32768 : value * 32767)
			this.output++
			if (this.used === this.frame.length) this.emit()
		}
	}
	push(channels) {
		if (this.finished || !channels.length) return
		const length = channels[0].length
		for (let i = 0; i < length; i++) {
			if (this.frames >= this.maxFrames) { this.finish(); break }
			let sample = 0
			for (const channel of channels) sample += Number.isFinite(channel[i]) ? channel[i] : 0
			this.ring[this.frames % 128] = sample / channels.length
			this.frames++
			this.encodeUntil(Math.floor(this.frames * 16000 / this.rate), this.frames)
		}
	}
	emit() {
		if (!this.used) return
		const buffer = new ArrayBuffer(this.used * 2)
		const view = new DataView(buffer)
		for (let i = 0; i < this.used; i++) view.setInt16(i * 2, this.frame[i], true)
		this.used = 0
		this.onFrame(buffer)
	}
	finish() {
		if (this.finished) return
		this.finished = true
		// The FIR requires future samples; zero-padding drains the original tail
		// while retaining exactly the original duration, including a short frame.
		this.encodeUntil(Math.floor(this.frames * 16000 / this.rate), this.frames + 65)
		this.emit()
	}
}

if (typeof registerProcessor === 'function') {
	class PhonePcmProcessor extends AudioWorkletProcessor {
		constructor() {
			super()
			this.active = false
			this.pending = 0
			this.failed = false
			this.encoder = new PcmEncoder(sampleRate, (buffer) => {
				if (this.failed) return
				// MessagePort is not a backpressure stream. Bound in-flight frames
				// as well as the main thread's PCM stream (20 x 100 ms).
				if (++this.pending > 20) {
					this.failed = true
					this.active = false
					this.port.postMessage({ type: 'error', message: '手机处理音频过慢，录音已停止' })
					return
				}
				this.port.postMessage({ type: 'pcm', buffer }, [buffer])
			})
			this.port.onmessage = ({ data }) => {
				if (data.type === 'start' && !this.failed) this.active = true
				if (data.type === 'ack') this.pending = Math.max(0, this.pending - 1)
				if (data.type === 'stop') {
					this.active = false
					this.encoder.finish()
					this.port.postMessage({ type: 'stopped' })
				}
			}
		}
		process(inputs) {
			if (this.active && inputs[0]?.length) {
				this.encoder.push(inputs[0])
				if (this.encoder.finished) {
					this.active = false
					this.port.postMessage({ type: 'limit' })
				}
			}
			return true
		}
	}
	registerProcessor('vibe-phone-pcm', PhonePcmProcessor)
}
