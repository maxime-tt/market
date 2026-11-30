/**
 * platform/web/browse/AuctionLotsHost.failure.test.tsx — the row's failure line.
 *
 * The lots index has no local counterpart, so a read that fails is REPORTED —
 * the row never silently disappears and never borrows another source's answer.
 * That state only exists once a read has SETTLED into an error, and a static
 * render cannot reach it: a mount with no data always reports `pending` while
 * its fetch is in flight. So this file renders into a real DOM (happy-dom,
 * installed before `react-dom` is evaluated) and lets the read fail.
 *
 * The reads behind the card are stubbed exactly as in the sibling host test.
 */

import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { Root } from 'react-dom/client'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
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
// Module boundaries — the card's own reads, stubbed
// ---------------------------------------------------------------------------

mock.module('@platform/web/profiles/profileQuery', () => ({
	useProfile: () => ({ data: null }),
	getNormalizedProfileDisplayName: () => null,
	getNormalizedProfilePicture: () => '',
}))

mock.module('@platform/web/profiles/userCardHosts', () => ({
	Nip05BadgeHost: () => null,
}))

mock.module('@platform/web/products/PriceDisplayHost', () => ({
	usePriceDisplay: () => ({
		price: { isBitcoinCurrency: true, satsValue: null, fiatValue: null },
		isLoading: false,
		selectedCurrency: 'SATS',
	}),
	useSelectedPriceLabel: () => undefined,
}))

const { AuctionLotsHost } = await import('./AuctionLotsHost')
const { configureAuctionSearch, resetAuctionSearchConfig } = await import('./auctionSearchQuery')
// Static imports cannot work for the DOM modules: `react-dom/client` must be
// evaluated only AFTER happy-dom's globals are installed above, or it captures
// the wrong `window`. The specifiers are literals, so the graph stays reviewable.
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')

// ---------------------------------------------------------------------------
// The transport — the global fetch the client uses, stubbed per test
// ---------------------------------------------------------------------------

const realFetch = globalThis.fetch

function stubFetch(status: number, body: string): void {
	globalThis.fetch = (async () => new Response(body, { status })) as unknown as typeof fetch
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
	resetAuctionSearchConfig()
	configureAuctionSearch({ provider: 'rabbithole', baseUrl: '/api/auction-search' })
	stubFetch(503, 'index down')
})

afterEach(async () => {
	if (root) await act(async () => root!.unmount())
	root = null
	if (container) container.remove()
	container = null
	resetAuctionSearchConfig()
})

async function mountHost(q = 'card'): Promise<void> {
	container = doc.createElement('div')
	doc.body.appendChild(container)
	root = createRoot(container)
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	await act(async () => {
		root!.render(createElement(QueryClientProvider, { client }, createElement(AuctionLotsHost, { q })))
	})
}

/** A tick of the event loop, so a read's rejection can settle. */
function sleep(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>()
	setTimeout(resolve, ms)
	return promise
}

/** Let the read settle, then assert on the DOM. */
async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const start = Date.now()
	while (Date.now() - start < timeoutMs) {
		if (predicate()) return
		await act(async () => {
			await sleep(10)
		})
	}
	throw new Error('timed out waiting for the condition')
}

describe('AuctionLotsHost failure', () => {
	test('reports a failed index read instead of an empty row', async () => {
		await mountHost()

		await waitFor(() => Boolean(container!.querySelector('[data-testid="widget-auction-lots-error"]')))

		expect(container!.querySelector('[data-testid="widget-auction-lots-error"]')?.textContent).toContain(
			'Auction lots could not be loaded',
		)
		expect(container!.querySelector('[data-testid="widget-auction-lots-row"]')).toBeNull()
	})

	test('with the index off it renders nothing, even when the read would fail', async () => {
		resetAuctionSearchConfig()
		await mountHost()

		// Give a stray read a chance to paint, then assert the gate held.
		await act(async () => {
			await sleep(30)
		})
		expect(container!.innerHTML).toBe('')
	})
})
