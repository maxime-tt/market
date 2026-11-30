/**
 * platform/web/storefront/productIndexRead.ts — the **products index** as a
 * second source for the CMS / home / featured product reads.
 *
 * ## Why this exists
 *
 * The storefront and featured product reads were written against the app's own
 * relay set: `getReadContext().fetch([{ kinds: [30402], '#d': [...] }])`,
 * `productsByPubkeyQueryOptions` and `productByATagQueryOptions`. That set is a
 * subset of where a listing is published, so a row the editor picked — or the
 * featured products strip — reads as "no products" while the listing is live
 * somewhere the index knows about. The auction blocks already have this second
 * source (`auctionListRead.ts`'s index path, reached through
 * `useAuctionBlockSource`); this is the products counterpart and deliberately
 * the same shape: **one provider gate**, one read per surface, and the relay
 * path untouched when the provider is off.
 *
 * ## It does not re-implement the index client
 *
 * Two clients `browseQuery.ts` already uses answer the reads:
 *   - `rabbitholeSearch` — the streamed NDJSON search — answers the list reads.
 *     Its `filters` are Meilisearch filter strings, joined with `AND` by the
 *     service, so the read is one request per surface.
 *   - `resolveIndexedListing` — the single-entity `/resolve` — answers a card's
 *     own coordinate.
 *
 * ## What the listings index can and cannot answer
 *
 * Measured against the service's own settings
 * (`config/rabbithole.config.json` → `index.filterable_attributes`):
 *   - `coordinate IN [...]` — an explicit address. The home page's list-sourced
 *     product row, the featured products strip and the showcase rows all carry
 *     full `30402:<pubkey>:<d>` coordinates.
 *   - `category_tags IN [...]` — the seller's own `t` tags, i.e. exactly what
 *     the relay read's `#t` filter means (`buildProductListFilter`). One filter
 *     with an `IN` list, never one filter per tag: several filters would be
 *     ANDed by the service and mean "carries every tag", which is not the read.
 *   - `pubkey = "..."` — one seller's listings, the same read
 *     `fetchSellerListings` already routes through the index.
 *   - **not a bare `d` tag.** The listings index has no `d_tag` attribute (only
 *     the collections index does) and a `d` tag is not an address — another
 *     seller may hold the same one. A manual product row therefore keeps its
 *     relay read; resolving its `d` tags by term would paint some arbitrary
 *     listing, which is worse than an honest empty row.
 */

import { queryOptions, useQuery } from '@tanstack/react-query'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { filterBlacklistedEvents } from '@sdk/config/blacklist'
import { isProductListed, type ProductListingVisibility } from '@sdk/commerce/discovery'
import { getBrowseSearchBaseUrl, getBrowseSearchProvider } from '@platform/web/browse/browseQuery'
import { dedupeByCoordinate, rabbitholeSearch } from '@platform/web/browse/rabbitholeClient'
import { resolveIndexedListing } from '@platform/web/browse/resolveClient'

/** Whether the products index is the configured source for these reads. */
export function isProductIndexEnabled(): boolean {
	return getBrowseSearchProvider() === 'rabbithole'
}

/**
 * One index read: what to narrow to, how many, and which listings survive.
 *
 * At least one of `coordinates` / `tags` / `author` must be present — the
 * service refuses an empty query with nothing else to narrow it, and an
 * unnarrowed read would not be this surface's question anyway.
 */
export interface ProductIndexRequest {
	/** Whole `30402:<pubkey>:<d>` coordinates, resolved with one `coordinate IN [...]`. */
	coordinates?: readonly string[]
	/** Seller `t` tags, resolved with one `category_tags IN [...]`. */
	tags?: readonly string[]
	/** One seller's own listings, resolved with `pubkey = "..."`. */
	author?: string
	/** Result cap. The client clamps it into the service's own 1–100 range. */
	limit: number
	/**
	 * Which listings survive the read: `purchasable` is what the relay tag and
	 * author reads use, `not-hidden` what the seller-listing read uses, `all`
	 * what an explicitly addressed row uses (a page that names a listing may
	 * show it even when it has sold out).
	 */
	visibility?: ProductListingVisibility
	/** False to hold the read (e.g. a section that is not near the viewport yet). */
	enabled?: boolean
}

/** A Meilisearch string literal — the filter language's own quoting, never hand-rolled. */
function filterValue(value: string): string {
	return JSON.stringify(value)
}

/**
 * The read as the service's filter list. Pure, so the tests can pin the filter
 * language without a service: `coordinate`/`category_tags` are the only address
 * shapes the listings index exposes, and each is one `IN` filter.
 */
export function productIndexFilters(request: ProductIndexRequest): string[] {
	const filters: string[] = []
	if (request.coordinates && request.coordinates.length > 0) {
		filters.push(`coordinate IN [${request.coordinates.map(filterValue).join(', ')}]`)
	}
	if (request.tags && request.tags.length > 0) {
		filters.push(`category_tags IN [${request.tags.map(filterValue).join(', ')}]`)
	}
	if (request.author) filters.push(`pubkey = ${filterValue(request.author)}`)
	return filters
}

/** Whether the request names anything to read. An unnarrowed read is not a read. */
export function productIndexHasSource(request: ProductIndexRequest): boolean {
	return productIndexFilters(request).length > 0
}

/** Query keys, per provider — the switch is part of the identity, as it is for browse search. */
export const productIndexKeys = {
	all: ['storefront', 'product-index'] as const,
	/** One narrowed list read. */
	search: (request: ProductIndexRequest, provider: string) =>
		[
			...productIndexKeys.all,
			'search',
			provider,
			{
				coordinates: request.coordinates ?? [],
				tags: request.tags ?? [],
				author: request.author ?? '',
				limit: request.limit,
				visibility: request.visibility ?? 'all',
			},
		] as const,
	/** One card's own coordinate, through `/resolve`. */
	coordinate: (coordinate: string, provider: string) => [...productIndexKeys.all, 'coordinate', provider, coordinate] as const,
}

/**
 * The payloads a read keeps: one revision per listing address, blacklisted
 * items dropped, and the surface's own visibility rule applied — the same
 * post-processing every product list read in the app applies. The index's
 * service dials the relays that observed each hit and streams their payloads, so
 * these are real kind-30402 events, not index summaries.
 */
function listedEvents(events: readonly NostrEventLike[], visibility: ProductListingVisibility): NostrEventLike[] {
	return dedupeByCoordinate(filterBlacklistedEvents([...events])).filter((event) => isProductListed(event, visibility))
}

/**
 * The narrowed list read.
 *
 * Disabled while the provider is `local`, and the `queryFn` re-reads the
 * provider and throws rather than dialling a base that is not mounted — the same
 * two-sided gate `auctionSearchQueryOptions` uses.
 */
export function productIndexQueryOptions(request: ProductIndexRequest) {
	const provider = getBrowseSearchProvider()
	const visibility = request.visibility ?? 'all'
	return queryOptions({
		queryKey: productIndexKeys.search(request, provider),
		enabled: (request.enabled ?? true) && provider === 'rabbithole' && productIndexHasSource(request),
		queryFn: async (context): Promise<NostrEventLike[]> => {
			if (getBrowseSearchProvider() !== 'rabbithole') {
				throw new Error('Products index: no provider is configured for this instance')
			}
			const result = await rabbitholeSearch(
				{ q: '', limit: request.limit, filters: productIndexFilters(request) },
				{ signal: context.signal, baseUrl: getBrowseSearchBaseUrl() },
			)
			return listedEvents(result.events, visibility)
		},
	})
}

/** What a surface composes from: the payloads, or `null` while nothing has answered. */
export interface ProductIndexReadState {
	events: NostrEventLike[] | null
	isLoading: boolean
	isError: boolean
}

/** Nothing read yet, and nothing owed: the state a provider-off surface reports. */
const EMPTY_READ: ProductIndexReadState = { events: null, isLoading: false, isError: false }

/**
 * The index read for a surface.
 *
 * The provider gate is applied **here** as well as in the query options, so a
 * surface that mounts with the provider off ignores whatever the cache happens
 * to hold for the index key and reports "nothing read" — the relay read is its
 * source then, and the two must not be mixed.
 */
export function useProductIndexRead(request: ProductIndexRequest): ProductIndexReadState {
	const enabled = isProductIndexEnabled()
	const query = useQuery(productIndexQueryOptions(request))
	if (!enabled) return EMPTY_READ
	return { events: query.data ?? null, isLoading: query.isLoading, isError: query.isError }
}

/**
 * One coordinate, through the single-entity `/resolve`.
 *
 * A `found` verdict carries the event; every other status (`absent`,
 * `not_indexed`, `unknown`) and every throw is the caller's own fallback, so a
 * slow or dead service costs this read nothing but its own deadline.
 */
export function productCoordinateIndexQueryOptions(coordinate: string) {
	const provider = getBrowseSearchProvider()
	return queryOptions({
		queryKey: productIndexKeys.coordinate(coordinate, provider),
		enabled: provider === 'rabbithole' && coordinate.length > 0,
		staleTime: 5 * 60 * 1000,
		queryFn: async (): Promise<NostrEventLike | null> => {
			if (getBrowseSearchProvider() !== 'rabbithole') {
				throw new Error('Products index: no provider is configured for this instance')
			}
			const response = await resolveIndexedListing({ coordinate })
			return response.status === 'found' && response.event ? (response.event as unknown as NostrEventLike) : null
		},
	})
}

/** One coordinate's listing from the index, or `null` while nothing has answered / the provider is off. */
export function useProductCoordinateIndex(coordinate: string): { event: NostrEventLike | null; isLoading: boolean; isError: boolean } {
	const enabled = isProductIndexEnabled()
	const query = useQuery(productCoordinateIndexQueryOptions(coordinate))
	if (!enabled) return { event: null, isLoading: false, isError: false }
	return { event: query.data ?? null, isLoading: query.isLoading, isError: query.isError }
}
