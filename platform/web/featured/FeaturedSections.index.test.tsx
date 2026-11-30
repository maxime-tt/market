/**
 * `FeaturedSections.index.test.tsx` — the home **featured strip** with an index
 * as its source, for both of its commerce rows.
 *
 * The auctions row is a curated list of `1440:<seller>:<d>` coordinates, and the
 * read that resolves them is either the relay read or — when the host selected
 * the index — the index's summary frame. The products row is the same shape: a
 * curated list of `30402:<seller>:<d>` coordinates, resolved either by the relay
 * read or, with the products index configured, by `/resolve`. Both featured
 * queries are stubbed to one curated coordinate each, so each render turns only
 * on which read answered it.
 */
import { afterEach, describe, expect, test, mock } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { auctionSearchQueryOptions, configureAuctionSearch, resetAuctionSearchConfig } from '@platform/web/browse/auctionSearchQuery'
import type { AuctionSearchResult, AuctionSummary } from '@platform/web/browse/rabbitholeAuctionsClient'
import { configureBrowseSearch, resetBrowseSearchConfig } from '@platform/web/browse/browseQuery'

const SELLER = 'seller-alice'
const COORDINATE = `1440:${SELLER}:lot-1`

const PRODUCT_AUTHOR = 'a'.repeat(64)
const PRODUCT_COORDINATE = `30402:${PRODUCT_AUTHOR}:tee`

/** The product card host reaches for the router; this test is about the read, not the card. */
mock.module('@platform/web/products/ProductCardHost', () => ({
	ProductCardHost: ({ product }: { product: { tags: string[][] } }) =>
		createElement('div', { 'data-product': product.tags.find((tag) => tag[0] === 'd')?.[1] ?? 'no-d' }),
}))

mock.module('@platform/web/config/publicConfigQuery', () => ({
	useConfigQuery: () => ({ data: { appPublicKey: 'app-pubkey' } }),
}))

mock.module('@platform/web/featured/featuredQueries', () => ({
	useFeaturedProducts: () => ({ data: { featuredProducts: [PRODUCT_COORDINATE] } }),
	useFeaturedCollections: () => ({ data: null }),
	useFeaturedUsers: () => ({ data: null }),
	useFeaturedAuctions: () => ({ data: { featuredAuctions: [COORDINATE] } }),
}))

import { AUCTION_INDEX_LIST_LIMIT } from '@platform/web/auctions/relay/arenaIndexRead'
import { productCoordinateIndexQueryOptions } from '@platform/web/storefront/productIndexRead'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { FeaturedSections } from './FeaturedSections'

function hit(overrides: Partial<AuctionSummary> = {}): AuctionSummary {
	return {
		coordinate: COORDINATE,
		rootEventId: 'root-1',
		seller: SELLER,
		title: 'Sealed Charizard',
		imageUrl: null,
		startingBid: 1000,
		topBidTotal: null,
		bidCount: 0,
		admittedCount: 1,
		createAdmitted: true,
		endsAt: null,
		createDerivedEndsAt: Math.floor(Date.now() / 1000) + 3600,
		verdict: null,
		verdictCount: 0,
		updatedAt: 0,
		version: 1,
		relaysSeen: [],
		...overrides,
	}
}

function result(auctions: AuctionSummary[]): AuctionSearchResult {
	return { auctions, count: auctions.length, query: '', searchTimeMs: 3, configHash: 'hash-1', elapsedMs: 9 }
}

function seededClient(auctions: AuctionSummary[]): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	client.setQueryData(auctionSearchQueryOptions({ limit: AUCTION_INDEX_LIST_LIMIT }).queryKey, result(auctions))
	return client
}

function renderStrip(client: QueryClient): string {
	return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(FeaturedSections, {})))
}

afterEach(() => {
	resetAuctionSearchConfig()
	resetBrowseSearchConfig()
})

describe('the featured auctions strip source gate', () => {
	test('with the provider rabbithole the strip resolves the curated lot from the index', () => {
		configureAuctionSearch({ provider: 'rabbithole' })
		const markup = renderStrip(seededClient([hit()]))
		expect(markup).toContain('Featured Auctions')
		expect(markup).toContain('Sealed Charizard')
	})

	test('with the provider local the index is not the source: its seeded lot is not shown', () => {
		const markup = renderStrip(seededClient([hit()]))
		expect(markup).not.toContain('Sealed Charizard')
	})
})

/** The strip's client, seeded with the products index's answer for the curated coordinate. */
function seededProductsClient(event: NostrEventLike | null): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	client.setQueryData(productCoordinateIndexQueryOptions(PRODUCT_COORDINATE).queryKey, event)
	return client
}

function productListing(): NostrEventLike {
	return {
		id: 'e'.repeat(64),
		pubkey: PRODUCT_AUTHOR,
		kind: 30402,
		created_at: 1_700_000_000,
		content: '',
		tags: [
			['d', 'tee'],
			['title', 'Test Tee'],
		],
	}
}

describe('the featured products strip source gate', () => {
	test('with the products index the strip resolves the curated product from it', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const markup = renderStrip(seededProductsClient(productListing()))
		expect(markup).toContain('Featured Products')
		expect(markup).toContain('data-product="tee"')
	})

	test('with the provider local the index is not the source: its seeded product is not shown', () => {
		const markup = renderStrip(seededProductsClient(productListing()))
		expect(markup).not.toContain('data-product="tee"')
	})
})
