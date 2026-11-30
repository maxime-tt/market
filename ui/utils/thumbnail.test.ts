import { afterEach, describe, expect, test } from 'bun:test'
import { setThumbnailsEnabled, thumbnailSrc } from './thumbnail'

describe('thumbnailSrc (ADR-0067)', () => {
	afterEach(() => setThumbnailsEnabled(true))
	test('rewrites a third-party https raster URL', () => {
		expect(thumbnailSrc('https://i.nostr.build/a.jpg', 480)).toBe('/api/img?w=480&u=https%3A%2F%2Fi.nostr.build%2Fa.jpg')
	})
	test('leaves svg, video, data, relative and http alone', () => {
		for (const src of [
			'https://x.example/a.svg',
			'https://x.example/a.mp4',
			'data:image/png;base64,AA',
			'/images/logo.svg',
			'http://x.example/a.jpg',
		])
			expect(thumbnailSrc(src, 480)).toBe(src)
	})
	test('can be switched off', () => {
		setThumbnailsEnabled(false)
		expect(thumbnailSrc('https://i.nostr.build/a.jpg', 480)).toBe('https://i.nostr.build/a.jpg')
	})
})
