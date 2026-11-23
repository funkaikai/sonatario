import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { PcmEncoder } from '../public/pcm-worklet.js'

function encode(rate, samples, block = 128) {
	const frames = []
	const encoder = new PcmEncoder(rate, (frame) => frames.push(new Uint8Array(frame)))
	for (let offset = 0; offset < samples.length; offset += block) encoder.push([samples.subarray(offset, offset + block)])
	encoder.finish()
	encoder.finish()
	return { frames, values: frames.flatMap((frame) => {
		const view = new DataView(frame.buffer)
		return Array.from({ length: frame.length / 2 }, (_, i) => view.getInt16(i * 2, true))
	}) }
}

for (const rate of [16000, 44100, 48000, 96000]) {
	test(`resamples ${rate} Hz to exact 16kHz mono PCM16LE including tail`, () => {
		const samples = Float32Array.from({ length: Math.floor(rate * 0.213) }, (_, i) => 0.5 * Math.sin(i * 2 * Math.PI * 440 / rate))
		const result = encode(rate, samples)
		assert.equal(result.values.length, Math.floor(samples.length * 16000 / rate))
		assert.ok(result.frames.every((frame) => frame.length <= 3200 && frame.length % 2 === 0))
		assert.equal(result.frames.at(-1).length, (result.values.length % 1600) * 2)
		const other = encode(rate, samples, 997)
		assert.deepEqual(result.values, other.values, 'audio block boundaries must not change PCM')
		assert.ok(Math.abs(result.values.at(-1)) > 100, 'final partial frame contains the tail')
	})
}

test('anti-alias filter rejects frequencies above the output Nyquist limit', () => {
	const rms = (hz) => {
		const values = encode(48000, Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * 2 * Math.PI * hz / 48000))).values.slice(100, -100)
		return Math.sqrt(values.reduce((sum, sample) => sum + sample * sample, 0) / values.length)
	}
	assert.ok(rms(10000) < rms(1000) * 0.03)
})

test('mixes channels without NaNs or integer wraparound', () => {
	const frames = []
	const encoder = new PcmEncoder(16000, (frame) => frames.push(new DataView(frame)))
	encoder.push([new Float32Array(1600).fill(10), new Float32Array(1600).fill(NaN)])
	encoder.finish()
	assert.equal(frames[0].getInt16(800, true), 32767)
	assert.throws(() => new PcmEncoder(8000, () => {}))
})

test('worklet waits for accepted/start, flushes stop, and bounds MessagePort backlog', async () => {
	let Processor
	const messages = []
	const context = {
		Float32Array, Float64Array, Int16Array, DataView, ArrayBuffer, Map, Math, Number,
		sampleRate: 48000,
		AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (data) => messages.push(data), onmessage: null } } },
		registerProcessor: (_name, implementation) => { Processor = implementation },
	}
	const source = (await readFile(new URL('../public/pcm-worklet.js', import.meta.url), 'utf8')).replace('export class', 'class')
	vm.runInNewContext(source, context)
	const processor = new Processor()
	const input = [[new Float32Array(4800).fill(0.25)]]
	processor.process(input)
	assert.equal(messages.length, 0)
	processor.port.onmessage({ data: { type: 'start' } })
	processor.process(input)
	processor.port.onmessage({ data: { type: 'stop' } })
	assert.equal(messages.at(-1).type, 'stopped')
	assert.equal(messages.filter((message) => message.type === 'pcm').reduce((sum, message) => sum + message.buffer.byteLength, 0), 3200)
	const stalled = new Processor()
	stalled.port.onmessage({ data: { type: 'start' } })
	for (let i = 0; i < 30; i++) stalled.process(input)
	assert.equal(messages.filter((message) => message.type === 'error').length, 1)
	assert.equal(stalled.active, false)
})
