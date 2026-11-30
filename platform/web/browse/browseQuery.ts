/**
 * platform/web/browse/browseQuery.ts — Data hosts for the Browse shell.
 *
 * Uses `getReadContext()` from platform/web/readContext.ts per the
 * read doctrine (contract rev 2.22):
 * - The results/search list is a **stream** (list/live) — use `stream()`
 * - A single-entity read (product detail by id) may `fetch` with a
 *   one-line justification comment at the call site. When the search hit
 *   recorded the relays it was seen on, that single read is aimed at those
 *   relays (`applesauceIo.fetchEvents`'s `relayUrls`) instead of the app's
 *   own context — still one bounded request for one entity
 * - Never `fetch` a list
 *
 * The search list has ONE query path (`browseSearchQueryOptions` /
 * `useBrowseSearch`) with a **provider switch**:
 * - `local` (the default) — the SDK event-store stream, matched in memory
 * - `rabbithole` — the RabbitHole search service (streamed NDJSON), which
 *   falls back to the local stream when unreachable or when it fails
 *
 * The switch is one config point ({@link configureBrowseSearch}); the default
 * is `local`, so behaviour is unchanged until it is switched. The switch only
 * chooses the data source — the query's signature, return type, and every
 * downstream state (skeleton, empty, relay-failed, tag-filtered) are unchanged.
 */

import { queryOptions, useQuery } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useCallback, useSyncExternalStore } from 'react'
import { getReadContext } from '../readContext'
import type { EventFilter } from '@sdk/core/event-store/filter'
import type { CaughtUpInfo } from '@sdk/core/event-store/read'
import { excludeDeleted } from '@sdk/core/event-store/read'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { isValidHexKey } from '@sdk/core/utils/utils'
import { filterBlacklistedEvents } from '@sdk/config/blacklist'
import { buildProductListFilter, getProductImages, isProductListed, type ProductReadEvent } from '@sdk/commerce/discovery'
// Shared shapes and the canonical kind-30402 mappers (also used by the client).
import {
	collapseProductFamilyEvents,
	type BrowseProduct,
	type BrowseSearchResult,
	type BrowseSearchRow,
	type RelayStat,
} from './browseProductMap'
// Canonical read model: sdk/commerce/discovery/productReadModel.ts
import { getProductCategories, getProductSummary, getProductTitle } from '@sdk/commerce/discovery'
// The product cache's own key set — the detail page resolves a URL code against it.
import { productKeys } from '@sdk/core/query/queryKeyFactory'
import { dedupeByCoordinate, rabbitholeSearch, RabbitHoleError } from './rabbitholeClient'
import { resolveIndexedListing } from './resolveClient'

// Re-exported so existing consumers (`BrowseIndexHost`) keep their imports.
export type { BrowseProduct, BrowseSearchResult }

// ---------------------------------------------------------------------------
// Query key factory
// ---------------------------------------------------------------------------

export const browseKeys = {
	all: ['browse'] as const,
	/** Stream filter for kind-30402 products matching a query/tag (per provider). */
	search: (filters: { query: string; limit?: number; provider: BrowseSearchProvider }) => [...browseKeys.all, 'search', filters] as const,
	/** A seller's own listings (the seller-profile screen's list stream). */
	sellerListings: (pubkey: string, limit: number) => [...browseKeys.all, 'seller-listings', pubkey, limit] as const,
	/** A single listing's image, resolved by canonical coordinate for a scope preview. */
	sampleImage: (coordinate: string) => [...browseKeys.all, 'sample-image', coordinate] as const,
	/** The index's own category counts — the /products category tiles (per provider). */
	categoryTiles: (filters: { provider: BrowseSearchProvider }) => [...browseKeys.all, 'category-tiles', filters] as const,
} as const

// ---------------------------------------------------------------------------
// Search provider switch — one config point, defaulting to the local stream
// ---------------------------------------------------------------------------

/** Which search provider answers the browse search list. */
export type BrowseSearchProvider = 'local' | 'rabbithole'

export interface BrowseSearchConfig {
	/** The search provider. Omitting it keeps the current value (default `local`). */
	provider?: BrowseSearchProvider
	/**
	 * The API base the client POSTs to, e.g. `/api/browse-search` on the app's own
	 * origin. Omitting it keeps the current value (the RabbitHole client's own
	 * default, `http://127.0.0.1:7711`) — which only works when the browser IS on
	 * the service's box, so a deployed instance always sets this.
	 */
	baseUrl?: string
}

interface ResolvedBrowseSearchConfig {
	provider: BrowseSearchProvider
	baseUrl?: string
}

let browseSearchConfig: ResolvedBrowseSearchConfig = { provider: 'local' }

/**
 * Choose the browse search provider as configuration rather than import.
 * Merges into the current config. The default is `local`, so nothing changes
 * until this is called with `rabbithole`.
 */
export function configureBrowseSearch(config: BrowseSearchConfig): void {
	browseSearchConfig = {
		provider: config.provider ?? browseSearchConfig.provider,
		baseUrl: config.baseUrl ?? browseSearchConfig.baseUrl,
	}
}

/** The configured browse search provider (read at query time, per request). */
export function getBrowseSearchProvider(): BrowseSearchProvider {
	return browseSearchConfig.provider
}

/**
 * The configured API base for the browser, with a same-origin fallback.
 *
 * A public page must never dial the service's loopback default: `127.0.0.1` in
 * a visitor's browser is the visitor's own machine, and Chrome raises its
 * local-network permission prompt for it. When the host selected the service
 * but published no base URL, the proxy under the app's own origin is the only
 * base the browser may use.
 */
export function getBrowseSearchBaseUrl(): string | undefined {
	if (browseSearchConfig.baseUrl) return browseSearchConfig.baseUrl
	return browseSearchConfig.provider === 'rabbithole' ? '/api/browse-search' : undefined
}

/** Reset the switch to its defaults (`local`, no base override), primarily for tests. */
export function resetBrowseSearchConfig(): void {
	browseSearchConfig = { provider: 'local' }
}

// ---------------------------------------------------------------------------
// Progressive delivery — what a still-running read has delivered so far
// ---------------------------------------------------------------------------

/**
 * A snapshot of a search read that is STILL RUNNING: the products the provider
 * has handed over so far, plus the relay counts it can honestly state.
 *
 * `complete` is the literal `false` so a consumer cannot treat one of these as
 * a verdict; the verdict is `BrowseSearchResult`, which is what the query
 * resolves with. A snapshot exists for exactly one reason: the read takes
 * seconds (measured fan-outs of 0.26–4.9 s), and a visitor should see the first
 * cards at ~200 ms instead of a skeleton until the last relay answers.
 */
export interface BrowseSearchProgress {
	/**
	 * Products delivered so far, mapped exactly as the settled result maps them
	 * (family rows withheld — see the client). At index time these are the
	 * `search` frame's own rows, painted before any relay has answered; the
	 * relay payloads then replace them in place, id for id.
	 */
	products: BrowseProduct[]
	/** Raw event frames the read has accepted so far. */
	eventsDelivered: number
	/** Relays that have answered so far. */
	relaysAnswered: string[]
	/** Every relay the read has seen so far. */
	relaysSeen: string[]
	/** Always `false`: a snapshot from a running read is never a verdict. */
	complete: false
	/**
	 * The page's own rows in the frame's own order, when the provider states
	 * one — the SAME rows the settled result carries, from the same composer,
	 * over the products this snapshot states.
	 *
	 * WHY it is here rather than only on the settled result: a `search` frame's
	 * scope hits are what a bucket card is made of, and they land before any
	 * relay answers. A host that had to wait for the read to settle could paint
	 * the buckets only at the end of a seconds-long fan-out. Absent when no
	 * provider states a page (the local stream interleaves nothing): a consumer
	 * then renders `products` as single cards, exactly as before.
	 */
	rows?: BrowseSearchRow[]
}

/** What a read that has not delivered anything yet says — a stable identity, so `useSyncExternalStore` sees no change. */
const EMPTY_PROGRESS: BrowseSearchProgress = { products: [], eventsDelivered: 0, relaysAnswered: [], relaysSeen: [], complete: false }

/** How many reads keep a snapshot. A key is only created by a running read and is evicted oldest-first. */
const PROGRESS_ENTRY_LIMIT = 8

const progressByKey = new Map<string, BrowseSearchProgress>()
const progressListeners = new Map<string, Set<() => void>>()

/** The store key: the query key itself, so a snapshot and its read are the same identity. */
function progressKey(queryKey: readonly unknown[]): string {
	return JSON.stringify(queryKey)
}

/** Record one snapshot and wake its subscribers. Module-private: only a read publishes. */
function publishBrowseSearchProgress(key: string, progress: BrowseSearchProgress): void {
	// Re-insert so the map's insertion order is recency and eviction drops the
	// stalest read, never the one still streaming.
	progressByKey.delete(key)
	progressByKey.set(key, progress)
	while (progressByKey.size > PROGRESS_ENTRY_LIMIT) {
		const oldest = progressByKey.keys().next().value
		if (oldest === undefined) break
		progressByKey.delete(oldest)
	}
	for (const listener of progressListeners.get(key) ?? []) listener()
}

/** The current snapshot for a query key, or `null` when that read has said nothing yet. */
export function getBrowseSearchProgress(queryKey: readonly unknown[]): BrowseSearchProgress | null {
	return getProgressByKey(progressKey(queryKey))
}

/** Subscribe to a query key's snapshots. Returns the unsubscribe. */
export function subscribeBrowseSearchProgress(queryKey: readonly unknown[], listener: () => void): () => void {
	return subscribeProgressByKey(progressKey(queryKey), listener)
}

function getProgressByKey(key: string): BrowseSearchProgress | null {
	const snapshot = progressByKey.get(key)
	// A snapshot WITH ROWS is a snapshot, even before a single event frame has
	// arrived. The index frame paints the grid first, and at that moment
	// `eventsDelivered` is 0 and no relay has been heard from — a rule keyed on
	// those two alone would hide the paint and leave the grid empty until the
	// fan-out answered, which is exactly the gating this snapshot exists to
	// remove. A frame of SCOPE hits alone is the case that makes `rows` a
	// condition of its own: its samples are bucket-card content, not products,
	// so `products` is empty while the page has a row to paint. The empty
	// snapshot still reports `null`, so "said nothing yet" and "nothing to show"
	// stay the same state.
	const hasContent =
		snapshot !== undefined &&
		(snapshot.products.length > 0 ||
			snapshot.eventsDelivered > 0 ||
			snapshot.relaysSeen.length > 0 ||
			(snapshot.rows?.length ?? 0) > 0)
	return hasContent ? snapshot : null
}

function subscribeProgressByKey(key: string, listener: () => void): () => void {
	let listeners = progressListeners.get(key)
	if (!listeners) {
		listeners = new Set()
		progressListeners.set(key, listeners)
	}
	listeners.add(listener)
	return () => {
		const current = progressListeners.get(key)
		if (!current) return
		current.delete(listener)
		if (current.size === 0) progressListeners.delete(key)
	}
}

/**
 * Subscribe a component to a read's progressive snapshots.
 *
 * `null` until the read has actually delivered something. The settled result
 * (the query's own `data`) always wins over a snapshot when both exist: a
 * snapshot is a partial, and the caller must never render one as final.
 */
export function useBrowseSearchProgress(queryKey: readonly unknown[]): BrowseSearchProgress | null {
	// The key's STRING is the subscription identity: the array is rebuilt every
	// render, and resubscribing on every render would churn the store.
	const key = progressKey(queryKey)
	const subscribe = useCallback((listener: () => void) => subscribeProgressByKey(key, listener), [key])
	const getSnapshot = useCallback(() => getProgressByKey(key), [key])
	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

// ---------------------------------------------------------------------------
// Search — local provider (the SDK event-store stream)
// ---------------------------------------------------------------------------

/**
 * The local search: the SDK read seam's kind-30402 stream, matched in memory.
 * The sdk read seam's EventFilter has no NIP-50 `search` field yet, so Browse
 * v1 reads a bounded kind-30402 set and matches the query locally — the interim
 * shape the plan records (`search-v2-fast-index` owns its replacement).
 */
async function searchLocal(query: string, limit: number): Promise<BrowseSearchResult> {
	const ctx = getReadContext()
	// No tag filter: the query is the whole read. The index's own `all_tags` is
	// searched by the term, so a tag the seller applied is reachable as a keyword —
	// and a filter would only narrow what relevance ranking can already order.
	const filter: EventFilter = { kinds: [30402], limit }

	const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
	const matched: NostrEventLike[] = []
	let caughtUpInfo: CaughtUpInfo | null = null
	for await (const item of ctx.stream([filter])) {
		if (item.type === 'event') {
			const haystack =
				`${getProductTitle(item.event)} ${getProductSummary(item.event) ?? ''} ${(getProductCategories(item.event) ?? []).flat().join(' ')}`.toLowerCase()
			if (terms.every((term) => haystack.includes(term))) matched.push(item.event)
		}
		if (item.type === 'caught-up') {
			caughtUpInfo = item.info
			break
		}
	}
	// Collapse each product family to ONE row before mapping. The term filter
	// above is unchanged — the collapse is presentation grouping on what the
	// query already matched, not a second ranking pass.
	const products = collapseProductFamilyEvents(matched)
	const eose = caughtUpInfo?.eose ?? []
	const pending = caughtUpInfo?.pending ?? []
	// The local stream verifies every listing it returns, so it states an empty
	// `unavailable` (a provider that says nothing would make a caller render no
	// footnote at all; an explicit empty list is a statement). Its per-relay
	// lines are synthesised from the same verdict: a relay that reached EOSE
	// answered, one that did not failed. The page IS the whole set — a bounded
	// stream has no page/overflow to disclose.
	return {
		products,
		eose,
		pending,
		unavailable: [],
		relays: [
			...eose.map((relay): RelayStat => ({ relay, state: 'answered' })),
			...pending.map((relay): RelayStat => ({ relay, state: 'failed' })),
		],
		candidateCount: products.length,
		pageRows: products.length,
		overflowCount: 0,
	}
}

/**
 * Seed the product cache from the raw relay payloads a search delivered.
 *
 * WHY this lives in the search read at all: the browse grid paints cards from
 * the read, and a card's link is `/products/<category>/<title>-<code>` where
 * `code` identifies the listing's address. The detail page resolves that code
 * by walking the product query cache (`productKeys.all`) — it does not know
 * which relays the listing was seen on, and its own relay scan reads only the
 * app's own relays. A listing the index found on a seller's relay therefore had
 * a card that navigated to "Product Not Found" even though the payload had
 * arrived. Caching the payload under `productKeys.details(id)` — the key the
 * detail read itself uses — is what makes the card's link resolvable.
 *
 * Only REAL relay payloads are seeded, never a hit restated from the index: a
 * slim hit has no content or tags, so a cached one would be a listing the
 * detail reader cannot parse.
 */
function seedProductCacheFromDeliveredEvents(client: QueryClient, events: readonly NostrEventLike[]): void {
	for (const event of events) client.setQueryData(productKeys.details(event.id), event)
}

// ---------------------------------------------------------------------------
// Search/results stream
// ---------------------------------------------------------------------------

/**
 * Query options for the browse search/results stream.
 *
 * The provider choice ({@link getBrowseSearchProvider}) is the only variable:
 * - `local` reads the SDK event-store stream (the list is a **stream**).
 * - `rabbithole` POSTs the query to the search service and reads its one
 *   streamed NDJSON response (also a stream — one request, one response).
 *   When the service is unreachable, times out, or fails, it falls back to the
 *   local stream, so a dead provider degrades Browse to its v1 behaviour
 *   instead of breaking it.
 *
 * The signature and `BrowseSearchResult` return type are unchanged by the
 * switch; a RabbitHole `partial` verdict keeps its failed relays in `pending`
 * (the relay-failure state) and is never flattened into a plain result.
 *
 * The read is enabled by a term, which is the whole read. A category row's
 * `See all →` navigates to `?q=<value>`, so a tag is browsed as a keyword
 * rather than as an index filter. The service searches
 * `all_tags` alongside the title and the body, so a seller's tag is still
 * reachable — and relevance ranking orders what a filter would have narrowed.
 * Measured before the change: `q=bitcoin` finds 1683 against the filter's 1139,
 * `q=testosterone` 671 against 481. With no term there is nothing to read, so
 * the query stays off.
 */
export function browseSearchQueryOptions(query: string, limit = 100) {
	const queryKey = browseKeys.search({ query, limit, provider: getBrowseSearchProvider() })
	const progressStoreKey = JSON.stringify(queryKey)
	return queryOptions({
		queryKey,
		queryFn: async (context) => {
			const term = query.trim()
			// Nothing to read without a term.
			if (!term) return { products: [], eose: [], pending: [] }

			if (term && getBrowseSearchProvider() === 'rabbithole') {
				// A fresh read for this key starts from nothing: the previous
				// snapshot belonged to the previous read and must not linger into
				// this one (a retry after a timeout, typically).
				publishBrowseSearchProgress(progressStoreKey, EMPTY_PROGRESS)
				try {
					// The term is the whole read. No filter: a tag browsed from a row
					// arrives as the keyword, and the service's relevance
					// ranking orders the result set.
					const result = await rabbitholeSearch(
						{ q: term, limit },
						{
							signal: context.signal,
							baseUrl: getBrowseSearchBaseUrl(),
							// The read hands over what it has as it arrives. The
							// snapshot is published under this read's own query key,
							// so a different search can never see it.
							onProducts: (products, stats) =>
								publishBrowseSearchProgress(progressStoreKey, {
									products: [...products],
									eventsDelivered: stats.eventsDelivered,
									relaysAnswered: stats.relaysAnswered,
									relaysSeen: stats.relaysSeen,
									complete: false,
									// The page's own rows ride the snapshot, from the
									// client's own composer: the `search` frame's scope
									// rows are here before any relay has answered.
									rows: stats.rows,
								}),
						},
					)
					// A card painted from this read must navigate to a listing the
					// detail page can resolve, so the delivered payloads seed the
					// product cache rather than waiting for a relay read the detail
					// page cannot aim.
					seedProductCacheFromDeliveredEvents(context.client, result.events)
					return result
				} catch (err) {
					// A caller abort (react-query cancel) is not a provider failure —
					// propagate it so the query is cancelled, not retried locally.
					if (err instanceof DOMException && err.name === 'AbortError') throw err
					// A read that was CUT while under way (its deadline tripped, or
					// its stream ended without an outcome) is not a provider
					// outage: it delivered real products and reached no verdict.
					// Report it as incomplete — falling back here is what made an
					// 8 s RabbitHole read render the local stream's unrelated
					// "6 relays responded with 0 products" on the live page.
					if (err instanceof RabbitHoleError && (err.code === 'timeout' || err.code === 'truncated')) {
						const partial = err.partial
						const answered = partial?.relaysAnswered ?? []
						const products = partial?.products ?? []
						// The products are shown, so their cards are clickable: the
						// payloads that did arrive seed the cache exactly as a settled
						// read's do. This is the path a dead-relay listing most often
						// comes down — real products, no verdict.
						seedProductCacheFromDeliveredEvents(context.client, partial?.events ?? [])
						publishBrowseSearchProgress(progressStoreKey, {
							products,
							eventsDelivered: partial?.eventsDelivered ?? 0,
							relaysAnswered: answered,
							relaysSeen: partial?.relaysSeen ?? [],
							complete: false,
						})
						return {
							products,
							eose: answered,
							// Everything seen but unanswered is the honest pending set —
							// the same relay-failure vocabulary a `partial` verdict uses.
							pending: (partial?.relaysSeen ?? []).filter((relay) => !answered.includes(relay)),
							incomplete: { reason: err.code, eventsDelivered: partial?.eventsDelivered ?? 0 },
						}
					}
					// The provider is down or failed — fall back to the local stream.
					console.warn('[browse] RabbitHole search failed, falling back to the local stream:', err instanceof Error ? err.message : err)
				}
			}

			return searchLocal(query, limit)
		},
		enabled: Boolean(query?.trim()),
	})
}

/**
 * The browse search, as the host consumes it: the settled query plus the
 * progressive snapshot of the same read.
 *
 * `progress` is `null` until the provider has delivered something and is only
 * meaningful while `data` is absent — `data` is the verdict and always wins.
 */
export function useBrowseSearch(query: string, limit?: number) {
	const options = browseSearchQueryOptions(query, limit)
	const queryResult = useQuery(options)
	const progress = useBrowseSearchProgress(options.queryKey)
	return { ...queryResult, progress }
}

// ---------------------------------------------------------------------------
// Seller listings — the seller-profile screen (frame YcjyRPZbVo)
// ---------------------------------------------------------------------------

/** A seller's listings plus the seam's relay verdict for that read. */
export interface SellerListingsResult {
	/** Current, non-deleted, visible listings from this author (out-of-stock included), newest first. */
	listings: BrowseProduct[]
	/** Relays that answered before the caught-up marker. */
	eose: string[]
	/** Relays that did not answer (still pending, or failed). */
	pending: string[]
}

/**
 * A seller's listings: the SDK read seam's kind-30402 **stream** for this author,
 * built with the products module's own filter (`buildProductListFilter`), under
 * the same rules the browse feed applies — visible (not hidden), the blacklist,
 * and NIP-09 deletions. Out-of-stock listings stay: a storefront that hides them
 * says "nothing listed" about a seller with a full catalogue, while the browse
 * card already states the availability. A list is a stream (never a `fetch`);
 * breaking at the caught-up marker is what bounds it and what gives the
 * seller-profile frame's status line a real relay verdict instead of an assumed
 * one.
 */
export async function fetchSellerListings(pubkey: string, limit = 50): Promise<SellerListingsResult> {
	if (!isValidHexKey(pubkey)) return { listings: [], eose: [], pending: [] }

	// ADR-0054 D8: when the instance has the index, a seller's listings come from
	// the same search service the browse feed uses. The app's own relay set is a
	// subset of where a seller publishes; the index records the relays that
	// actually observed each listing and the server fetches the payloads there.
	// Without this, a seller whose listings are all outside the app's three relays
	// reads as "3 relays responded with 0 products".
	if (getBrowseSearchProvider() === 'rabbithole') {
		try {
			const result = await rabbitholeSearch(
				{ q: '', limit, filters: [`pubkey = ${JSON.stringify(pubkey)}`] },
				{ baseUrl: getBrowseSearchBaseUrl() },
			)
			// The same post-processing the local read applies: one event per listing
			// address, deleted and blacklisted excluded, hidden listings excluded,
			// and one row per product family.
			const latest = dedupeByCoordinate(result.events)
			const listings = collapseProductFamilyEvents(
				filterBlacklistedEvents([...latest]).filter((event) => isProductListed(event, 'not-hidden')),
			)
			return { listings, eose: result.eose, pending: result.pending }
		} catch {
			// The index is an accelerator, never a dependency: an unreachable service
			// falls back to the local relay stream exactly as the browse read does.
		}
	}

	const context = getReadContext()
	const events: NostrEventLike[] = []
	let caughtUpInfo: CaughtUpInfo | null = null
	for await (const item of context.stream([buildProductListFilter({ limit, author: pubkey })])) {
		if (item.type === 'event') events.push(item.event)
		if (item.type === 'caught-up') {
			caughtUpInfo = item.info
			break
		}
	}

	// A listing its author deleted never surfaces, exactly as in the products
	// module's own list read.
	const live = await excludeDeleted(context, events)
	// One event per listing address, the newest version: relays keep older
	// versions of an edited listing, and without this the profile showed a
	// card for every stored version.
	const latest = dedupeByCoordinate(live)
	// Collapse each product family to ONE row (preferring the parent) before
	// mapping — presentation grouping, not a second stock or ranking filter.
	const listings = collapseProductFamilyEvents(filterBlacklistedEvents([...latest]).filter((event) => isProductListed(event, 'not-hidden')))

	return { listings, eose: caughtUpInfo?.eose ?? [], pending: caughtUpInfo?.pending ?? [] }
}

export function sellerListingsQueryOptions(pubkey: string, limit = 50) {
	return queryOptions({
		queryKey: browseKeys.sellerListings(pubkey, limit),
		queryFn: () => fetchSellerListings(pubkey, limit),
		enabled: isValidHexKey(pubkey),
	})
}

export function useSellerListings(pubkey: string, limit?: number) {
	return useQuery(sellerListingsQueryOptions(pubkey, limit))
}

// ---------------------------------------------------------------------------
// Scope preview image — one bounded single-entity read
// ---------------------------------------------------------------------------

/**
 * A scope preview's image, resolved by the listing's canonical coordinate.
 *
 * A scope preview has no `image_url` on its index document when the document
 * predates the field, and the index's `event_id` may be a stale revision — so
 * neither the hit nor a by-id relay fetch can supply the picture. The same
 * single-entity coordinate resolver the product page uses (ADR-0054) answers
 * it instead: only a `found` verdict with an absolute http(s) image answers,
 * and every other status (absent, not_indexed, unreachable, thrown) leaves the
 * preview's deterministic art tile in place. One bounded request per
 * image-less preview, cached for the coordinate's life. This is a
 * single-entity read, never a list read.
 */
export function sampleImageQueryOptions(coordinate: string) {
	return queryOptions({
		queryKey: browseKeys.sampleImage(coordinate),
		enabled: coordinate.length > 0 && getBrowseSearchProvider() === 'rabbithole',
		staleTime: Number.POSITIVE_INFINITY,
		queryFn: async (): Promise<string | null> => {
			const response = await resolveIndexedListing({ coordinate })
			if (response.status !== 'found' || !response.event) return null
			const image = getProductImages(response.event as unknown as ProductReadEvent)[0]?.[1]
			return typeof image === 'string' && /^https?:\/\//i.test(image) ? image : null
		},
	})
}

export function useSampleImage(coordinate: string | null): string | undefined {
	const { data } = useQuery({ ...sampleImageQueryOptions(coordinate ?? ''), enabled: Boolean(coordinate) && getBrowseSearchProvider() === 'rabbithole' })
	return data ?? undefined
}

// ---------------------------------------------------------------------------
// Category tiles — the index's own counts (the /products tile source)
// ---------------------------------------------------------------------------

/** One category the index counted: the `category_tags` value as the index spells it (lowercase), and how many scanned listings carry it. */
export interface IndexCategoryCount {
	tag: string
	count: number
}

/**
 * The index's own answer for the /products tiles: its category counts, and the
 * first listing picture it stated under each `category_tags` value.
 */
export interface IndexCategoryCounts {
	counts: IndexCategoryCount[]
	/** Keyed by the tag as the index spells it; a tag no listing carried a picture for is absent. */
	images: Readonly<Record<string, string>>
}

/** How many index rows the tiles' picture pass reads. The COUNTS come from the frame's own buckets, so this only decides how many listings a tile may take its picture from. */
export const CATEGORY_TILES_SAMPLE_LIMIT = 100

/**
 * The index's own category counts, as the /products tiles read them.
 *
 * WHY the index rather than the page's listing read: the relay read the tiles
 * used to be built from is a 500-listing scan whose counts are whatever the
 * relays happened to send first — and on an instance whose relays hold nothing
 * it is simply empty, so every tile reads 0. The service indexes the market, and
 * one bounded request answers the counts WITHOUT dialing a relay: the `search`
 * frame's own buckets (each value with the exact count of scanned documents
 * carrying it) and the listing pictures it stated.
 *
 * Only the RabbitHole provider can answer it — the local stream indexes no
 * categories — so the query stays DISABLED and the caller keeps its relay-derived
 * tiles. A failed read rejects the query; the caller falls back to those tiles.
 */
export function browseCategoryTilesQueryOptions(enabled: boolean) {
	return queryOptions({
		queryKey: browseKeys.categoryTiles({ provider: getBrowseSearchProvider() }),
		queryFn: async (context): Promise<IndexCategoryCounts> => {
			// An empty term with `indexOnly` is a valid request: the probe reads the
			// index's own summary and dials no relay at all.
			const result = await rabbitholeSearch(
				{ q: '', limit: CATEGORY_TILES_SAMPLE_LIMIT, indexOnly: true },
				{ signal: context.signal, baseUrl: getBrowseSearchBaseUrl() },
			)
			const counts: IndexCategoryCount[] = []
			for (const bucket of result.buckets) {
				// One dimension is the tiles' business: a labeller tag and a seller
				// are not app categories.
				if (bucket.dimension !== 'category_tags') continue
				counts.push({ tag: bucket.value, count: bucket.count })
			}
			// The picture each tile shows: the first listing image the frame stated
			// under that tag, read from the same `image`/`t` tags the relay path
			// reads (a hit is restated as the event the one mapper understands).
			const images: Record<string, string> = {}
			for (const event of result.indexEvents) {
				const image = getProductImages(event as unknown as ProductReadEvent)[0]?.[1]
				if (!image) continue
				for (const category of getProductCategories(event as unknown as ProductReadEvent)) {
					const tag = category[1]
					if (tag && !(tag in images)) images[tag] = image
				}
			}
			return { counts, images }
		},
		enabled: enabled && getBrowseSearchProvider() === 'rabbithole',
		// The index's own counts move as listings are published, not as a page is
		// read: re-asking per navigation would be a full-set scan for nothing.
		staleTime: 5 * 60 * 1000,
	})
}

export function useBrowseCategoryTiles(enabled: boolean): IndexCategoryCounts | undefined {
	const { data } = useQuery(browseCategoryTilesQueryOptions(enabled))
	return data
}
