/**
 * `StorefrontBlockSlots.index.test.tsx` — the storefront `AuctionList` block with
 * the **lots index** as its source.
 *
 * The storefront's auction blocks gained a second source behind one seam
 * (`useAuctionBlockSource` / `blockAuctionList` in `auctionListRead.ts`). This
 * file renders the block the home page actually mounts and checks both sides of
 * the gate: with the provider `rabbithole` the block paints the index's lots;
 * with the provider `local` — the default — it does **not**, because the relay
 * read is its source and no relay has answered.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { auctionSearchQueryOptions, configureAuctionSearch, resetAuctionSearchConfig } from '@platform/web/browse/auctionSearchQuery'
import type { AuctionSearchResult, AuctionSummary } from '@platform/web/browse/rabbitholeAuctionsClient'
import { AUCTION_INDEX_LIST_LIMIT } from '@platform/web/auctions/relay/arenaIndexRead'
import { storefrontBlockSlots } from './StorefrontBlockSlots'

const SELLER = 'seller-alice'
const COORDINATE = `1440:${SELLER}:lot-1`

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

/** A cache seeded with the index read's own key, so the render needs no network. */
function seededClient(auctions: AuctionSummary[]): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	client.setQueryData(auctionSearchQueryOptions({ limit: AUCTION_INDEX_LIST_LIMIT }).queryKey, result(auctions))
	return client
}

const PROPS = {
	title: 'Closing soon',
	source: 'all' as const,
	auctionCoordinates: [],
	limit: 6,
	emptyMessage: 'Nothing closing right now.',
	sort: 'ending' as const,
}

/** The slot map's `AuctionList` entry; the map types every slot as optional. */
const AuctionListSlot = storefrontBlockSlots.AuctionList!

function renderBlock(client: QueryClient): string {
	return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AuctionListSlot, PROPS)))
}

afterEach(() => {
	resetAuctionSearchConfig()
})

describe('the storefront AuctionList block source gate', () => {
	test('with the provider rabbithole the block paints the index’s lots', () => {
		configureAuctionSearch({ provider: 'rabbithole' })
		const markup = renderBlock(seededClient([hit()]))
		expect(markup).toContain('Sealed Charizard')
		expect(markup).toContain('/auctions/lot-1')
	})

	test('with the provider local the index is not the source: its seeded lots are not shown', () => {
		const markup = renderBlock(seededClient([hit()]))
		// The relay read is the source, and it has not answered — so the block is
		// loading from relays, never showing the index's seeded lot.
		expect(markup).not.toContain('Sealed Charizard')
		expect(markup).toContain('Reading auctions from relays…')
	})
})
