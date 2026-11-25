/**
 * Resolve a clean product URL (ADR-0047) to its kind 30402 listing.
 *
 * Order, cheapest first:
 * 1. the server's `pm:product-address` hint, checked against the code;
 * 2. listings already in the React Query cache (in-app navigation);
 * 3. the app relays, filtered by the URL's category (`#t`);
 * 4. the app relays, unfiltered.
 *
 * The steps are injected (`ProductResolveDeps`) so the order and the matching
 * can be unit tested without relays.
 */
import type { QueryClient } from '@tanstack/react-query'
import { productKeys } from '@sdk/core/query/queryKeyFactory'
import {
	PRODUCT_KIND,
	categoryTagFromSlug,
	parseProductAddress,
	pickProductForCode,
	productCodeMatches,
	type CodeMatchHints,
	type LegacyProductRef,
	type ProductUrlSource,
} from '@sdk/commerce/products/productUrls'
import type { EventFilter, EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { getRawEventStore } from '@platform/web/readContext'
import { createWebRelayReadContext, webRelayPolicy } from '@platform/web/sdkNostrIo'
import { type ProductListingEvent, fetchProduct, fetchProductByATag } from '@platform/web/products/productQuery'

/** The read layer's listing event (what `fetchProduct` returns). */
export type ProductEvent = ProductListingEvent
/** The read layer's filter shape (the SDK read seam's structural filter). */
type ReadFilter = EventFilter

/** Name of the meta tag the server writes when it resolved the listing. */
import { PRODUCT_ADDRESS_META_NAME } from '@sdk/commerce/products/ogTags'
export const PRODUCT_ADDRESS_META = PRODUCT_ADDRESS_META_NAME

export const CATEGORY_SCAN_LIMIT = 500
export const BROAD_SCAN_LIMIT = 1000

/** How long a URL code lookup waits for the app relays (the retired read's own bound). */
const CODE_SCAN_DEADLINE_MS = 8000

type ResolvableEvent = ProductUrlSource & { kind?: number; created_at?: number; id?: string }

export interface ProductResolveDeps<E extends ResolvableEvent> {
	/** The server hint, if the page carries one. */
	hintAddress: () => string | null
	/** Kind 30402 events already held in memory. */
	cachedEvents: () => E[]
	fetchByAddress: (pubkey: string, d: string) => Promise<E | null>
	fetchMany: (filter: ReadFilter) => Promise<E[]>
}

export interface CodeRef extends CodeMatchHints {
	code: string
}

export async function resolveProductByCode<E extends ResolvableEvent>(ref: CodeRef, deps: ProductResolveDeps<E>): Promise<E | null> {
	const hints: CodeMatchHints = { categorySlug: ref.categorySlug, titleSlug: ref.titleSlug }

	// 1. Server hint: trusted only after it hashes to the code in the URL.
	const hinted = parseProductAddress(deps.hintAddress() ?? '')
	if (hinted && productCodeMatches(ref.code, hinted.pubkey, hinted.d)) {
		const event = await deps.fetchByAddress(hinted.pubkey, hinted.d).catch(() => null)
		if (event) return event
	}

	// 2. Already in memory.
	const cached = pickProductForCode(ref.code, deps.cachedEvents(), hints)
	if (cached) return cached

	// 3. Category scan, then 4. broad scan.
	if (ref.categorySlug) {
		// A seller's event carries the category as the space-separated name
		// (`ropa de mujer`) while the URL slug is hyphenated, and the canonical
		// mapping only covers the app's own category list. Ask for both spellings,
		// deduped, so a seller-created category is not an empty scan.
		const slugTag = categoryTagFromSlug(ref.categorySlug)
		const spacedTag = ref.categorySlug.replace(/-/g, ' ').toLowerCase()
		const categoryTags = [...new Set([slugTag, spacedTag])]
		const inCategory = await deps.fetchMany({
			kinds: [PRODUCT_KIND],
			'#t': categoryTags,
			limit: CATEGORY_SCAN_LIMIT,
		})
		const found = pickProductForCode(ref.code, inCategory, hints)
		if (found) return found
	}
	const everything = await deps.fetchMany({ kinds: [PRODUCT_KIND], limit: BROAD_SCAN_LIMIT })
	return pickProductForCode(ref.code, everything, hints)
}

export async function resolveLegacyProduct<E>(
	ref: LegacyProductRef,
	deps: { fetchById: (id: string) => Promise<E | null>; fetchByAddress: (pubkey: string, d: string) => Promise<E | null> },
): Promise<E | null> {
	if (ref.type === 'event-id') return deps.fetchById(ref.id).catch(() => null)
	return deps.fetchByAddress(ref.pubkey, ref.d).catch(() => null)
}

// --- the live dependencies -------------------------------------------------

function isProductEvent(value: unknown): value is ProductEvent {
	if (!value || typeof value !== 'object') return false
	const candidate = value as { kind?: unknown; pubkey?: unknown; tags?: unknown }
	return candidate.kind === PRODUCT_KIND && typeof candidate.pubkey === 'string' && Array.isArray(candidate.tags)
}

/** Walk cached query data (arrays, infinite-query pages, single events) for listings. */
export function collectProductEvents(data: unknown, out: ProductEvent[] = [], depth = 0): ProductEvent[] {
	if (depth > 3 || !data) return out
	if (isProductEvent(data)) {
		out.push(data)
		return out
	}
	if (Array.isArray(data)) {
		for (const item of data) collectProductEvents(item, out, depth + 1)
		return out
	}
	if (typeof data === 'object' && Array.isArray((data as { pages?: unknown }).pages)) {
		collectProductEvents((data as { pages: unknown[] }).pages, out, depth + 1)
	}
	return out
}

function readHintAddress(): string | null {
	if (typeof document === 'undefined') return null
	return document.head.querySelector<HTMLMetaElement>(`meta[name="${PRODUCT_ADDRESS_META}"]`)?.content ?? null
}

export function liveProductResolveDeps(queryClient: QueryClient): ProductResolveDeps<ProductEvent> {
	return {
		hintAddress: readHintAddress,
		cachedEvents: () =>
			queryClient
				.getQueryCache()
				.findAll({ queryKey: productKeys.all })
				.flatMap((query) => collectProductEvents(query.state.data)),
		// `fetchByAddress` now reads over the applesauce seam inside `fetchProductByATag`;
		// there is no relay-readiness gate to consult (the pool exists from boot).
		fetchByAddress: async (pubkey, d) => (await fetchProductByATag(pubkey, d)) as ProductEvent | null,
		fetchMany: async (filter) => {
			// fetch: product URL code lookup (ADR-0047) — no relay filter can match a hash
			const read = createWebRelayReadContext(
				// The port seam's store type is the SDK raw-event store; the app's raw-event store is that port.
				getRawEventStore() as unknown as EventStorePort<Event>,
				[...webRelayPolicy('query')],
				{ deadlineMs: CODE_SCAN_DEADLINE_MS },
			)
			return (await read.fetch([filter])) as unknown as ProductEvent[]
		},
	}
}

export function liveLegacyDeps() {
	return {
		fetchById: (id: string) => fetchProduct(id),
		fetchByAddress: async (pubkey: string, d: string) => (await fetchProductByATag(pubkey, d)) as ProductEvent | null,
	}
}

export const productResolveKeys = {
	code: (code: string) => [...productKeys.all, 'resolve', 'code', code] as const,
	legacy: (segment: string) => [...productKeys.all, 'resolve', 'legacy', segment] as const,
}
