/**
 * `arenaIndexRead.render.test.tsx` — the lots-index read hook and its provider
 * gate.
 *
 * The hook is the browser's only dial to the index, so the gate matters: with
 * the provider `local` (the default, and what an instance deployed before the
 * index publishes) the query must be disabled — no request at all — and the hook
 * must read `loading`, never an empty settled list. With the provider
 * `rabbithole` it reads the seeded summary frame and reports `settled`.
 *
 * Rendered with `react-dom/server` and a query client seeded with the read's own
 * key (the pattern `platform/web/browse/AuctionLotsHost.test.tsx` uses), so the
 * assertions need no network.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { auctionSearchQueryOptions, configureAuctionSearch, resetAuctionSearchConfig } from '@platform/web/browse/auctionSearchQuery'
import type { AuctionSearchResult, AuctionSummary } from '@platform/web/browse/rabbitholeAuctionsClient'
import { AUCTION_INDEX_LIST_LIMIT, useAuctionIndexRead } from './arenaIndexRead'

const SELLER = 'seller-alice'

function hit(overrides: Partial<AuctionSummary> = {}): AuctionSummary {
	return {
		coordinate: `1440:${SELLER}:lot-1`,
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
		createDerivedEndsAt: null,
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

function Probe() {
	const read = useAuctionIndexRead()
	return createElement('span', { 'data-testid': 'probe' }, `${read.status}|${read.hits === null ? 'null' : read.hits.length}`)
}

function renderWith(client: QueryClient): string {
	return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
}

let fetchCalls = 0
const realFetch = globalThis.fetch

beforeEach(() => {
	fetchCalls = 0
	globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
		fetchCalls += 1
		return realFetch(...args)
	}) as typeof fetch
	resetAuctionSearchConfig()
})

afterEach(() => {
	globalThis.fetch = realFetch
	resetAuctionSearchConfig()
})

describe('useAuctionIndexRead provider gate', () => {
	test('with the provider local the query is disabled: no dial, and the state stays loading', () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
		expect(renderWith(client)).toContain('loading|null')
		expect(fetchCalls).toBe(0)
	})

	test('with the provider rabbithole the seeded summary frame reads settled', () => {
		configureAuctionSearch({ provider: 'rabbithole' })
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
		client.setQueryData(
			auctionSearchQueryOptions({ limit: AUCTION_INDEX_LIST_LIMIT }).queryKey,
			result([hit(), hit({ coordinate: `1440:${SELLER}:lot-2` })]),
		)
		expect(renderWith(client)).toContain('settled|2')
		expect(fetchCalls).toBe(0)
	})
})
