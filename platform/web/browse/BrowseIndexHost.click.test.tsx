/**
 * platform/web/browse/BrowseIndexHost.click.test.tsx — opening a result reports
 * it, once, and a failed report never breaks the click.
 *
 * `browseClickBeacon.test.ts` pins the beacon's own contract. This file proves
 * the WIRING: a plain left click on a result card fires the beacon for the row
 * the visitor actually picked, with the rank it rendered at — and the card's own
 * link then navigates to the listing's product page. A rejected beacon still
 * navigates, and a modifier-click is the browser's activation (new tab), so it
 * reports nothing.
 *
 * A real DOM (`happy-dom`, installed before `react-dom` is evaluated) is
 * required: the assertion is about a click, and a server render has no events.
 * The read hosts are stubbed exactly as in the sibling host tests, so the click
 * path is what is under test, not a relay.
 */

import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { Store } from '@tanstack/store'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import type { BrowseProduct, BrowseSearchResult } from './browseProductMap'
import type { BrowseIndexFeed } from './browseIndexFeed'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

/** The slice of happy-dom's `Window` this file uses, named structurally (see the sibling render tests). */
interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
	MouseEvent: new (type: string, init?: MouseEventInit) => Event
}

/** happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const HAPPY_DOM = 'happy-dom'

const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }

const win = new Window({ url: 'http://localhost/' })
const globals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []

globals.IS_REACT_ACT_ENVIRONMENT = true

for (const key of Object.getOwnPropertyNames(win)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, {
			value: Reflect.get(win, key),
			configurable: true,
			writable: true,
		})
		installedGlobals.push(key)
	} catch {
		// A window property Bun already owns (timers, fetch, …) stays Bun's.
	}
}

const doc = globals.document as Document

// ---------------------------------------------------------------------------
// Module boundaries — the reads, exactly as the sibling host tests stub them
// ---------------------------------------------------------------------------

const PUBKEY_A = 'a'.repeat(64)
const PUBKEY_B = 'b'.repeat(64)

const ONEKEY: BrowseProduct = {
	id: 'onekey',
	eventId: 'evt-onekey',
	pubkey: PUBKEY_A,
	title: 'OneKey Classic 1S',
	price: 120,
	categories: [],
}
const POUR_OVER: BrowseProduct = {
	id: 'pour-over',
	eventId: 'evt-pour-over',
	pubkey: PUBKEY_B,
	title: 'Ceramic Pour-Over Set',
	price: 345,
	categories: [],
}

let searchData: BrowseSearchResult | null = { products: [ONEKEY, POUR_OVER], eose: ['wss://local'], pending: [] }

mock.module('@platform/web/browse/browseQuery', () => ({
	useBrowseSearch: () => ({ data: searchData, isLoading: false, isError: false, progress: null }),
	useSampleImage: () => undefined,
	// The beacon reads the provider and base from this same module.
	getBrowseSearchProvider: () => 'rabbithole',
	getBrowseSearchBaseUrl: () => '/api/browse-search',
}))

mock.module('@platform/web/profiles/profileQuery', () => ({
	useProfile: () => ({ data: null }),
	useProfileNames: () => new Map(),
	getNormalizedProfileDisplayName: () => null,
	getNormalizedProfilePicture: () => '',
}))

mock.module('@platform/web/products/PriceDisplayHost', () => ({
	usePriceDisplay: () => ({
		price: { isBitcoinCurrency: false, satsValue: null, fiatValue: null },
		isLoading: false,
		selectedCurrency: 'USD',
	}),
	useSelectedPriceLabel: (priceValue?: number) =>
		typeof priceValue === 'number'
			? { label: priceValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), unit: 'USD' }
			: undefined,
}))

mock.module('@platform/web/profiles/userCardHosts', () => ({
	Nip05BadgeHost: () => null,
}))

mock.module('@platform/web/browse/browseIndexFeed', () => ({
	useBrowseIndexFeed: (): { data: BrowseIndexFeed | null; isLoading: boolean; isError: boolean } => ({
		data: null,
		isLoading: false,
		isError: false,
	}),
	feedStrips: () => [],
}))

mock.module('@platform/web/auth/authStore', () => ({
	useAuth: () => ({ user: null, isAuthenticated: false }),
	authStore: new Store<{ user: { pubkey: string } | null }>({ user: null }),
	getCurrentPubkey: () => null,
	getActiveSignerCapability: () => null,
}))

mock.module('@platform/web/utils/clipboard', () => ({
	copyToClipboard: async () => {},
}))

const { BrowseIndexHost } = await import('./BrowseIndexHost')
const { browseProductHref } = await import('./browseProductMap')
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')

// ---------------------------------------------------------------------------
// The beacon's transport — the global fetch the app uses, stubbed per test
// ---------------------------------------------------------------------------

interface FetchCall {
	url: string
	init?: RequestInit
}

let fetchCalls: FetchCall[] = []
const realFetch = globalThis.fetch

function stubFetch(impl: (url: string, init?: RequestInit) => Promise<Response>): void {
	fetchCalls = []
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		fetchCalls.push({ url: String(input), init })
		return impl(String(input), init)
	}) as unknown as typeof fetch
}

afterAll(() => {
	globalThis.fetch = realFetch
	for (const key of installedGlobals) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
})

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let root: Root | null = null
let container: HTMLElement | null = null

beforeEach(() => {
	searchData = { products: [ONEKEY, POUR_OVER], eose: ['wss://local'], pending: [] }
	stubFetch(async () => new Response(null, { status: 204 }))
})

afterEach(async () => {
	if (root) await act(async () => root!.unmount())
	root = null
	if (container) container.remove()
	container = null
})

async function mountHost(): Promise<void> {
	const element = createElement(BrowseIndexHost, { q: 'cold wallet', onNavigate: () => {}, onWhyPlebeian: () => {} })
	container = doc.createElement('div')
	doc.body.appendChild(container)
	root = createRoot(container)
	await act(async () => {
		root!.render(element)
	})
}

/** A plain left click on the card's title anchor — the activation `ProductCard` routes through `onSelect`. */
async function clickCard(id: string, init: MouseEventInit = {}): Promise<Event> {
	const anchor = container?.querySelector(`[data-testid="widget-product-card-title-${id}"] a`)
	if (!anchor) throw new Error(`no title anchor rendered for card ${id}`)
	const event = new win.MouseEvent('click', { bubbles: true, cancelable: true, ...init })
	await act(async () => {
		anchor.dispatchEvent(event)
	})
	// Let the beacon's (unawaited) request settle.
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 5))
	})
	return event
}

// ---------------------------------------------------------------------------
// The click beacon
// ---------------------------------------------------------------------------

describe('BrowseIndexHost — opening a result reports the click', () => {
	test('a plain click sends one beacon with the query, the coordinate and the rendered rank', async () => {
		await mountHost()
		await clickCard('pour-over')

		expect(fetchCalls).toHaveLength(1)
		expect(fetchCalls[0].url).toBe('/api/browse-search/click')
		expect(fetchCalls[0].init?.method).toBe('POST')
		expect(JSON.parse(String(fetchCalls[0].init?.body))).toEqual({
			q: 'cold wallet',
			coordinate: `30402:${PUBKEY_B}:pour-over`,
			position: 2,
			tier: null,
		})
	})

	test('the first rendered row reports position 1', async () => {
		await mountHost()
		await clickCard('onekey')

		expect(JSON.parse(String(fetchCalls[0].init?.body))).toMatchObject({ coordinate: `30402:${PUBKEY_A}:onekey`, position: 1 })
	})

	test('the plain click leaves navigation to the link — it follows the product path', async () => {
		await mountHost()
		const event = await clickCard('pour-over')

		// The click is not swallowed, so the browser/router follows the anchor…
		expect(event.defaultPrevented).toBe(false)
		// …and the anchor's target IS the listing's product page.
		expect(win.location.pathname).toBe(browseProductHref(POUR_OVER))
		expect(win.location.pathname).toMatch(/^\/products\//)
	})

	test('a rejected request does not throw and does not stop the navigation', async () => {
		stubFetch(async () => {
			throw new Error('offline')
		})
		await mountHost()
		const event = await clickCard('onekey')

		// The beacon was still attempted once, and the navigation still happened.
		expect(fetchCalls).toHaveLength(1)
		expect(event.defaultPrevented).toBe(false)
		expect(win.location.pathname).toBe(browseProductHref(ONEKEY))
		// The page is still mounted and rendering its results.
		expect(container?.textContent).toContain('Ceramic Pour-Over Set')
	})

	test('a modifier-click reports nothing — it is the browser’s activation', async () => {
		await mountHost()
		const event = await clickCard('onekey', { ctrlKey: true })

		expect(fetchCalls).toHaveLength(0)
		expect(event.defaultPrevented).toBe(false)
		// The link still carries the real target the browser opens.
		expect(win.location.pathname).toBe(browseProductHref(ONEKEY))
	})

	test('a middle-click reports nothing', async () => {
		await mountHost()
		await clickCard('onekey', { button: 1 })

		expect(fetchCalls).toHaveLength(0)
	})
})
