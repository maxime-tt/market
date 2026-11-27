/**
 * `SellerAuctionsListHost.test.tsx` — the seller dashboard's own-lots list.
 *
 * No network, no mint, no relay: fixtures are **real 1440 events** run through
 * the real decode + projection chain, and the read *state* is a prop, so every
 * state is rendered literally. The point under test is that this list is the
 * public read narrowed to one seller, with its own honest sentences — and that
 * "You have no auctions yet" is reachable only from a `settled` read.
 *
 * The seller scope also carries the one thing the public list drops: a create
 * the chain has not admitted (`createAdmit === null`) is listed, labelled for
 * the seller, and offered a **Republish**. One case needs a real DOM (a click on
 * the card navigates; the Republish button sits outside the anchor), so
 * `happy-dom` is installed below before `react-dom/client` is evaluated.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ARENA_AUCTION_CREATE_KIND } from '@sdk/commerce/auctions/constants'
import type { NostrEventLike } from '@sdk/core'
import { makeCreateAdmitEvent } from '@sdk/commerce/auctions/arena/arenaCreateAdmitFixture'
import { decodeArenaEvent, projectArenaEvents, type ArenaAuctionSnapshot, type ArenaReadHealth } from '@sdk/commerce/auctions/arena'
import { SellerAuctionsListHost, sellerAuctionsSnapshot, sellerListEmptyMessage } from './SellerAuctionsListHost'
import { sellerAuctionHref } from './sellerAuctionHref'

// ---------------------------------------------------------------------------
// A DOM for the one case that clicks — installed before `react-dom/client` is
// evaluated. The server-rendered cases below ignore it. (Pattern copied from
// `platform/web/browse/BrowseIndexHost.click.test.tsx`.)
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
	MouseEvent: new (type: string, init?: MouseEventInit) => Event
}

/** `happy-dom` is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const HAPPY_DOM = 'happy-dom'
const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }
const win = new Window({ url: 'http://localhost/' })
const domGlobals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []
domGlobals.IS_REACT_ACT_ENVIRONMENT = true
for (const key of Object.getOwnPropertyNames(win)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, { value: Reflect.get(win, key), configurable: true, writable: true })
		installedGlobals.push(key)
	} catch {
		// A window property Bun already owns (timers, fetch, …) stays Bun's.
	}
}
const domDocument = domGlobals.document as Document

afterAll(() => {
	for (const key of installedGlobals) delete domGlobals[key]
	delete domGlobals.IS_REACT_ACT_ENVIRONMENT
})

const SELLER = 'seller-alice'
const OTHER_SELLER = 'seller-bob'

let idCounter = 0
function nextId(prefix: string): string {
	idCounter += 1
	return `${prefix}-${idCounter}`
}

function createEvent(over: { d?: string; seller?: string; created_at?: number; durationSec?: number | null } = {}): NostrEventLike {
	const d = over.d ?? 'lot-1'
	return {
		id: nextId('create'),
		pubkey: over.seller ?? SELLER,
		created_at: over.created_at ?? 1000,
		kind: ARENA_AUCTION_CREATE_KIND,
		tags: [['d', d]],
		content: JSON.stringify({
			auction_id: d,
			title: `Lot ${d}`,
			startPrice: 1000,
			minIncrement: 100,
			mode: 'fixed',
			...(over.durationSec === undefined ? { durationSec: 3600 } : over.durationSec === null ? {} : { durationSec: over.durationSec }),
		}),
	}
}

function healthOf(over: Partial<ArenaReadHealth> = {}): ArenaReadHealth {
	return {
		relays: [],
		eose: [],
		answered: [],
		refused: [],
		unreachable: [],
		pending: [],
		failed: [],
		noRelaysReachable: false,
		empty: true,
		aborted: false,
		...over,
	}
}

function snapshotOf(events: NostrEventLike[]): ArenaAuctionSnapshot {
	// The chain accepted every fixture create: append its admission.
	const admits = events.filter((event) => event.kind === ARENA_AUCTION_CREATE_KIND).map((create) => makeCreateAdmitEvent(create))
	const decoded = [...events, ...admits].map((event) => {
		const result = decodeArenaEvent(event, 'wss://relay.one')
		if (!result.ok) throw new Error(`fixture refused: ${result.refusal.reason} ${result.refusal.detail}`)
		return result.event
	})
	return projectArenaEvents(decoded, healthOf())
}

const EMPTY = snapshotOf([])
const OWN_LOT = snapshotOf([createEvent({ d: 'mine-1', seller: SELLER, created_at: 2000 })])
const MIXED = snapshotOf([
	createEvent({ d: 'mine-1', seller: SELLER, created_at: 2000 }),
	createEvent({ d: 'theirs-1', seller: OTHER_SELLER, created_at: 3000 }),
])

/**
 * The same read chain, but the chain admitted **nothing**: no
 * `arena.createadmit.v1` is appended, so every view carries
 * `createAdmit === null` (the unconfirmed listing the seller must still see).
 */
function snapshotWithoutAdmission(events: NostrEventLike[]): ArenaAuctionSnapshot {
	const decoded = events.map((event) => {
		const result = decodeArenaEvent(event, 'wss://relay.one')
		if (!result.ok) throw new Error(`fixture refused: ${result.refusal.reason} ${result.refusal.detail}`)
		return result.event
	})
	return projectArenaEvents(decoded, healthOf())
}

const UNCONFIRMED = snapshotWithoutAdmission([createEvent({ d: 'unconfirmed-1', seller: SELLER, created_at: 2000 })])

const NOW = 2000
const HEALTH = { answered: 1, total: 2 }
const CARD = 'data-slot="arena-auction-card"'

/**
 * The host renders a lot the chain has not admitted with a **Republish** action;
 * that action's button calls `useRepublishAuctionMutation`, which needs a query
 * client. Every case gets one — a provider renders no DOM, so the markup is
 * unchanged for the cases with no action.
 */
function renderHost(over: Partial<Parameters<typeof SellerAuctionsListHost>[0]> = {}): string {
	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client: new QueryClient() },
			createElement(SellerAuctionsListHost, {
				snapshot: OWN_LOT,
				status: 'settled',
				relayHealth: HEALTH,
				now: NOW,
				seller: SELLER,
				sort: 'newest',
				hideEnded: false,
				onSortChange: () => {},
				onToggleHideEnded: () => {},
				onReset: () => {},
				...over,
			}),
		),
	)
}

describe('SellerAuctionsListHost — read states', () => {
	test('loading states the read and claims no count, and never "no auctions"', () => {
		const markup = renderHost({ snapshot: null, status: 'loading', relayHealth: { answered: 0, total: 2 } })
		expect(markup).toContain('Reading your auctions from relays')
		expect(markup).toContain('not that you have no auctions')
		expect(markup).not.toContain('You have no auctions yet')
		expect(markup).not.toContain(CARD)
	})

	test('settled with no lot of yours is the one state that says you have none', () => {
		const markup = renderHost({ snapshot: EMPTY, status: 'settled', relayHealth: { answered: 2, total: 2 } })
		expect(markup).toContain('You have no auctions yet.')
		expect(markup).toContain('data-state="settled"')
	})

	test('"You have no auctions yet" is reachable ONLY from settled', () => {
		for (const status of ['loading', 'incomplete', 'no-relays', 'error'] as const) {
			expect(renderHost({ snapshot: EMPTY, status })).not.toContain('You have no auctions yet')
		}
	})

	test('a settled read carrying only other sellers is "no auctions of yours", not "none exist"', () => {
		const markup = renderHost({ snapshot: MIXED, seller: SELLER, status: 'settled' })
		// Only the seller's own lot rendered; the other seller's lot is absent.
		expect(markup.split(CARD).length - 1).toBe(1)
		expect(markup).toContain('Lot mine-1')
		expect(markup).not.toContain('Lot theirs-1')
	})

	test('no relay answered is not "you have none", and states the relay health', () => {
		const markup = renderHost({ snapshot: EMPTY, status: 'no-relays', relayHealth: { answered: 0, total: 2 } })
		expect(markup).toContain('No relay answered')
		expect(markup).toContain('not the same as you having no auctions')
		expect(markup).toContain('0 of 2 relays answered')
	})

	test('an incomplete read keeps every lot that arrived and says the picture is partial', () => {
		const markup = renderHost({ snapshot: OWN_LOT, status: 'incomplete' })
		expect(markup).toContain(CARD)
		expect(markup).toContain('data-slot="seller-auctions-list-notice"')
		expect(markup).toContain('not the whole picture')
	})

	test('a settled read whose lots are all filtered out blames the filter, not the relays', () => {
		const onlyEnded = snapshotOf([createEvent({ d: 'ended', seller: SELLER, created_at: 1000, durationSec: 10 })])
		const markup = renderHost({ snapshot: onlyEnded, status: 'settled', hideEnded: true, relayHealth: { answered: 2, total: 2 } })
		expect(markup).toContain('No auctions match the current filter')
		expect(markup).not.toContain('You have no auctions yet')
		expect(markup).not.toContain(CARD)
	})

	test('every read state has its own sentence', () => {
		const statuses = ['loading', 'settled', 'incomplete', 'no-relays', 'error'] as const
		const titles = statuses.map((status) => sellerListEmptyMessage(status).title)
		expect(new Set(titles).size).toBe(statuses.length)
	})
})

describe('sellerAuctionsSnapshot', () => {
	test('narrows to one seller and preserves the rest of the snapshot', () => {
		const scoped = sellerAuctionsSnapshot(MIXED, SELLER)
		expect(scoped?.auctions.map((auction) => auction.d)).toEqual(['mine-1'])
		expect(scoped?.health).toBe(MIXED.health)
	})

	test('null in, null out — "not read yet" is not "read and empty"', () => {
		expect(sellerAuctionsSnapshot(null, SELLER)).toBeNull()
	})
})

describe('the card address is the dashboard lot route, scoped to the seller', () => {
	test('a lot links to /dashboard/catalog/auctions/<d>?seller=<seller>', () => {
		const markup = renderHost({ snapshot: OWN_LOT })
		expect(markup).toContain(`href="${sellerAuctionHref('mine-1', SELLER)}"`)
		expect(sellerAuctionHref('mine-1', SELLER)).toBe(`/dashboard/catalog/auctions/mine-1?seller=${SELLER}`)
	})

	test('a `d` needing escaping is escaped', () => {
		expect(sellerAuctionHref('a b/c', SELLER)).toBe(`/dashboard/catalog/auctions/a%20b%2Fc?seller=${SELLER}`)
	})
})

// =========================================================================
// A lot the chain has not admitted — listed, labelled, republishable
// =========================================================================

describe('the seller list shows a lot the chain has not admitted', () => {
	test('an unadmitted create is listed, labelled for the seller, and offered a republish', () => {
		const markup = renderHost({ snapshot: UNCONFIRMED, status: 'settled' })
		expect(markup).toContain('Lot unconfirmed-1')
		expect(markup).toContain('data-phase="unaccepted"')
		expect(markup).toContain('Unconfirmed / Not On Chain')
		expect(markup).toContain('Republish')
		// The public word for the same read is not used on the seller's own card.
		expect(markup).not.toContain('Not accepted')
	})

	test('the republish control renders outside the card anchor', () => {
		const markup = renderHost({ snapshot: UNCONFIRMED, status: 'settled' })
		const anchorEnd = markup.indexOf('</a>', markup.indexOf(CARD))
		expect(anchorEnd).toBeGreaterThan(-1)
		expect(markup.indexOf('Republish')).toBeGreaterThan(anchorEnd)
	})

	test('an admitted lot carries no republish action', () => {
		const markup = renderHost({ snapshot: OWN_LOT, status: 'settled' })
		expect(markup).toContain('Lot mine-1')
		expect(markup).not.toContain('Republish')
	})
})

// =========================================================================
// The card's anchor navigates; the republish action beside it does not
// =========================================================================

describe('a card action sits outside the anchor', () => {
	let root: Root | null = null
	let container: HTMLElement | null = null

	afterEach(async () => {
		if (root) await act(async () => root?.unmount())
		root = null
		container?.remove()
		container = null
	})

	test('clicking the card navigates to the lot route, and the Republish button is not inside the anchor', async () => {
		// `react-dom/client` needs the DOM `happy-dom` installed above; a static
		// import would evaluate it before the globals exist (the same reason the
		// repo's other click suites import it dynamically).
		const { createRoot } = await import('react-dom/client')
		const element = domDocument.createElement('div')
		domDocument.body.appendChild(element)
		container = element
		root = createRoot(element)
		await act(async () => {
			root!.render(
				createElement(
					QueryClientProvider,
					{ client: new QueryClient() },
					createElement(SellerAuctionsListHost, {
						snapshot: UNCONFIRMED,
						status: 'settled',
						relayHealth: HEALTH,
						now: NOW,
						seller: SELLER,
						sort: 'newest',
						hideEnded: false,
						onSortChange: () => {},
						onToggleHideEnded: () => {},
						onReset: () => {},
					}),
				),
			)
		})

		const anchor = element.querySelector<HTMLAnchorElement>(`[data-slot="arena-auction-card"]`)
		expect(anchor).not.toBeNull()
		const republish = [...element.querySelectorAll('button')].find((button) => button.textContent?.includes('Republish'))
		expect(republish).toBeDefined()
		// The action is not nested in the link, so a click on it cannot navigate.
		expect(anchor!.contains(republish!)).toBe(false)
		expect(republish!.closest('a')).toBeNull()

		// The link itself still navigates: a plain click follows the anchor's href.
		const event = new win.MouseEvent('click', { bubbles: true, cancelable: true })
		await act(async () => {
			anchor!.dispatchEvent(event)
		})
		expect(event.defaultPrevented).toBe(false)
		expect(win.location.pathname).toBe(sellerAuctionHref('unconfirmed-1', SELLER).split('?')[0])
	})
})
