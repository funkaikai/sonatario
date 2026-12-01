import assert from 'node:assert/strict'
import test from 'node:test'
import { readLiveSnapshot } from '../src/lib/realtime-snapshot.ts'

test('snapshots replace revisable partial text while retaining only confirmed segments', () => {
	const committed = { start: 0, stop: 1000, text: '第一句。', speaker: 0 }
	let snapshot = readLiveSnapshot({ segments: [committed], partial: '今' })
	snapshot = readLiveSnapshot({ segments: snapshot.segments, partial: '今天' })
	assert.equal(snapshot.partial, '今天')
	assert.deepEqual(snapshot.segments, [committed])
	snapshot = readLiveSnapshot({ segments: [committed, { start: 1000, stop: 2000, text: '今天很好。' }], partial: '' })
	assert.equal(snapshot.segments.map((part) => part.text).join(''), '第一句。今天很好。')
	assert.equal(snapshot.partial, '')
})

test('rejects malformed and oversized transcript snapshots', () => {
	for (const bad of [null, { segments: [], partial: 5 }, { segments: [{ text: 'bad', start: NaN, stop: 10 }], partial: '' }, { segments: [{ text: 'bad', start: 5, stop: 1 }], partial: '' }, { segments: [], partial: 'x'.repeat(32001) }, { segments: [{ text: 'x'.repeat(1000001), start: 0, stop: 1 }], partial: '' }]) assert.equal(readLiveSnapshot(bad), null)
})
