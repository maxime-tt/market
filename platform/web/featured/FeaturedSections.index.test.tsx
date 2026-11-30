/**
 * `FeaturedSections.index.test.tsx` — the home **featured auctions** strip with
 * the lots index as its source.
 *
 * The strip is a curated list of `1440:<seller>:<d>` coordinates, and the read
 * that resolves them is either the relay read or — when the host selected the
 * index — the index's summary frame. The featured queries are stubbed to one
 * curated coordinate so the render turns only on which read answered it.
 */
import { afterEach, describe, expect, test, mock } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { auctionSearchQueryOptions, configureAuctionSearch, resetAuctionSearchConfig } from '@platform/web/browse/auctionSearchQuery'
import type { AuctionSearchResult, AuctionSummary } from '@platform/web/browse/rabbitholeAuctionsClient'

const SELLER = 'seller-alice'
const COORDINATE = `1440:${SELLER}:lot-1`

mock.module('@platform/web/config/publicConfigQuery', () => ({
	useConfigQuery: () => ({ data: { appPublicKey: 'app-pubkey' } }),
}))

mock.module('@platform/web/featured/featuredQueries', () => ({
	useFeaturedProducts: () => ({ data: null }),
	useFeaturedCollections: () => ({ data: null }),
	useFeaturedUsers: () => ({ data: null }),
	useFeaturedAuctions: () => ({ data: { featuredAuctions: [COORDINATE] } }),
}))

import { AUCTION_INDEX_LIST_LIMIT } from '@platform/web/auctions/relay/arenaIndexRead'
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
