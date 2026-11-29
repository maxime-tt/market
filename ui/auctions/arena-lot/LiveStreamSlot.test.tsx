import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LiveStreamSlot } from './LiveStreamSlot'

const render = (props: Parameters<typeof LiveStreamSlot>[0]): string =>
	renderToStaticMarkup(createElement(LiveStreamSlot, props))

describe('LiveStreamSlot', () => {
	test('renders nothing when the lot has no presence', () => {
		expect(render({ view: 'none', hlsUrl: null, title: 'Lot' })).toBe('')
	})

	test('announced shows the announcement and no player', () => {
		const html = render({ view: 'announced', hlsUrl: null, title: 'Lot' })
		expect(html).toContain('Live stream announced')
		expect(html).not.toContain('<video')
		expect(html).not.toContain('arn-live-slot__stage')
	})

	test('connecting shows the connecting copy', () => {
		const html = render({ view: 'live', hlsUrl: null, title: 'Lot', connecting: true })
		expect(html).toContain('Live')
		expect(html).toContain('data-view="live"')
	})

	test('dropped says the stream dropped, not that the lot ended', () => {
		const html = render({ view: 'live', hlsUrl: null, title: 'Lot', dropped: true })
		expect(html).toContain('stream dropped')
		expect(html).not.toContain('ENDED')
	})

	test('offline is a frozen banner, never "ended"', () => {
		const html = render({ view: 'offline', hlsUrl: 'https://example.test/live.m3u8', title: 'Lot' })
		expect(html).toContain('The seller is offline')
		expect(html).toContain('data-frozen="true"')
		expect(html).not.toContain('ENDED')
	})

	test('ended shows the end copy and no live claim', () => {
		const html = render({ view: 'ended', hlsUrl: null, title: 'Lot' })
		expect(html).toContain('Stream ended')
		expect(html).not.toContain('data-view="live"')
	})

	test('recording plays the kept recording', () => {
		const html = render({ view: 'recording', hlsUrl: null, recordingUrl: 'https://example.test/index.m3u8', title: 'Lot' })
		expect(html).toContain('Stream ended')
		expect(html).toContain('arn-live-slot__stage')
	})
})
