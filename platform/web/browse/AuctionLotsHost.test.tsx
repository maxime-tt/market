/**
 * platform/web/browse/AuctionLotsHost.test.tsx — the auction-lots row's host.
 *
 * Two contracts:
 * - the provider gate: with the lots index off (the default) the host renders
 *   NOTHING and reads nothing — no request, no DOM. That is the default-off
 *   guarantee the browse surfaces depend on.
 * - the row: with the index on, the index's own page becomes the app's product
 *   card per lot — the lot's page as the card's href, its top bid (else its
 *   starting bid) as the price, and its bid count and clock in the notice line.
 *
 * The reads behind the card (seller profile, price display) are stubbed exactly
 * as the sibling host tests stub them, so the assertion is about this host's
 * wiring, not a relay or an exchange rate. `mock.module` is consulted at import
 * time, so the stubs are registered BEFORE the host is imported.
 */

import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const SELLER = 'a'.repeat(64)
const COORDINATE = `1440:${SELLER}:lot-1`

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
		price: { isBitcoinCurrency: true, satsValue: 2500, fiatValue: null },
		isLoading: false,
		selectedCurrency: 'SATS',
	}),
	useSelectedPriceLabel: (priceValue?: number) =>
		typeof priceValue === 'number' ? { label: priceValue.toLocaleString('en-US'), unit: 'sats' } : undefined,
}))

import {
	AUCTION_LOTS_LIMIT,
	AuctionLotsHost,
	auctionLotBid,
	auctionLotEndsAt,
	auctionLotHref,
	auctionLotNotice,
} from './AuctionLotsHost'
import { auctionSearchQueryOptions, configureAuctionSearch, resetAuctionSearchConfig } from './auctionSearchQuery'
import type { AuctionSearchResult, AuctionSummary } from './rabbitholeAuctionsClient'

/** One lot as the index states it — the service's own summary frame fields. */
function lot(overrides: Partial<AuctionSummary> = {}): AuctionSummary {
	return {
		coordinate: COORDINATE,
		rootEventId: 'r'.repeat(64),
		seller: SELLER,
		title: 'Sealed Charizard',
		imageUrl: 'https://cdn.test/lot-1.png',
		startingBid: 1000,
		topBidTotal: 2500,
		bidCount: 3,
		admittedCount: 2,
		createAdmitted: true,
		endsAt: Math.floor(Date.now() / 1000) + 3 * 3600,
		createDerivedEndsAt: null,
		verdict: null,
		verdictCount: 0,
		updatedAt: 1_700_000_000,
		version: 4,
		relaysSeen: ['wss://relay.test'],
		...overrides,
	}
}

function result(auctions: AuctionSummary[]): AuctionSearchResult {
	return { auctions, count: auctions.length, query: 'card', searchTimeMs: 12, configHash: 'hash-1', elapsedMs: 20 }
}

/** A cache pre-seeded with the read's own key, so the render needs no fetch. */
function seededClient(auctions: AuctionSummary[]): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	client.setQueryData(auctionSearchQueryOptions({ q: 'card', limit: AUCTION_LOTS_LIMIT }).queryKey, result(auctions))
	return client
}

function renderWith(client: QueryClient, q = 'card'): string {
	return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AuctionLotsHost, { q })))
}

beforeEach(() => {
	resetAuctionSearchConfig()
})

afterEach(() => {
	resetAuctionSearchConfig()
})

describe('AuctionLotsHost provider gate', () => {
	test('with the index off it renders nothing — and needs no query client at all', () => {
		// No QueryClientProvider: the gate is an early return, so the read is never
		// mounted and the host renders without one.
		const markup = renderToStaticMarkup(createElement(AuctionLotsHost, { q: 'card' }))
		expect(markup).toBe('')
	})

	test('with the index on it renders the row', () => {
		configureAuctionSearch({ provider: 'rabbithole' })
		const markup = renderWith(seededClient([lot()]))
		expect(markup).toContain('data-testid="widget-auction-lots-row"')
	})
})

describe('AuctionLotsHost row', () => {
	beforeEach(() => {
		configureAuctionSearch({ provider: 'rabbithole' })
	})

	test('renders one product card per lot, linked to the lot’s own page', () => {
		const markup = renderWith(seededClient([lot()]))

		expect(markup).toContain('data-testid="widget-auction-lots-row"')
		expect(markup).toContain('Auction lots')
		expect(markup).toContain('1 lot')
		expect(markup).toContain('href="/auctions"')

		// The lot is the app's ONE card, and its href is the lot's own page — the
		// `d` tag as the route param, disambiguated by the seller.
		expect(markup).toContain(`data-testid="widget-product-card-${COORDINATE}"`)
		expect(markup).toContain('Sealed Charizard')
		expect(markup).toContain(`href="/auctions/lot-1?seller=${SELLER}"`)
		expect(markup).toContain('class="zn-pc"')
	})

	test('states the lot’s own facts: live badge, top bid, bid count and clock', () => {
		const markup = renderWith(seededClient([lot()]))

		expect(markup).toContain('zn-badge')
		expect(markup).toContain('>Live<')
		// The top bid wins over the starting bid, in the card's own price line.
		expect(markup).toContain('2,500')
		expect(markup).toContain('sats')
		expect(markup).toContain('data-slot="auction-lot-notice"')
		expect(markup).toContain('3 bids')
		expect(markup).toContain('left')
	})

	test('marks an ended lot and states its clock as ended', () => {
		const markup = renderWith(seededClient([lot({ endsAt: Math.floor(Date.now() / 1000) - 10 })]))

		expect(markup).toContain('>Ended<')
		expect(markup).toContain('3 bids · Ended')
	})

	test('renders nothing when the index matched no lots', () => {
		expect(renderWith(seededClient([]))).toBe('')
	})
})

describe('auction lot mapping', () => {
	test('builds the lot page from the coordinate’s `d`, disambiguated by seller', () => {
		expect(auctionLotHref(lot())).toBe(`/auctions/lot-1?seller=${SELLER}`)
		// A `d` that itself carries a colon survives verbatim.
		expect(auctionLotHref(lot({ coordinate: `1440:${SELLER}:a:b` }))).toBe(`/auctions/a%3Ab?seller=${SELLER}`)
	})

	test('states the top bid once one exists, else the starting bid, else nothing', () => {
		expect(auctionLotBid(lot())).toBe(2500)
		expect(auctionLotBid(lot({ topBidTotal: null }))).toBe(1000)
		expect(auctionLotBid(lot({ topBidTotal: null, startingBid: null }))).toBeUndefined()
	})

	test('falls back to the create-derived end when no committed end is stated', () => {
		expect(auctionLotEndsAt(lot({ endsAt: null, createDerivedEndsAt: 1_800_000_000 }))).toBe(1_800_000_000)
		expect(auctionLotEndsAt(lot({ endsAt: null, createDerivedEndsAt: null }))).toBeNull()
	})

	test('states bids alone when the index stated no clock', () => {
		expect(auctionLotNotice(lot({ endsAt: null, createDerivedEndsAt: null }), 0)).toBe('3 bids')
		expect(auctionLotNotice(lot({ bidCount: 1, endsAt: null, createDerivedEndsAt: null }), 0)).toBe('1 bid')
	})
})
