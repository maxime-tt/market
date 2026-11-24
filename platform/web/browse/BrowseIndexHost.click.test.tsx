/**
 * platform/web/browse/BrowseIndexHost.click.test.tsx — opening a result reports
 * it, once, and a failed report never breaks the click.
 *
 * `browseClickBeacon.test.ts` pins the beacon's own contract. This file proves
 * the WIRING: the card click that opens a product (the title anchor's plain left
 * click, the same activation `ProductCard` routes through `onSelect`) sends the
 * beacon for the row the visitor actually picked, with the rank it rendered at —
 * and the navigation still happens when the beacon's request is rejected.
 *
 * A real DOM (`happy-dom`, installed before `react-dom` is evaluated) is
 * required: the assertion is about a click, and a server render has no events.
 * The read hosts are stubbed exactly as in the sibling host tests, so the click
 * path is what is under test, not a relay.
 */

import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import type { BrowseFacet, BrowseFamilyChildren, BrowseProduct, BrowseProductDetail, BrowseSearchResult } from './browseProductMap'
import type { BrowseIndexFeed } from './browseIndexFeed'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

/** The slice of happy-dom's `Window` this file uses, named structurally (see the sibling render tests). */
interface HappyWindow {
	document: Document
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
	useBrowseProductDetail: () => ({ data: null, isLoading: false, isError: false, refetch: () => {} }),
	useBrowseFamilyChildren: (): { data: BrowseFamilyChildren | null; isLoading: boolean; isError: boolean } => ({
		data: null,
		isLoading: false,
		isError: false,
	}),
	useBrowseFacets: (): { data: BrowseFacet[] | null; isLoading: boolean; isError: boolean } => ({
		data: null,
		isLoading: false,
		isError: false,
	}),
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
}))

mock.module('@platform/web/utils/clipboard', () => ({
	copyToClipboard: async () => {},
}))

const { BrowseIndexHost } = await import('./BrowseIndexHost')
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
let navigations: Array<{ q: string; p?: string }> = []

beforeEach(() => {
	searchData = { products: [ONEKEY, POUR_OVER], eose: ['wss://local'], pending: [] }
	navigations = []
	stubFetch(async () => new Response(null, { status: 204 }))
})

afterEach(async () => {
	if (root) await act(async () => root!.unmount())
	root = null
	if (container) container.remove()
	container = null
})

async function mountHost(p: string | undefined): Promise<void> {
	const onNavigate = (search: { q: string; p?: string }) => {
		navigations.push(search)
	}
	const element = createElement(BrowseIndexHost, { q: 'cold wallet', p, onNavigate, onWhyPlebeian: () => {} })
	container = doc.createElement('div')
	doc.body.appendChild(container)
	root = createRoot(container)
	await act(async () => {
		root!.render(element)
	})
}

async function clickCard(id: string): Promise<void> {
	const anchor = container?.querySelector(`[data-testid="widget-product-card-title-${id}"] a`)
	if (!anchor) throw new Error(`no title anchor rendered for card ${id}`)
	await act(async () => {
		anchor.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }))
	})
	// Let the beacon's (unawaited) request settle.
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 5))
	})
}

// ---------------------------------------------------------------------------
// The click beacon
// ---------------------------------------------------------------------------

describe('BrowseIndexHost — opening a result reports the click', () => {
	test('sends one beacon with the query, the coordinate and the rendered rank', async () => {
		await mountHost(undefined)
		await clickCard('pour-over')

		expect(navigations).toEqual([{ q: 'cold wallet', p: 'pour-over' }])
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
		await mountHost(undefined)
		await clickCard('onekey')

		expect(navigations).toEqual([{ q: 'cold wallet', p: 'onekey' }])
		expect(JSON.parse(String(fetchCalls[0].init?.body))).toMatchObject({ coordinate: `30402:${PUBKEY_A}:onekey`, position: 1 })
	})

	test('a rejected request does not throw and does not stop the navigation', async () => {
		stubFetch(async () => {
			throw new Error('offline')
		})
		await mountHost(undefined)
		await clickCard('onekey')

		// The navigation still happened, and the beacon was still attempted once.
		expect(navigations).toEqual([{ q: 'cold wallet', p: 'onekey' }])
		expect(fetchCalls).toHaveLength(1)
		// The page is still mounted and rendering its results.
		expect(container?.textContent).toContain('Ceramic Pour-Over Set')
	})

	test('clicking the already-open card (the panel close) sends nothing', async () => {
		await mountHost('onekey')
		await clickCard('onekey')

		expect(navigations).toEqual([{ q: 'cold wallet', p: undefined }])
		expect(fetchCalls).toHaveLength(0)
	})
})
