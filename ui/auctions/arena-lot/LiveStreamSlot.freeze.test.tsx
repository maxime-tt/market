/**
 * `LiveStreamSlot.freeze.test.tsx` — freeze-on-drop, interactively.
 *
 * The sibling `LiveStreamSlot.test.tsx` renders static markup, so component
 * state never runs and the drop behaviour cannot be observed there. These tests
 * drive a real DOM through the sequence that actually happens:
 *
 *   live with a picture  ->  the stream ends  ->  dropped
 *
 * Two things must survive that sequence, and both were broken:
 *
 *  1. **The player must stay mounted.** The server reports `hlsUrl` only while
 *     Egress runs, so it goes null the instant the stream ends. Binding the
 *     player to it unmounted the video at exactly the moment the last frame was
 *     wanted — the tear-down freeze-on-drop exists to prevent.
 *  2. **The banner must not say the picture never arrived** when it plainly did.
 *     A viewer looking at a frozen frame is told it is frozen.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement } from 'react'
import type * as ReactModule from 'react'
import type * as ReactDomClientModule from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { LiveStreamSlotProps } from './LiveStreamSlot'

interface HappyWindow {
	document: Document
}

const HAPPY_DOM = 'happy-dom'
const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }

const happyWindow = new Window({ url: 'http://localhost/' })
const globals = globalThis as Record<string, unknown>
const installed: string[] = []

globals.IS_REACT_ACT_ENVIRONMENT = true
for (const key of Object.getOwnPropertyNames(happyWindow)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, { value: Reflect.get(happyWindow, key), configurable: true, writable: true })
		installed.push(key)
	} catch {
		// Timers/fetch stay Bun's.
	}
}

afterAll(() => {
	for (const key of installed) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
	mock.restore()
})

// The player's own module is irrelevant here and its dynamic import would drag
// a real media pipeline in; the slot's markup is what is under test.
mock.module('./hls-video', () => ({
	HlsVideo: ({ src }: { src: string }) => createElement('video', { 'data-src': src }),
}))

let LiveStreamSlot: (typeof import('./LiveStreamSlot'))['LiveStreamSlot']
let act: (typeof ReactModule)['act']
let createRoot: (typeof ReactDomClientModule)['createRoot']

beforeAll(async () => {
	;({ LiveStreamSlot } = await import('./LiveStreamSlot'))
	;({ act } = await import('react'))
	;({ createRoot } = await import('react-dom/client'))
})

const LIVE_URL = 'https://market.test/api/livekit/hls/auction-abc/live.m3u8'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
	container = happyWindow.document.createElement('div') as unknown as HTMLDivElement
	happyWindow.document.body.appendChild(container as unknown as Node)
	root = createRoot(container)
})

afterEach(() => {
	act(() => root.unmount())
	container.remove()
})

function render(props: LiveStreamSlotProps) {
	act(() => {
		root.render(createElement(LiveStreamSlot, props))
	})
}

const html = () => container.innerHTML
const hasPlayer = () => container.querySelector('video') !== null
const frozen = () => container.querySelector('[data-testid=arena-live-slot]')?.getAttribute('data-frozen')

describe('LiveStreamSlot > freeze on drop', () => {
	test('a live picture mounts the player', () => {
		render({ view: 'live', hlsUrl: LIVE_URL, title: 'Lot' })
		expect(hasPlayer()).toBe(true)
		expect(frozen()).toBe('false')
	})

	test('the player survives the URL going null — that is the whole point', () => {
		render({ view: 'live', hlsUrl: LIVE_URL, title: 'Lot' })
		expect(hasPlayer()).toBe(true)

		// Egress ends: the server stops reporting a URL and the host says dropped.
		render({ view: 'live', hlsUrl: null, title: 'Lot', dropped: true })

		expect(hasPlayer()).toBe(true)
		expect(container.querySelector('video')?.getAttribute('data-src')).toBe(LIVE_URL)
		expect(frozen()).toBe('true')
	})

	test('a drop after a picture played says the frame is frozen, not that nothing arrived', () => {
		render({ view: 'live', hlsUrl: LIVE_URL, title: 'Lot' })
		render({ view: 'live', hlsUrl: null, title: 'Lot', dropped: true })

		expect(html()).toContain('The last frame is frozen')
		expect(html()).not.toContain('never arrived')
	})

	test('a drop with no picture at all still says the picture never arrived', () => {
		render({ view: 'live', hlsUrl: null, title: 'Lot', dropped: true })

		expect(hasPlayer()).toBe(false)
		expect(html()).toContain('never arrived')
		expect(frozen()).toBe('false')
	})

	test('offline keeps the sticky source too, and stays frozen', () => {
		render({ view: 'live', hlsUrl: LIVE_URL, title: 'Lot' })
		render({ view: 'offline', hlsUrl: null, title: 'Lot' })

		expect(hasPlayer()).toBe(true)
		expect(container.querySelector('video')?.getAttribute('data-src')).toBe(LIVE_URL)
		expect(frozen()).toBe('true')
		expect(html()).toContain('The seller is offline')
	})

	test('an ended stream is not a freeze: the player goes and the copy says ended', () => {
		render({ view: 'live', hlsUrl: LIVE_URL, title: 'Lot' })
		render({ view: 'ended', hlsUrl: null, title: 'Lot' })

		expect(hasPlayer()).toBe(false)
		expect(html()).toContain('Stream ended')
		expect(html()).not.toContain('Frozen')
	})

	test('a recording uses its own URL, never the stale live one', () => {
		render({ view: 'live', hlsUrl: LIVE_URL, title: 'Lot' })
		render({ view: 'recording', hlsUrl: null, recordingUrl: 'https://market.test/api/livekit/hls/auction-abc/index.m3u8', title: 'Lot' })

		expect(container.querySelector('video')?.getAttribute('data-src')).toBe('https://market.test/api/livekit/hls/auction-abc/index.m3u8')
	})
})
