import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = (await readFile(new URL('../src/lib/pcm-capture.ts', import.meta.url), 'utf8')).replace('import.meta.env.BASE_URL', "'./'")
const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const { createPcmCapture } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)

function fakeBrowser({ deferPermission = false, failModule = false } = {}) {
	const track = { stops: 0, onended: null, stop() { this.stops++ } }
	const media = { getTracks: () => [track] }
	const contexts = []
	const nodes = []
	let permission
	const calls = []
	class AudioContext {
		constructor() {
			this.audioWorklet = { addModule: async () => { if (failModule) throw new Error('missing worklet') } }
			this.destination = {}
			this.closed = 0
			contexts.push(this)
		}
		resume() { calls.push('resume'); return Promise.resolve() }
		close() { this.closed++; return Promise.resolve() }
		createMediaStreamSource() { return { connect(node) { return node }, disconnect() {} } }
		createGain() { return { gain: { value: 1 }, disconnect() {} } }
	}
	class AudioWorkletNode {
		constructor() {
			this.port = {
				onmessage: null,
				postMessage: (data) => {
					calls.push(data.type)
					if (data.type === 'stop') queueMicrotask(() => {
						this.emit({ type: 'pcm', buffer: new Uint8Array([0x34, 0x12]).buffer })
						this.emit({ type: 'stopped' })
					})
				},
			}
			nodes.push(this)
		}
		connect() { return { connect() {} } }
		disconnect() {}
		emit(data) { this.port.onmessage?.({ data }) }
	}
	globalThis.AudioContext = AudioContext
	globalThis.AudioWorkletNode = AudioWorkletNode
	globalThis.document = { baseURI: 'https://example.test/phone/' }
	Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
		mediaDevices: { getUserMedia: () => {
			calls.push('permission')
			return deferPermission ? new Promise((resolve) => { permission = () => resolve(media) }) : Promise.resolve(media)
		} },
	} })
	return { track, contexts, nodes, calls, grant: () => permission() }
}

test('capture starts on acceptance and drains the final PCM frame before EOF', async () => {
	const fakes = fakeBrowser()
	const capture = await createPcmCapture(new AbortController().signal, assert.fail)
	assert.deepEqual(fakes.calls, ['resume', 'permission'])
	capture.start()
	const reader = capture.stream.getReader()
	fakes.nodes[0].emit({ type: 'pcm', buffer: new Uint8Array([1, 2]).buffer })
	assert.deepEqual((await reader.read()).value, new Uint8Array([1, 2]))
	await capture.stop()
	assert.deepEqual((await reader.read()).value, new Uint8Array([0x34, 0x12]))
	assert.equal((await reader.read()).done, true)
	assert.equal(fakes.track.stops, 1)
	assert.equal(fakes.contexts[0].closed, 1)
	await capture.stop()
	assert.equal(fakes.track.stops, 1)
})

test('backpressure stops capture instead of silently dropping or growing audio', async () => {
	const fakes = fakeBrowser()
	let failure
	const capture = await createPcmCapture(new AbortController().signal, (error) => { failure = error })
	for (let i = 0; i < 21; i++) fakes.nodes[0].emit({ type: 'pcm', buffer: new ArrayBuffer(3200) })
	assert.match(failure.message, /发送音频过慢/)
	await assert.rejects(capture.stream.getReader().read(), /发送音频过慢/)
	assert.equal(fakes.track.stops, 1)
	assert.equal(fakes.contexts[0].closed, 1)
})

test('transport reader cancellation closes microphone and context', async () => {
	const fakes = fakeBrowser()
	const capture = await createPcmCapture(new AbortController().signal, assert.fail)
	await capture.stream.getReader().cancel()
	assert.equal(fakes.track.stops, 1)
	assert.equal(fakes.contexts[0].closed, 1)
})

test('permission prompt resolving after cancellation cannot leave microphone active', async () => {
	const fakes = fakeBrowser({ deferPermission: true })
	const abort = new AbortController()
	const creating = createPcmCapture(abort.signal, assert.fail)
	await Promise.resolve()
	abort.abort()
	fakes.grant()
	await assert.rejects(creating, /取消/)
	assert.equal(fakes.track.stops, 1)
	assert.equal(fakes.contexts[0].closed, 1)
})

test('worklet initialization failure releases microphone and reports failure', async () => {
	const fakes = fakeBrowser({ failModule: true })
	await assert.rejects(createPcmCapture(new AbortController().signal, assert.fail), /missing worklet/)
	assert.ok(fakes.track.stops > 0)
	assert.equal(fakes.contexts[0].closed, 1)
})
