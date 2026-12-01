import { describe, expect, it } from 'vitest'
import { mediaOrigin } from './media-origin'

describe('media origins', () => {
	it.each([
		['https://www.bilibili.com/video/BV123', 'bilibili'],
		['https://b23.tv/example', 'bilibili'],
		['https://m.youtube.com/watch?v=example', 'youtube'],
		['https://youtu.be/example', 'youtube'],
		['https://v.douyin.com/example', 'douyin'],
		['https://www.iesdouyin.com/share/video/example', 'douyin'],
		['https://www.xiaohongshu.com/explore/example', 'xiaohongshu'],
		['https://xhslink.com/example', 'xiaohongshu'],
		['https://weibo.com/example', 'weibo'],
		['https://weibo.cn/example', 'weibo'],
	])('identifies %s even after the project was renamed', (sourceUrl, expected) => {
		expect(mediaOrigin({ name: '我的采访', sourceUrl, sourcePath: '/downloads/audio.mp3' })).toBe(expected)
	})
	it.each(['https://youtube.com.example.org/watch', 'https://notbilibili.com/video', 'https://example.org/youtube.com'])('does not mistake %s for a platform', (sourceUrl) => {
		expect(mediaOrigin({ name: '采访', sourceUrl })).toBe('link')
	})
	it('keeps older links generic when their original URL is missing or malformed', () => {
		expect(mediaOrigin({ name: 'Url-采访', sourcePath: '/downloads/audio.mp3' })).toBe('link')
		expect(mediaOrigin({ name: '采访', source: 'url', sourceUrl: 'invalid' })).toBe('link')
	})
	it('distinguishes recordings, local audio, video and unknown files', () => {
		expect(mediaOrigin({ name: 'Record-采访', sourcePath: '/audio.wav' })).toBe('record')
		expect(mediaOrigin({ name: '采访', source: 'record' })).toBe('record')
		expect(mediaOrigin({ name: 'File-采访', sourcePath: '/Downloads/采访.MP4' })).toBe('video')
		expect(mediaOrigin({ name: '采访', sourcePath: 'C:\\Audio\\采访.FLAC' })).toBe('audio')
		expect(mediaOrigin({ name: 'File-采访' })).toBe('file')
	})
})
