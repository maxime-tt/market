import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { testLabelActions } from '@platform/web/config/testLabelsStore'
import {
	createEventReadContext,
	streamFromFetch,
	type EventFilter,
	type EventReadContext,
	type NostrEventLike,
} from '@sdk/core'
import { getRawEventStore } from '@platform/web/applesauceReadContext'
import { invalidateTestLabelCache, setCachedTestLabel } from '@platform/web/config/testLabelsBinding'
import {
	fetchProductsBySearch,
	fetchProductsBySearchWithSellers,
	productReadSeam,
	productsSearchQueryOptions,
} from '@platform/web/products/productQuery'

/**
 * ADR-0009 regression: the seller-name half of product search is a browsing
 * surface too.
 *
 * `fetchProductsBySearchWithSellers` merges two reads:
 *   1. NIP-50 product hits, gated by `fetchProductsBySearch`;
 *   2. the matching sellers' catalogues, fetched through `fetchProductsByPubkey`
 *      — which is deliberately UNGATED, because the same read serves the seller
 *      profile and the owner dashboard, where a labeled item must stay visible.
 *
 * Before the merged-set gate, a test-labeled product whose *seller name* matched
 * the query came back in search results, contradicting the ADR's "hidden from
 * browsing, search and collections" promise and the copy the mark/unmark
 * dialogs show the labeler.
 *
 * Stub boundary: `productReadSeam` (the module's applesauce read seam) answers
 * every relay read in memory, plus a rejecting global fetch so NIP-11 relay
 * discovery stays offline (ADR-0005). Label truth is seeded through
 * `setCachedTestLabel` for EVERY coordinate the search can return: with all
 * coordinates cache-fresh, `fetchTestLabels` resolves from cache and never
 * reaches the relay or the admin/editor settings reads.
 */

const SELLER_PUBKEY = 'a'.repeat(64)
const OTHER_SELLER_PUBKEY = 'b'.repeat(64)
const LABELER_PUBKEY = 'c'.repeat(64)

const DIRECT_HIT_D = 'direct-hit'
const SELLER_TEST_D = 'seller-test-item'
const SELLER_REAL_D = 'seller-real-item'

const DIRECT_HIT_COORD = `30402:${OTHER_SELLER_PUBKEY}:${DIRECT_HIT_D}`
const SELLER_TEST_COORD = `30402:${SELLER_PUBKEY}:${SELLER_TEST_D}`
const SELLER_REAL_COORD = `30402:${SELLER_PUBKEY}:${SELLER_REAL_D}`

const SEARCH_QUERY = 'alice'

const makeProduct = (params: { id: string; pubkey: string; dTag: string; title?: string }): NostrEventLike => {
	const tags: string[][] = [
		['d', params.dTag],
		['title', params.title ?? params.dTag],
		// `isProductInStock` treats a missing or non-positive stock as out of stock.
		['stock', '5'],
	]
	return {
		id: params.id,
		kind: 30402,
		pubkey: params.pubkey,
		created_at: 1_700_000_000,
		content: '',
		tags,
		tagValue: (name: string) => tags.find((tag) => tag[0] === name)?.[1],
	} as unknown as NostrEventLike
}

const makeProfile = (pubkey: string): NostrEventLike =>
	({
		id: 'profile-' + pubkey.slice(0, 8),
		kind: 0,
		pubkey,
		created_at: 1_700_000_000,
		content: '',
		tags: [],
		tagValue: () => undefined,
	}) as unknown as NostrEventLike

const DIRECT_HIT = makeProduct({ id: '1'.repeat(64), pubkey: OTHER_SELLER_PUBKEY, dTag: DIRECT_HIT_D })
const SELLER_TEST_ITEM = makeProduct({ id: '2'.repeat(64), pubkey: SELLER_PUBKEY, dTag: SELLER_TEST_D })
const SELLER_REAL_ITEM = makeProduct({ id: '3'.repeat(64), pubkey: SELLER_PUBKEY, dTag: SELLER_REAL_D })

/** The exact result set every case in this file operates on. */
const ALL_COORDINATES = [DIRECT_HIT_COORD, SELLER_TEST_COORD, SELLER_REAL_COORD]
const UNGATED_IDS = [DIRECT_HIT.id, SELLER_TEST_ITEM.id, SELLER_REAL_ITEM.id]

/** NIP-50 adds `search` to a filter; the SDK's structural filter type has no field for it. */
type SearchableFilter = EventFilter & { search?: string }

// --- stub plumbing ---

const realFetch = globalThis.fetch
const realBoundedFetch = productReadSeam.boundedFetch
const realApp = productReadSeam.app

/** Catalogue returned for the by-author read the seller expansion performs. */
let sellerCatalogue: NostrEventLike[] = []
let byAuthorFilters: EventFilter[] = []
let directSearchHits: NostrEventLike[] = [DIRECT_HIT]

/** The in-memory relay answer for every read the search opens, by filter. */
const stubRelayFetch = async (filters: readonly EventFilter[]): Promise<NostrEventLike[]> => {
	const filter: SearchableFilter = filters[0] ?? {}
	// Only the by-author product read is stubbed; label/deletion reads yield nothing.
	if (filter.kinds?.includes(30402) && filter.authors?.length) {
		byAuthorFilters.push(filter)
		return sellerCatalogue
	}
	// Search queries (kind 30402 with a search term) return the direct hits.
	if (filter.kinds?.includes(30402) && filter.search) return directSearchHits
	// Profile search (kind 0) returns the matching seller profile.
	if (filter.kinds?.includes(0) && filter.search) return [makeProfile(SELLER_PUBKEY)]
	return []
}

/** The app-wide read port over the same store the real seam uses, with the fake transport. */
const inMemoryContext = (): EventReadContext<NostrEventLike> =>
	createEventReadContext({ store: getRawEventStore(), stream: streamFromFetch(getRawEventStore(), stubRelayFetch) })

/**
 * Seed label truth for the whole coordinate set. `setCachedTestLabel(coord, null)`
 * is the "known unlabeled" answer — it keeps every coordinate cache-fresh so the
 * resolution path stays offline, and it is what makes `isLoaded` true.
 */
const seedLabels = (labeled: string[] = []) => {
	for (const coordinate of ALL_COORDINATES) {
		setCachedTestLabel(coordinate, labeled.includes(coordinate) ? { eventId: `label-${coordinate}`, labelerPubkey: LABELER_PUBKEY } : null)
	}
}

beforeEach(() => {
	sellerCatalogue = [SELLER_TEST_ITEM, SELLER_REAL_ITEM]
	byAuthorFilters = []
	directSearchHits = [DIRECT_HIT]

	// NIP-11 discovery probes relays over HTTP; the unit suite must stay offline.
	globalThis.fetch = (() => Promise.reject(new Error('ADR-0005: unit tests make no network calls'))) as unknown as typeof fetch

	productReadSeam.boundedFetch = async (_relayUrls, _deadlineMs, filters) => stubRelayFetch(filters)
	productReadSeam.app = inMemoryContext

	testLabelActions.clearLabels()
	invalidateTestLabelCache()
})

afterEach(() => {
	productReadSeam.boundedFetch = realBoundedFetch
	productReadSeam.app = realApp
	globalThis.fetch = realFetch
	testLabelActions.clearLabels()
	invalidateTestLabelCache()
})

const ids = (events: NostrEventLike[]) => events.map((event) => event.id)

describe('fetchProductsBySearchWithSellers — the seller-name half is gated (ADR-0009)', () => {
	test('excludes a test-labeled product reached through the seller match', async () => {
		seedLabels([SELLER_TEST_COORD])

		const results = await fetchProductsBySearchWithSellers(SEARCH_QUERY, 20)

		// The regression: this item used to come back via fetchProductsByPubkey.
		expect(ids(results)).not.toContain(SELLER_TEST_ITEM.id)
		expect(testLabelActions.isTestLabeled(SELLER_TEST_COORD)).toBe(true)
	})

	test('keeps the seller’s unlabeled products and the direct NIP-50 hit', async () => {
		seedLabels([SELLER_TEST_COORD])

		const results = await fetchProductsBySearchWithSellers(SEARCH_QUERY, 20)

		expect(ids(results)).toContain(DIRECT_HIT.id)
		expect(ids(results)).toContain(SELLER_REAL_ITEM.id)
		expect(ids(results)).toHaveLength(2)
	})

	test('the by-author read itself stays ungated — the profile path still sees labeled items', async () => {
		seedLabels([SELLER_TEST_COORD])

		await fetchProductsBySearchWithSellers(SEARCH_QUERY, 20)

		// The gate is re-applied on the merged search set; the source read must
		// keep handing the labeled item back so profile/dashboard still show it.
		expect(byAuthorFilters.some((filter) => filter.authors?.includes(SELLER_PUBKEY))).toBe(true)
		expect(sellerCatalogue.map((event) => event.id)).toContain(SELLER_TEST_ITEM.id)
	})

	test('the show-test-listings toggle still reveals the labeled seller product', async () => {
		seedLabels([SELLER_TEST_COORD])
		testLabelActions.setShowTestListings(true)

		const results = await fetchProductsBySearchWithSellers(SEARCH_QUERY, 20)

		expect(ids(results)).toContain(SELLER_TEST_ITEM.id)
		expect(ids(results)).toHaveLength(3)
	})

	test('an unlabeled search returns every merged result (no over-filtering)', async () => {
		seedLabels()

		const results = await fetchProductsBySearchWithSellers(SEARCH_QUERY, 20)

		expect(ids(results)).toEqual(UNGATED_IDS)
	})

	test('the limit applies after gating, so gated items never consume slots', async () => {
		seedLabels([SELLER_TEST_COORD])

		const results = await fetchProductsBySearchWithSellers(SEARCH_QUERY, 2)

		// Two results survive the gate; a pre-gate slice would have kept a slot
		// for the excluded item and returned only the direct hit.
		expect(ids(results)).toEqual([DIRECT_HIT.id, SELLER_REAL_ITEM.id])
	})

	test('an empty query short-circuits without touching the relay', async () => {
		seedLabels()

		const results = await fetchProductsBySearchWithSellers('   ', 20)

		expect(results).toEqual([])
		expect(byAuthorFilters).toHaveLength(0)
	})
})

describe('product text search results', () => {
	test('does not expand a matching seller name into the seller catalogue', async () => {
		seedLabels()

		const searchQuery = productsSearchQueryOptions(SEARCH_QUERY, 20)
		const results = await searchQuery.queryFn!({} as never)

		expect(ids(results)).toEqual([DIRECT_HIT.id])
		expect(byAuthorFilters).toHaveLength(0)
	})

	test('direct product search returns only the relay text matches', async () => {
		seedLabels()

		const results = await fetchProductsBySearch(SEARCH_QUERY, 20)

		expect(ids(results)).toEqual([DIRECT_HIT.id])
		expect(byAuthorFilters).toHaveLength(0)
	})
})

describe('fetchProductsBySearchWithSellers — gate fidelity vs the direct half', () => {
	test('a test-labeled direct NIP-50 hit is excluded as well', async () => {
		seedLabels([DIRECT_HIT_COORD])

		const results = await fetchProductsBySearchWithSellers(SEARCH_QUERY, 20)

		expect(ids(results)).not.toContain(DIRECT_HIT.id)
		expect(ids(results)).toEqual([SELLER_TEST_ITEM.id, SELLER_REAL_ITEM.id])
	})

	test('a coordinate returned by both halves is deduplicated, then dropped once', async () => {
		seedLabels([SELLER_TEST_COORD])
		// The direct NIP-50 half also returns the seller's labeled item.
		directSearchHits = [SELLER_TEST_ITEM, DIRECT_HIT]

		const results = await fetchProductsBySearchWithSellers(SEARCH_QUERY, 20)

		expect(ids(results)).not.toContain(SELLER_TEST_ITEM.id)
		expect(ids(results)).toEqual([DIRECT_HIT.id, SELLER_REAL_ITEM.id])
	})

	test('a labeled item is still returned when the label is not applied (fail open)', async () => {
		// No seeded label state at all: the store is "not loaded", so the filter
		// must be a no-op rather than hiding items on missing data.
		const results = await fetchProductsBySearchWithSellers(SEARCH_QUERY, 20)

		expect(ids(results)).toEqual(UNGATED_IDS)
	})
})
