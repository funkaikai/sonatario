import { describe, expect, it } from 'vitest'
import { parseTranscriptionSource, type SubtitleTranscriptionSource } from './transcription-source'

const source: SubtitleTranscriptionSource = {
	provider: 'subtitle', model: 'platform-manual', platform: 'bilibili', language: 'zh-Hans',
	kind: 'manual', validation: 'structural-v1',
}

describe('transcription source metadata', () => {
	it('preserves public subtitle provenance and strips unexpected URLs or credentials', () => {
		expect(parseTranscriptionSource({ ...source, subtitleUrl: 'https://signed.example/?token=secret', cookies: 'secret' })).toEqual(source)
		expect(parseTranscriptionSource({ provider: 'aliyun', model: 'paraformer-v2', region: 'cn-beijing' })).toEqual({
			provider: 'aliyun', model: 'paraformer-v2', region: 'cn-beijing',
		})
	})
	it.each([
		{ kind: 'automatic' }, { validation: 'unverified' }, { platform: 'unknown' }, { model: 'machine-translation' },
		{ language: '' }, { language: 'ai-zh' }, { language: 'und' }, { language: 'mul' }, { language: 'zxx' },
		{ language: 'https://example.com/?token=secret' },
	])('rejects unsupported subtitle evidence: %s', (change) => {
		expect(parseTranscriptionSource({ ...source, ...change })).toBeUndefined()
	})
})
