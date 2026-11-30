/**
 * `auctionsIndexFeatured.test.tsx` — the `/auctions` route's **featured panel
 * source**, both ways.
 *
 * The route is the switch: with the lots index off it hands the featured panel
 * the route's whole-arena relay read (unchanged behaviour), and with the index on
 * it renders `FeaturedAuctionHost`, which opens its own lot-scoped read. That
 * branch is the whole change, and it is invisible in a URL test — so here the
 * hosts are doubled and the read is recorded: the assertion is about **which read
 * the featured panel would be rendered from**, not about the DOM the panel paints.
 *
 * The route component is rendered directly (it reads no router params), so this
 * is a static render: no relay, no DOM, no effects — the branch is decided during
 * render, which is exactly where it lives.
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement, Fragment, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ArenaAuctionCardModel } from '@sdk/commerce/auctions/arena'
import type { ArenaLotReadInit } from '@platform/web/auctions/relay/ArenaAuctionLotHost'
import type { ArenaSurfacesReadState } from '@platform/web/auctions/relay/auctionSurfacesRead'

const CARD = { d: 'lot-1', seller: 'seller-alice' } as ArenaAuctionCardModel

/** The read the route owns; identity is what proves the featured panel was handed it. */
const ROUTE_READ: ArenaSurfacesReadState = {
	snapshot: null,
	status: 'loading',
	relayHealth: { answered: 0, total: 0 },
	chainClock: null,
}

/** What the route asked its own whole-arena read for. */
const routeReadInits: ArenaLotReadInit[] = []
/** The cards the route's `renderFeatured` was handed, tagged by which host it rendered. */
const renderedFeatured: Array<{ d: string; host: 'lot' | 'index'; read: unknown }> = []

const state = { indexEnabled: false }

// The route's three collaborators, doubled. `arenaIndexRead` is the switch this
// test drives; the two hosts record which one the route chose and what it passed.
mock.module('@platform/web/auctions/relay/arenaIndexRead', () => ({
	isAuctionIndexEnabled: () => state.indexEnabled,
	useAuctionIndexRead: () => ({ status: 'settled', relayHealth: { answered: 0, total: 0 }, hits: null }),
	auctionHitsToCards: () => [],
}))

mock.module('@platform/web/auctions/relay/ArenaAuctionLotHost', () => ({
	useArenaLotRead: (init: ArenaLotReadInit) => {
		routeReadInits.push(init)
		return ROUTE_READ
	},
	ArenaAuctionLotHost: (props: { d: string; read: unknown }) => {
		renderedFeatured.push({ d: props.d, host: 'lot', read: props.read })
		return createElement('span', { 'data-featured': `lot:${props.d}` })
	},
}))

mock.module('@platform/web/auctions/relay/FeaturedAuctionHost', () => ({
	FeaturedAuctionHost: (props: { card: ArenaAuctionCardModel }) => {
		renderedFeatured.push({ d: props.card.d, host: 'index', read: null })
		return createElement('span', { 'data-featured': `index:${props.card.d}` })
	},
}))

mock.module('@platform/web/auctions/relay/ArenaAuctionsListHost', () => ({
	ArenaAuctionsListHost: (props: { renderFeatured?: (card: ArenaAuctionCardModel) => ReactNode }) =>
		createElement(Fragment, null, props.renderFeatured === undefined ? null : props.renderFeatured(CARD)),
}))

// Imported after the mocks.
let AuctionsRoute: () => ReactNode
beforeEach(async () => {
	;({ Route: { options: { component: AuctionsRoute } } } = (await import('./auctions.index')) as unknown as {
		Route: { options: { component: () => ReactNode } }
	})
	routeReadInits.length = 0
	renderedFeatured.length = 0
	state.indexEnabled = false
})

describe('/auctions featured panel source', () => {
	test('provider off: the featured panel is the route read’s lot host (unchanged)', () => {
		const html = renderToStaticMarkup(createElement(AuctionsRoute))
		// The featured panel came from `ArenaAuctionLotHost`, not the index host.
		expect(html).toContain('data-featured="lot:lot-1"')
		expect(renderedFeatured).toEqual([{ d: 'lot-1', host: 'lot', read: ROUTE_READ }])
		// And the route dialled its whole-arena read (enabled is not switched off).
		expect(routeReadInits).toHaveLength(1)
		expect(routeReadInits[0]!.enabled).not.toBe(false)
	})

	test('provider on: the featured panel is the lot-scoped index host, and the route read is not dialled', () => {
		state.indexEnabled = true
		const html = renderToStaticMarkup(createElement(AuctionsRoute))
		expect(html).toContain('data-featured="index:lot-1"')
		expect(renderedFeatured).toEqual([{ d: 'lot-1', host: 'index', read: null }])
		// The route still calls the hook (rules of hooks) but with `enabled: false`,
		// so the whole-arena read is not dialled while the index serves the page.
		expect(routeReadInits).toHaveLength(1)
		expect(routeReadInits[0]!.enabled).toBe(false)
	})
})
