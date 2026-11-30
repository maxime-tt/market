/**
 * platform/web/browse/browseQuery.test.ts — The browse search provider switch.
 *
 * The switch is one config point (`configureBrowseSearch`), defaulting to the
 * local event-store stream. These tests pin:
 * - the **default is local** (no configuration changes behaviour);
 * - the **RabbitHole provider** answers the query and its `partial` verdict
 *   reaches the result as the relay-failure state (failed relays in `pending`);
 * - the **fallback**: an unreachable / failing RabbitHole provider degrades to
 *   the local stream (the provider stubbed to throw), and a caller abort is
 *   propagated, not retried locally.
 *
 * The read seam (`getReadContext`) is stubbed via `mock.module` so the local
 * path is deterministic (the registry is per-file under `bun test --isolate`,
 * which the gate battery uses). The RabbitHole provider uses the **global**
 * `fetch` (no `fetchImpl` is threaded from the query), so that is stubbed here
 * and restored afterwards.
 */

import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { productKeys } from '@sdk/core/query/queryKeyFactory'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import type { EventFilter } from '@sdk/core/event-store/filter'
import type { EventStreamItem } from '@sdk/core/event-store/read'

// Stub the read seam BEFORE importing browseQuery — bun's mock.module registry
// is consulted at import time and intercepts browseQuery's relative
// `../readContext` import (verified). Per-file under `--isolate`.
const localEvents: NostrEventLike[] = [
	{
		id: 'local-mug',
		// A different author from the seller-listings fixtures: the seller read
		// filters by author, and the stub now honours that filter.
		pubkey: 'd'.repeat(64),
		kind: 30402,
		created_at: 1_700_000_000,
		content: 'A local ceramic mug.',
		tags: [
			['d', 'local-mug'],
			['title', 'Ceramic Mug'],
			['price', '1500', 'SATS'],
		],
	},
]

let localStreamCalls = 0
/** The filters the last stream was opened with (asserted by the seller-listings tests). */
let lastStreamFilters: readonly EventFilter[] = []
/** Extra events the stub stream yields after the canned local ones (per-test, cleared in afterEach). */
let extraStreamEvents: NostrEventLike[] = []
/** Event ids the stub store reports as deleted (NIP-09), plus the deletions the lookup `fetch` returns. */
let deletedEventIds: Record<string, true> = {}
let deletionEvents: NostrEventLike[] = []

mock.module('@platform/web/readContext', () => ({
	getReadContext: () => ({
		stream: async function* (filters: readonly EventFilter[]): AsyncIterable<EventStreamItem<NostrEventLike>> {
			localStreamCalls++
			lastStreamFilters = filters
			// The seam applies an `authors` filter; the stub does too, so a read for
			// one seller cannot be handed another author's events.
			const authors = new Set(filters.flatMap((filter) => filter.authors ?? []))
			for (const event of [...localEvents, ...extraStreamEvents]) {
				if (authors.size > 0 && !authors.has(event.pubkey)) continue
				yield { type: 'event', event }
			}
			yield { type: 'caught-up', info: { eose: ['wss://local'], pending: [], complete: true } }
		},
		fetch: async (filters: readonly EventFilter[]) => {
			// The only remaining `fetch` is the NIP-09 deletion lookup (`#e`); the
			// search and seller reads are streams.
			return filters.some((filter) => filter['#e']) ? deletionEvents : []
		},
		store: {
			add: async (event: NostrEventLike) => ({ status: 'added' as const, event }),
			isDeleted: (event: NostrEventLike) => deletedEventIds[event.id] === true,
		},
	}),
}))

import {
	browseCategoryTilesQueryOptions,
	browseSearchQueryOptions,
	CATEGORY_TILES_SAMPLE_LIMIT,
	configureBrowseSearch,
	fetchSellerListings,
	getBrowseSearchProgress,
	getBrowseSearchProvider,
	resetBrowseSearchConfig,
	sampleImageQueryOptions,
	type BrowseSearchResult,
	type IndexCategoryCounts,
} from './browseQuery'

// ---------------------------------------------------------------------------
// The RabbitHole global-fetch stub
// ---------------------------------------------------------------------------

const rhEvent: NostrEventLike = {
	id: 'rh-mug',
	pubkey: 'c'.repeat(64),
	kind: 30402,
	created_at: 1_700_000_000,
	content: 'A rabbithole mug.',
	tags: [
		['d', 'rh-mug'],
		['title', 'Ceramic Mug'],
		['price', '999', 'SATS'],
	],
}

function ndjsonResponse(lines: string[]): Response {
	const encoder = new TextEncoder()
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`))
			controller.close()
		},
	})
	return new Response(body, { status: 200, headers: { 'content-type': 'application/x-ndjson' } })
}

function rhOutcome(status: 'complete' | 'partial', answered: string[], failed: string[]): string {
	return JSON.stringify({
		type: 'outcome',
		status,
		outcome: { relaysQueried: [...answered, ...failed], relaysAnswered: answered, relaysFailed: failed, deadlineHit: status === 'partial' },
	})
}

const realFetch = globalThis.fetch
let fetchStub: typeof fetch | null = null

/**
 * The client the queryFn writes into. React Query hands the query its own
 * `client`; the helper threads a real one so the cache-write path the search
 * read uses is exercised rather than skipped.
 */
let queryClient: QueryClient

async function runQueryFn(query: string, signal?: AbortSignal): Promise<BrowseSearchResult> {
	const options = browseSearchQueryOptions(query, 100)
	return await options.queryFn!({
		signal: signal ?? new AbortController().signal,
		client: queryClient,
	} as Parameters<NonNullable<typeof options.queryFn>>[0])
}

/** Run the index category-tiles read's own queryFn (React Query is what honours `enabled`). */
async function runCategoryTilesQuery(enabled = true): Promise<IndexCategoryCounts> {
	const options = browseCategoryTilesQueryOptions(enabled)
	return await options.queryFn!({
		signal: new AbortController().signal,
		client: queryClient,
	} as Parameters<NonNullable<typeof options.queryFn>>[0])
}

beforeEach(() => {
	resetBrowseSearchConfig()
	localStreamCalls = 0
	fetchStub = null
	lastStreamFilters = []
	extraStreamEvents = []
	deletedEventIds = {}
	deletionEvents = []
	queryClient = new QueryClient()
})

afterEach(() => {
	resetBrowseSearchConfig()
	globalThis.fetch = realFetch
})

/** A stub fetch: a subset of the real signature (tests call it with a URL + init at most). */
type FetchStub = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/** Point the RabbitHole provider (global fetch) at a canned behaviour. */
function stubFetch(fetchImpl: FetchStub): void {
	fetchStub = fetchImpl as typeof fetch
	globalThis.fetch = fetchImpl as typeof fetch
}

describe('browse search provider switch', () => {
	test('defaults to the local stream — no configuration, no RabbitHole fetch', async () => {
		expect(getBrowseSearchProvider()).toBe('local')
		// A spy that would fail the test if the local path ever called fetch.
		stubFetch(async () => {
			throw new Error('the local provider must not fetch')
		})

		const result = await runQueryFn('ceramic mug')
		expect(result.products.map((p) => p.id)).toEqual(['local-mug'])
		expect(result.eose).toEqual(['wss://local'])
		expect(localStreamCalls).toBe(1)
	})

	test('the local provider states an empty unavailable, synthesised relays and whole-page facts', async () => {
		// A caller renders the footnote/disclosure footer from these fields, so
		// the local stream must STATE them (empty is a statement) rather than
		// leave a caller guessing. It verifies every listing it returns, so
		// `unavailable` is empty; its bounded stream is the whole set.
		const result = await runQueryFn('ceramic mug')

		expect(result.unavailable).toEqual([])
		expect(result.relays).toEqual([{ relay: 'wss://local', state: 'answered' }])
		expect(result.candidateCount).toBe(1)
		expect(result.pageRows).toBe(1)
		expect(result.overflowCount).toBe(0)
	})

	test('switching to rabbithole answers from the streamed NDJSON, not the local stream', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		stubFetch(async () =>
			ndjsonResponse([
				JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
				JSON.stringify({ type: 'event', event: rhEvent }),
				rhOutcome('complete', ['wss://a'], []),
			]),
		)

		const result = await runQueryFn('ceramic mug')
		expect(result.products.map((p) => p.id)).toEqual(['rh-mug'])
		expect(result.eose).toEqual(['wss://a'])
		expect(localStreamCalls).toBe(0) // the local stream was not consulted
	})

	test('carries the frame’s rows through to the settled result, in the frame’s own order', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const sellerPubkey = 'b'.repeat(64)
		const listingHit = {
			type: 'listing',
			coordinate: `30402:${'c'.repeat(64)}:rh-mug`,
			event_id: 'rh-mug',
			title: 'Ceramic Mug',
			pubkey: 'c'.repeat(64),
			price_amount: 999,
			currency: 'SATS',
			category_tags: [],
			relays_seen: ['wss://a'],
		}
		stubFetch(async () =>
			ndjsonResponse([
				JSON.stringify({
					type: 'search',
					candidateCount: 2,
					hits: [
						listingHit,
						{
							type: 'seller',
							pubkey: sellerPubkey,
							name: 'kiln',
							display_name: 'Kiln & Co',
							listing_count: 4,
							// A scope row is a product row: with no sample it states no
							// row of its own, so this one carries one.
							sample: [{ ...listingHit, event_id: 'rh-bowl', coordinate: `30402:${'c'.repeat(64)}:rh-bowl`, title: 'Ceramic Bowl' }],
						},
					],
				}),
				JSON.stringify({ type: 'event', event: rhEvent }),
				rhOutcome('complete', ['wss://a'], []),
			]),
		)

		const result = await runQueryFn('ceramic mug')

		// The page the service interleaved, not a grid re-derived from the
		// delivered payloads: one product row, then the seller's scope row.
		expect(result.rows?.map((row) => row.kind)).toEqual(['product', 'scope'])
		expect(result.rows?.[1]).toMatchObject({ kind: 'scope', scope: 'seller', title: 'Kiln & Co', href: `/profile/${sellerPubkey}` })
		// The listings still settle as products, as they always did.
		expect(result.products.map((p) => p.id)).toEqual(['rh-mug'])
	})

	test('the local stream states no rows — a host renders its products as single cards', async () => {
		const result = await runQueryFn('ceramic mug')
		expect(result.products.map((p) => p.id)).toEqual(['local-mug'])
		expect(result.rows).toBeUndefined()
	})

	test('with no configured base URL the browser uses the same-origin proxy, never loopback', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const requestedUrls: string[] = []
		stubFetch(async (input: RequestInfo | URL) => {
			requestedUrls.push(String(input))
			return ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] }), rhOutcome('complete', [], [])])
		})

		await runQueryFn('ceramic mug')
		expect(requestedUrls).toEqual(['/api/browse-search/search'])
	})

	test('a configured base URL is honoured end to end (config → client)', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		const requestedUrls: string[] = []
		stubFetch(async (input: RequestInfo | URL) => {
			requestedUrls.push(String(input))
			return ndjsonResponse([
				JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
				JSON.stringify({ type: 'event', event: rhEvent }),
				rhOutcome('complete', ['wss://a'], []),
			])
		})

		const result = await runQueryFn('ceramic mug')
		// The same-origin proxy path the host publishes — never the loopback address.
		expect(requestedUrls).toEqual(['/api/browse-search/search'])
		expect(result.products.map((p) => p.id)).toEqual(['rh-mug'])
		expect(localStreamCalls).toBe(0)
	})

	test('a rabbithole partial verdict reaches the result as the relay-failure state', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		stubFetch(async () =>
			ndjsonResponse([
				JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
				JSON.stringify({ type: 'event', event: rhEvent }),
				rhOutcome('partial', ['wss://a'], ['wss://b']),
			]),
		)

		const result = await runQueryFn('ceramic mug')
		expect(result.products.map((p) => p.id)).toEqual(['rh-mug'])
		// partial is never flattened: the failed relay is in `pending`.
		expect(result.eose).toEqual(['wss://a'])
		expect(result.pending).toEqual(['wss://b'])
		expect(localStreamCalls).toBe(0)
	})

	test('an unreachable rabbithole provider falls back to the local stream', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		// The provider stubbed to throw (the service is down / unreachable).
		stubFetch(async () => {
			throw new TypeError('fetch failed')
		})

		const result = await runQueryFn('ceramic mug')
		// Degrades to the v1 (local) result, not an error.
		expect(result.products.map((p) => p.id)).toEqual(['local-mug'])
		expect(result.eose).toEqual(['wss://local'])
		expect(localStreamCalls).toBe(1)
	})

	test('a mid-stream rabbithole error frame falls back to the local stream', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const encoder = new TextEncoder()
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'event', event: rhEvent })}\n`))
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'error', message: 'relay exploded', code: 'E5' })}\n`))
				controller.close()
			},
		})
		stubFetch(async () => new Response(body, { status: 200 }))

		const result = await runQueryFn('ceramic mug')
		expect(result.products.map((p) => p.id)).toEqual(['local-mug'])
		expect(localStreamCalls).toBe(1)
	})

	test('an HTTP-level rabbithole failure falls back to the local stream', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		stubFetch(async () => new Response('service unavailable', { status: 503 }))

		const result = await runQueryFn('ceramic mug')
		expect(result.products.map((p) => p.id)).toEqual(['local-mug'])
		expect(localStreamCalls).toBe(1)
	})

	test('a caller abort is propagated, not retried locally', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const controller = new AbortController()
		controller.abort() // already aborted before the query runs
		stubFetch(async (_url, init) => {
			if ((init as RequestInit).signal?.aborted) throw new DOMException('Aborted', 'AbortError')
			return ndjsonResponse([])
		})

		await expect(runQueryFn('ceramic mug', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
		expect(localStreamCalls).toBe(0) // an abort is not a fallback
	})

	test('a category browses as a KEYWORD — the term is sent, and no filter is', async () => {
		// The owner's ruling: `See all →` writes its value as the term, not as a
		// `category_tags` filter. The service searches `all_tags` alongside the
		// title and the body, so the category's listings are still reached — and
		// relevance ranking orders what the exact-match filter used to narrow.
		configureBrowseSearch({ provider: 'rabbithole' })
		const sent = { body: null as Record<string, unknown> | null }
		stubFetch(async (_url, init) => {
			sent.body = JSON.parse((init as RequestInit).body as string)
			return ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] }), rhOutcome('complete', [], [])])
		})

		await runQueryFn('pottery')
		expect(sent.body).toMatchObject({ q: 'pottery' })
		expect(sent.body).not.toHaveProperty('filters')
	})

	test('the local stream collapses a family to ONE row, preferring the parent', async () => {
		// The parent is last in arrival order; the collapse must still pick it
		// over its three children, and the term filter is unchanged (child titles
		// match the query too).
		extraStreamEvents = familyEvents()

		const result = await runQueryFn('trail runner')
		expect(result.products).toHaveLength(1)
		expect(result.products[0]?.id).toBe('trail-runner')
		expect(result.products[0]?.familyRole).toBe('parent')
		expect(result.products[0]?.variantCount).toBe(3)
	})
})

// ---------------------------------------------------------------------------
// The product cache a card's detail link resolves against
// ---------------------------------------------------------------------------

/**
 * A card's link names a listing by its address code, and the detail page
 * resolves that code by walking the product query cache — its own relay scan
 * reads only the app's relays, so it cannot see a listing the index found on a
 * seller's relay. Measured: a card whose image rendered (so its relay payload
 * HAD arrived) navigated to "Product Not Found". Seeding the cache with the
 * payloads the read painted is what makes that link resolvable.
 */
describe('browse search seeds the product cache', () => {
	/** A second real payload, so the test can tell N writes from one. */
	const rhBowl: NostrEventLike = {
		id: 'rh-bowl',
		pubkey: 'c'.repeat(64),
		kind: 30402,
		created_at: 1_700_000_000,
		content: 'A rabbithole bowl.',
		tags: [
			['d', 'rh-bowl'],
			['title', 'Ceramic Bowl'],
			['price', '500', 'SATS'],
		],
	}

	/** A slim index hit, as the service states it — no content, no tags. */
	function indexHit(id: string, title: string): Record<string, unknown> {
		return {
			coordinate: `30402:${'c'.repeat(64)}:${id}`,
			event_id: id,
			title,
			pubkey: 'c'.repeat(64),
			price_amount: 999,
			currency: 'SATS',
			category_tags: [],
			relays_seen: ['wss://a'],
			has_image: true,
			created_at: 1_700_000_000,
		}
	}

	test('caches each delivered relay payload under the product detail key', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		stubFetch(async () =>
			ndjsonResponse([
				JSON.stringify({ type: 'search', candidateCount: 2, hits: [] }),
				JSON.stringify({ type: 'event', event: rhEvent }),
				JSON.stringify({ type: 'event', event: rhBowl }),
				rhOutcome('complete', ['wss://a'], []),
			]),
		)

		await runQueryFn('ceramic mug')

		// The SAME key the detail read uses, so `cachedEvents()` finds them.
		expect(queryClient.getQueryData<NostrEventLike>(productKeys.details('rh-mug'))).toEqual(rhEvent)
		expect(queryClient.getQueryData<NostrEventLike>(productKeys.details('rh-bowl'))).toEqual(rhBowl)
		// Both live under `productKeys.all` — the prefix the code resolver walks.
		expect(queryClient.getQueryCache().findAll({ queryKey: productKeys.all })).toHaveLength(2)
	})

	test('never caches an index-restated hit that no relay delivered', async () => {
		// `ghost-mug` is painted from the index and never arrives as a payload.
		// A slim hit has no content or tags, so caching it would seed the product
		// cache with a listing no reader accepts — a detail page for a listing
		// that cannot be parsed.
		configureBrowseSearch({ provider: 'rabbithole' })
		stubFetch(async () =>
			ndjsonResponse([
				JSON.stringify({
					type: 'search',
					candidateCount: 2,
					hits: [indexHit('rh-mug', 'Ceramic Mug'), indexHit('ghost-mug', 'Ghost Mug')],
				}),
				JSON.stringify({ type: 'event', event: rhEvent }),
				rhOutcome('complete', ['wss://a'], []),
			]),
		)

		const result = await runQueryFn('ceramic mug')

		// The settled grid is the relay's answer alone; the ghost row is demoted
		// out of it and reported as unverified instead.
		expect(result.products.map((product) => product.id)).toEqual(['rh-mug'])
		expect(result.unavailable?.map((listing) => listing.coordinate)).toEqual([`30402:${'c'.repeat(64)}:ghost-mug`])
		expect(queryClient.getQueryData<NostrEventLike>(productKeys.details('rh-mug'))).toEqual(rhEvent)
		expect(queryClient.getQueryData(productKeys.details('ghost-mug'))).toBeUndefined()
	})

	test('a read cut before its verdict still seeds the payloads it delivered', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		stubFetch(async () =>
			ndjsonResponse([
				JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
				JSON.stringify({ type: 'event', event: rhEvent }),
				// The stream ends without its outcome frame: the products shown
				// are real, so their cards must still resolve.
			]),
		)

		const result = await runQueryFn('ceramic mug')

		expect(result.incomplete?.reason).toBe('truncated')
		expect(queryClient.getQueryData<NostrEventLike>(productKeys.details('rh-mug'))).toEqual(rhEvent)
	})
})

// ---------------------------------------------------------------------------

// The seller profile's list read (frame YcjyRPZbVo)
// ---------------------------------------------------------------------------

/** An in-stock, visible listing for the seller the tests read. */
function listingEvent(id: string, extraTags: string[][] = []): NostrEventLike {
	return {
		id,
		pubkey: 'b'.repeat(64),
		kind: 30402,
		created_at: 1_700_000_000,
		content: '',
		tags: [['d', id], ['title', `Listing ${id}`], ['price', '2100', 'SATS'], ['stock', '3'], ...extraTags],
	}
}

const FAMILY_PUBKEY = 'b'.repeat(64)
const FAMILY_ADDRESS = `30402:${FAMILY_PUBKEY}:trail-runner`

/** A `type=variable` parent, in stock so the seller `purchasable` read keeps it. */
function familyParentEvent(): NostrEventLike {
	return {
		id: 'family-parent',
		pubkey: FAMILY_PUBKEY,
		kind: 30402,
		created_at: 1_700_000_000,
		content: '',
		tags: [
			['d', 'trail-runner'],
			['type', 'variable'],
			['title', 'Trail Runner'],
			['price', '100', 'SATS'],
			['stock', '5'],
		],
	}
}

/** A `type=variation` child of the parent above. */
function familyChildEvent(size: number): NostrEventLike {
	return {
		id: `family-child-${size}`,
		pubkey: FAMILY_PUBKEY,
		kind: 30402,
		created_at: 1_700_000_000,
		content: '',
		tags: [
			['d', `trail-runner-${size}`],
			['type', 'variation'],
			['a', FAMILY_ADDRESS],
			['spec', 'size', String(size)],
			['title', `Trail Runner ${size}`],
			['price', '100', 'SATS'],
			['stock', '2'],
		],
	}
}

/** The three children plus the parent, in child-first order. */
function familyEvents(): NostrEventLike[] {
	return [familyChildEvent(42), familyChildEvent(43), familyChildEvent(44), familyParentEvent()]
}

describe('seller listings read', () => {
	// The seller read keeps out-of-stock and stockless listings, exactly as the
	// browse feed does; only `visibility: hidden` is excluded. The listing under
	// test is an in-stock one.
	test('streams this author only, and reports the seam verdict verbatim', async () => {
		const seller = 'b'.repeat(64)
		extraStreamEvents = [listingEvent('in-stock')]
		const result = await fetchSellerListings(seller, 25)

		// One filter, this author, the frame's listing kind.
		expect(lastStreamFilters).toEqual([{ kinds: [30402], limit: 25, authors: [seller] }])
		expect(result.listings.map((listing) => listing.id)).toEqual(['in-stock'])
		expect(result.listings[0]?.eventId).toBe('in-stock')
		// The relay verdict is the seam's, not a guess: both arrays pass through.
		expect(result.eose).toEqual(['wss://local'])
		expect(result.pending).toEqual([])
	})

	test('an indexed instance reads the seller through the filtered search, not the local stream', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const seller = 'b'.repeat(64)
		const indexed = listingEvent('indexed')
		const sent = { body: null as Record<string, unknown> | null }
		stubFetch(async (_url, init) => {
			sent.body = JSON.parse((init as RequestInit).body as string)
			return ndjsonResponse([
				JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
				JSON.stringify({ type: 'event', event: indexed }),
				rhOutcome('complete', ['wss://index-relay'], []),
			])
		})

		const result = await fetchSellerListings(seller, 25)

		// The app's own relay set is not consulted: the index knows where this
		// seller's listings were observed, and the server fetched them there.
		expect(localStreamCalls).toBe(0)
		expect(sent.body?.q).toBe('')
		expect(sent.body?.filters).toEqual([`pubkey = "${seller}"`])
		expect(result.listings.map((listing) => listing.id)).toEqual(['indexed'])
		expect(result.eose).toEqual(['wss://index-relay'])
	})

	test('falls back to the local relay stream when the index is unreachable', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		extraStreamEvents = [listingEvent('fallback')]
		stubFetch(async () => {
			throw new Error('service down')
		})

		const result = await fetchSellerListings('b'.repeat(64))

		expect(localStreamCalls).toBe(1)
		expect(result.listings.map((listing) => listing.id)).toEqual(['fallback'])
		expect(result.eose).toEqual(['wss://local'])
	})

	test('an invalid pubkey reads nothing', async () => {
		const result = await fetchSellerListings('not-a-pubkey')
		expect(result).toEqual({ listings: [], eose: [], pending: [] })
		expect(localStreamCalls).toBe(0)
	})

	test('drops a listing its author deleted (NIP-09)', async () => {
		extraStreamEvents = [listingEvent('live'), listingEvent('gone')]
		deletedEventIds = { gone: true }

		const result = await fetchSellerListings('b'.repeat(64))
		expect(result.listings.map((listing) => listing.id)).toEqual(['live'])
	})

	test('drops hidden listings, keeps sold-out and stockless ones', async () => {
		extraStreamEvents = [
			listingEvent('live'),
			listingEvent('hidden', [['visibility', 'hidden']]),
			{
				...listingEvent('sold-out'),
				tags: [
					['d', 'sold-out'],
					['title', 'Sold out'],
					['price', '100', 'SATS'],
					['stock', '0'],
				],
			},
			{
				...listingEvent('no-stock-tag'),
				tags: [
					['d', 'no-stock-tag'],
					['title', 'No stock tag'],
					['price', '100', 'SATS'],
				],
			},
		]

		const result = await fetchSellerListings('b'.repeat(64))
		expect(result.listings.map((listing) => listing.id)).toEqual(['live', 'sold-out', 'no-stock-tag'])
	})

	test('shows one row per listing address, the newest version', async () => {
		// Relays keep older versions of an edited listing: the same `d` tag
		// arrives as several events. The page shows the newest, once.
		const older = { ...listingEvent('mic', [['image', 'https://img.test/old.jpg']]), id: 'mic-v1' }
		const newer = { ...listingEvent('mic', [['image', 'https://img.test/new.jpg']]), id: 'mic-v2', created_at: 1_700_000_500 }
		extraStreamEvents = [older, listingEvent('stickers'), newer, { ...older, id: 'mic-v1-copy' }]

		const result = await fetchSellerListings('b'.repeat(64))
		expect(result.listings.map((listing) => listing.id)).toEqual(['mic', 'stickers'])
		expect(result.listings[0]?.eventId).toBe('mic-v2')
		expect(result.listings[0]?.image).toBe('https://img.test/new.jpg')
	})

	test('collapses a seller’s family to ONE row, preferring the parent', async () => {
		extraStreamEvents = familyEvents()

		const result = await fetchSellerListings('b'.repeat(64))
		expect(result.listings).toHaveLength(1)
		expect(result.listings[0]?.id).toBe('trail-runner')
		expect(result.listings[0]?.variantCount).toBe(3)
	})
})

// ---------------------------------------------------------------------------
// A term-only read — the term is the whole read, with no filter path at all
// ---------------------------------------------------------------------------

describe('a term-only read, with no filter path at all', () => {
	test('an empty term reads NOTHING — the state cannot exist', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const sent = { body: null as Record<string, unknown> | null }
		stubFetch(async (_url, init) => {
			sent.body = JSON.parse((init as RequestInit).body as string)
			return ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] }), rhOutcome('complete', [], [])])
		})

		// There is no tag-only browse any more: a category writes its value as the
		// TERM. So `q=''` with nothing else is the idle state, and it must not
		// reach the provider at all — an empty term is exactly what let the facet
		// probe answer over the whole index and put Health/Pharma on a Bitcoin page.
		const result = await runQueryFn('')
		expect(sent.body).toBeNull()
		expect(result.products).toEqual([])
	})

	test('no request ever carries a filter — the read is the term alone', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const sent = { body: null as Record<string, unknown> | null }
		stubFetch(async (_url, init) => {
			sent.body = JSON.parse((init as RequestInit).body as string)
			return ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] }), rhOutcome('complete', [], [])])
		})

		await runQueryFn('pottery')
		expect(sent.body).toMatchObject({ q: 'pottery' })
		expect(sent.body).not.toHaveProperty('filters')
	})
})

// ---------------------------------------------------------------------------
// Progressive delivery — the read hands its products over while it runs
// ---------------------------------------------------------------------------

/** Poll until the read's own async loop has published what the test waits for. */
async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const started = Date.now()
	while (!predicate()) {
		if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the search read')
		await new Promise((resolve) => setTimeout(resolve, 1))
	}
}

describe('progressive browse search', () => {
	test('publishes products while the read is still running, then the settled result replaces them', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const key = browseSearchQueryOptions('ceramic mug', 100).queryKey

		const encoder = new TextEncoder()
		let openGate: () => void = () => {}
		const gate = new Promise<void>((resolve) => {
			openGate = resolve
		})
		const body = new ReadableStream<Uint8Array>({
			async start(controller) {
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'search', candidateCount: 1, hits: [] })}\n`))
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'querying' })}\n`))
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'event', event: rhEvent })}\n`))
				// The outcome waits for the test: the snapshot must be readable
				// while this promise is unsettled, which is the whole point.
				await gate
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'answered' })}\n`))
				controller.enqueue(encoder.encode(`${rhOutcome('complete', ['wss://a'], [])}\n`))
				controller.close()
			},
		})
		stubFetch(async () => new Response(body))

		const pending = runQueryFn('ceramic mug')
		await waitFor(() => (getBrowseSearchProgress(key)?.products.length ?? 0) === 1)

		const snapshot = getBrowseSearchProgress(key)
		expect(snapshot?.products.map((product) => product.id)).toEqual(['rh-mug'])
		// A snapshot is never a verdict, and it does not settle the read.
		expect(snapshot?.complete).toBe(false)
		// The provider answered, so the local stream was never consulted.
		expect(localStreamCalls).toBe(0)

		openGate()
		const result = await pending
		expect(result.products.map((product) => product.id)).toEqual(['rh-mug'])
		expect(result.incomplete).toBeUndefined()
	})

	/**
	 * The index frame's rows, readable BEFORE the first relay event exists.
	 *
	 * The snapshot store is keyed on the query and only lists what the read has
	 * handed over; a store that treats "no event yet" as "nothing to say" would
	 * hide the index's paint and leave the grid empty until the relays answered —
	 * the gating this removes.
	 */
	test('publishes the index frame’s products into the snapshot, before any event arrives', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const key = browseSearchQueryOptions('ceramic mug', 100).queryKey

		const encoder = new TextEncoder()
		let openGate: () => void = () => {}
		const gate = new Promise<void>((resolve) => {
			openGate = resolve
		})
		const body = new ReadableStream<Uint8Array>({
			async start(controller) {
				// The `search` frame, alone: the index's slim hits, no tags.
				controller.enqueue(
					encoder.encode(
						`${JSON.stringify({
							type: 'search',
							candidateCount: 2,
							hits: [
								{
									coordinate: `30402:${'c'.repeat(64)}:rh-mug`,
									event_id: 'rh-mug',
									title: 'Ceramic Mug',
									pubkey: 'c'.repeat(64),
									price_amount: 999,
									currency: 'SATS',
									category_tags: ['pottery'],
									relays_seen: ['wss://a'],
									has_image: true,
									created_at: 1_700_000_000,
								},
								{
									coordinate: `30402:${'c'.repeat(64)}:still-coming`,
									event_id: 'still-coming',
									title: 'Second Mug',
									pubkey: 'c'.repeat(64),
									price_amount: 1200,
									currency: 'SATS',
									category_tags: [],
									relays_seen: ['wss://a'],
									has_image: false,
									created_at: 1_700_000_000,
								},
							],
						})}\n`,
					),
				)
				// Everything else waits for the test: the snapshot must be
				// readable while the read is still open on the wire.
				await gate
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'event', event: rhEvent })}\n`))
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'answered' })}\n`))
				controller.enqueue(encoder.encode(`${rhOutcome('complete', ['wss://a'], [])}\n`))
				controller.close()
			},
		})
		stubFetch(async () => new Response(body))

		const pending = runQueryFn('ceramic mug')
		await waitFor(() => (getBrowseSearchProgress(key)?.products.length ?? 0) === 2)

		const snapshot = getBrowseSearchProgress(key)
		// The cards are the index's own rows, mapped through the same mapper.
		expect(snapshot?.products.map((product) => product.id)).toEqual(['rh-mug', 'still-coming'])
		expect(snapshot?.products[0]).toMatchObject({ title: 'Ceramic Mug', price: 999, currency: 'SATS', categories: ['pottery'] })
		// Nothing from the relays has arrived — the snapshot says so honestly…
		expect(snapshot?.eventsDelivered).toBe(0)
		// …and it is still never a verdict.
		expect(snapshot?.complete).toBe(false)

		openGate()
		const result = await pending
		// The settled read keeps the row whose payload arrived and DEMOTES the one
		// that never did: at settle the slim placeholder is not a result, so it
		// leaves the grid and is reported instead.
		expect(result.products.map((product) => product.id)).toEqual(['rh-mug'])
		expect(result.unavailable?.map((listing) => listing.coordinate)).toEqual([`30402:${'c'.repeat(64)}:still-coming`])
		expect(result.incomplete).toBeUndefined()
	})

	/**
	 * The page's own rows on the snapshot, not only on the settled result: a
	 * bucket card is made of a `search` frame's scope hit, and those hits are on
	 * the wire before any relay answers.
	 */
	test('the published progress carries the frame’s rows, the scope rows included', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const key = browseSearchQueryOptions('ceramic mug', 100).queryKey
		const sellerPubkey = 'c'.repeat(64)

		const encoder = new TextEncoder()
		let openGate: () => void = () => {}
		const gate = new Promise<void>((resolve) => {
			openGate = resolve
		})
		const body = new ReadableStream<Uint8Array>({
			async start(controller) {
				controller.enqueue(
					encoder.encode(
						`${JSON.stringify({
							type: 'search',
							candidateCount: 2,
							hits: [
								{
									coordinate: `30402:${sellerPubkey}:rh-mug`,
									event_id: 'rh-mug',
									title: 'Ceramic Mug',
									pubkey: sellerPubkey,
									price_amount: 999,
									currency: 'SATS',
									category_tags: [],
									relays_seen: ['wss://a'],
									created_at: 1_700_000_000,
								},
								{
									type: 'seller',
									pubkey: sellerPubkey,
									name: 'kiln',
									display_name: 'Kiln & Co',
									listing_count: 12,
									sample: [
										{
											coordinate: `30402:${sellerPubkey}:rh-bowl`,
											event_id: 'rh-bowl',
											title: 'Sample Bowl',
											pubkey: sellerPubkey,
											price_amount: 1200,
											currency: 'SATS',
											category_tags: [],
											relays_seen: [],
											created_at: 1_700_000_000,
										},
									],
								},
							],
						})}\n`,
					),
				)
				// Everything else waits for the test: the page must be readable
				// while the read is still open on the wire.
				await gate
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'event', event: rhEvent })}\n`))
				controller.enqueue(encoder.encode(`${rhOutcome('complete', ['wss://a'], [])}\n`))
				controller.close()
			},
		})
		stubFetch(async () => new Response(body))

		const pending = runQueryFn('ceramic mug')
		await waitFor(() => (getBrowseSearchProgress(key)?.rows?.length ?? 0) === 2)

		const snapshot = getBrowseSearchProgress(key)
		// The page is on the snapshot in the frame's own order: the listing row,
		// then the seller's bucket row — and no relay has answered yet.
		expect(snapshot?.rows?.map((row) => row.kind)).toEqual(['product', 'scope'])
		expect(snapshot?.eventsDelivered).toBe(0)
		expect(snapshot?.complete).toBe(false)
		// The bucket's sample is drawn by the bucket row, never as a product of
		// its own.
		expect(snapshot?.products.map((product) => product.id)).toEqual(['rh-mug'])

		openGate()
		const result = await pending
		expect(result.rows?.map((row) => row.kind)).toEqual(['product', 'scope'])
		expect(result.products.map((product) => product.id)).toEqual(['rh-mug'])
	})

	test('a frame of SCOPE hits alone still publishes a snapshot — the bucket row IS the content', async () => {
		// No listing hit at all: the sample listing is drawn by its bucket row, so
		// `products` is empty while the page has a row to paint. A store that
		// judged a snapshot by its products alone would report "nothing yet" and
		// the bucket would paint only when the read settled.
		configureBrowseSearch({ provider: 'rabbithole' })
		const key = browseSearchQueryOptions('kiln', 100).queryKey
		const sellerPubkey = 'c'.repeat(64)

		const encoder = new TextEncoder()
		let openGate: () => void = () => {}
		const gate = new Promise<void>((resolve) => {
			openGate = resolve
		})
		const body = new ReadableStream<Uint8Array>({
			async start(controller) {
				controller.enqueue(
					encoder.encode(
						`${JSON.stringify({
							type: 'search',
							candidateCount: 0,
							hits: [
								{
									type: 'seller',
									pubkey: sellerPubkey,
									name: 'kiln',
									display_name: 'Kiln & Co',
									listing_count: 12,
									sample: [
										{
											coordinate: `30402:${sellerPubkey}:rh-bowl`,
											event_id: 'rh-bowl',
											title: 'Sample Bowl',
											pubkey: sellerPubkey,
											price_amount: 1200,
											currency: 'SATS',
											category_tags: [],
											relays_seen: [],
											created_at: 1_700_000_000,
										},
									],
								},
							],
						})}\n`,
					),
				)
				await gate
				controller.enqueue(encoder.encode(`${rhOutcome('complete', ['wss://a'], [])}\n`))
				controller.close()
			},
		})
		stubFetch(async () => new Response(body))

		const pending = runQueryFn('kiln')
		await waitFor(() => (getBrowseSearchProgress(key)?.rows?.length ?? 0) === 1)

		const snapshot = getBrowseSearchProgress(key)
		expect(snapshot?.rows?.map((row) => row.kind)).toEqual(['scope'])
		expect(snapshot?.products).toEqual([])
		expect(snapshot?.complete).toBe(false)

		openGate()
		const result = await pending
		expect(result.rows?.map((row) => row.kind)).toEqual(['scope'])
		expect(result.products).toEqual([])
	})

	test('a snapshot is scoped to its own query key — another search never sees it', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const mugKey = browseSearchQueryOptions('ceramic mug', 100).queryKey
		const teaKey = browseSearchQueryOptions('tea pot', 100).queryKey

		stubFetch(async () =>
			ndjsonResponse([
				JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
				JSON.stringify({ type: 'event', event: rhEvent }),
				rhOutcome('complete', [], []),
			]),
		)
		await runQueryFn('ceramic mug')

		expect(getBrowseSearchProgress(mugKey)?.products.map((product) => product.id)).toEqual(['rh-mug'])
		expect(getBrowseSearchProgress(teaKey)).toBeNull()
	})

	test('a truncated read is incomplete — it never falls back to the local verdict', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		stubFetch(async () =>
			ndjsonResponse([
				JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
				JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'answered' }),
				JSON.stringify({ type: 'relay', relay: 'wss://b', state: 'querying' }),
				JSON.stringify({ type: 'event', event: rhEvent }),
				// The stream ends without its outcome frame — the deadline or the
				// connection cut it. Everything above is real; the set is not whole.
			]),
		)

		const result = await runQueryFn('ceramic mug')

		// The arrived products are kept, and the read says it did not finish.
		expect(result.products.map((product) => product.id)).toEqual(['rh-mug'])
		expect(result.incomplete).toEqual({ reason: 'truncated', eventsDelivered: 1 })
		// The relays that had answered, and the one still in flight, are the
		// honest eose/pending — not a flattened "complete" shape.
		expect(result.eose).toEqual(['wss://a'])
		expect(result.pending).toEqual(['wss://b'])
		// The disguise this kills: the local stream's unrelated verdict.
		expect(localStreamCalls).toBe(0)
		// The product the local stream would have contributed is not here.
		expect(result.products.map((product) => product.id)).not.toContain('local-mug')
	})

	test('a read cut before it delivered anything is still incomplete, not an empty search', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		// The 8050 ms / 300-byte shape: the search frame arrived, nothing else did.
		stubFetch(async () => ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] })]))

		const result = await runQueryFn('ceramic mug')

		expect(result.products).toEqual([])
		expect(result.incomplete).toEqual({ reason: 'truncated', eventsDelivered: 0 })
		expect(localStreamCalls).toBe(0)
	})
})

describe('scope preview image sampler', () => {
	const coordinate = `30402:${'a'.repeat(64)}:speckled-tumbler`
	const envelope = {
		coordinate,
		relaysQueried: ['wss://a'],
		relaysAnswered: ['wss://a'],
		relaysFailed: [],
		elapsedMs: 12,
	}

	async function runSampleImage(target: string): Promise<string | null> {
		const options = sampleImageQueryOptions(target)
		return await options.queryFn!({} as never)
	}

	function resolveResponse(body: unknown): Response {
		return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
	}

	test('a found coordinate resolves to its first absolute http(s) image', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		stubFetch(async (input) => {
			expect(String(input)).toBe('/api/resolve')
			return resolveResponse({
				...envelope,
				status: 'found',
				event: { tags: [['image', 'https://cdn.example/a.png']] },
			})
		})

		await expect(runSampleImage(coordinate)).resolves.toBe('https://cdn.example/a.png')
	})

	test('an absent coordinate resolves to no image', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		stubFetch(async () => resolveResponse({ ...envelope, coordinate: null, status: 'absent' }))

		await expect(runSampleImage(coordinate)).resolves.toBeNull()
	})

	test('a found event with a non-http image resolves to no image', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		stubFetch(async () =>
			resolveResponse({
				...envelope,
				status: 'found',
				event: { tags: [['image', 'data:image/png;base64,AAAA']] },
			}),
		)
		await expect(runSampleImage(coordinate)).resolves.toBeNull()

		stubFetch(async () =>
			resolveResponse({
				...envelope,
				status: 'found',
				event: { tags: [['image', '/relative/a.png']] },
			}),
		)
		await expect(runSampleImage(coordinate)).resolves.toBeNull()
	})

	test('a rejected resolve request rejects the sampler', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		stubFetch(async () => {
			throw new Error('resolve service down')
		})

		await expect(runSampleImage(coordinate)).rejects.toThrow()
	})
})

// ---------------------------------------------------------------------------
// The /products category tiles: the index's own counts, and the provider gate
// ---------------------------------------------------------------------------

/** The `search` frame an `indexOnly` probe answers with: buckets beside the listing hits. */
function indexSummaryFrame(): string {
	return JSON.stringify({
		type: 'search',
		query: '',
		candidateCount: 11169,
		hits: [
			{
				type: 'listing',
				coordinate: `30402:${'a'.repeat(64)}:mug`,
				event_id: 'e1',
				title: 'Ceramic Mug',
				pubkey: 'a'.repeat(64),
				category_tags: ['bitcoin', 'handmade'],
				image_url: 'https://example.test/first.png',
			},
			{
				type: 'listing',
				coordinate: `30402:${'b'.repeat(64)}:plate`,
				event_id: 'e2',
				title: 'Plate',
				pubkey: 'b'.repeat(64),
				category_tags: ['bitcoin'],
				image_url: 'https://example.test/second.png',
			},
			{
				type: 'listing',
				coordinate: `30402:${'c'.repeat(64)}:painting`,
				event_id: 'e3',
				title: 'Painting',
				pubkey: 'c'.repeat(64),
				category_tags: ['art'],
			},
		],
		buckets: [
			{ dimension: 'category_tags', value: 'bitcoin', count: 438, share: 0.0876 },
			{ dimension: 'category_tags', value: 'art', count: 307, share: 0.0614 },
			{ dimension: 'seller', value: 'd'.repeat(64), count: 1661, share: 0.33, label: 'a…' },
		],
	})
}

describe('category tiles read', () => {
	test('the local provider answers no tiles, and the index provider does — read per call', () => {
		expect(getBrowseSearchProvider()).toBe('local')
		expect(browseCategoryTilesQueryOptions(true).enabled).toBe(false)

		configureBrowseSearch({ provider: 'rabbithole' })
		expect(browseCategoryTilesQueryOptions(true).enabled).toBe(true)
	})

	test('the index provider asks for one indexOnly probe with no term', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		let body: Record<string, unknown> = {}
		stubFetch(async (_input, init) => {
			body = JSON.parse(String(init?.body)) as Record<string, unknown>
			return ndjsonResponse([indexSummaryFrame()])
		})

		await runCategoryTilesQuery()

		expect(body).toMatchObject({ q: '', limit: CATEGORY_TILES_SAMPLE_LIMIT, indexOnly: true })
	})

	test('folds the frame’s buckets into category counts and its rows into one picture per tag', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		stubFetch(async () => ndjsonResponse([indexSummaryFrame()]))

		const data = await runCategoryTilesQuery()

		// Only the category dimension is a tile's business, in the frame's own order.
		expect(data.counts).toEqual([
			{ tag: 'bitcoin', count: 438 },
			{ tag: 'art', count: 307 },
		])
		// The first row under a tag speaks for it; a row with no picture states
		// none. (Keys the app has no category for are the page's business to drop.)
		expect(data.images).toEqual({
			bitcoin: 'https://example.test/first.png',
			handmade: 'https://example.test/first.png',
		})
	})
})
