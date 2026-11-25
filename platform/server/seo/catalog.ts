/**
 * platform/server/seo/catalog.ts — the listings the server-rendered browse
 * and category pages show, and the ones the sitemap names (ADR-0048).
 *
 * Reads go only to server-controlled relays: `APP_RELAY_URL` and the public
 * relays `/api/config` gives browsers (all of them for the browse read, up to
 * three for the sitemap). Nothing in a request picks a relay. Every read runs under one deadline; a slow relay gives a
 * shorter list, never a hung response. Results are cached, misses included,
 * and at most one build per key runs at a time.
 *
 * Left out, as a visitor's default view leaves them out: NSFW listings, hidden
 * listings, blacklisted sellers and listings, and listings labeled as tests by
 * the app or an admin/editor (ADR-0009). The browse read also leaves out
 * out-of-stock listings, as the browse page's own read does (`purchasable`).
 *
 * The browse read counts what the browser's read counts (ADR-0048 §6b): the
 * same relays, NIP-09 deletions by the listing's author, the store's
 * tie-break, and the newest 500 before the visitor filters.
 */
import type { Filter } from 'nostr-tools'
import { verifyEvent } from 'nostr-tools/pure'
import { isNsfwProductEvent, type OgTagSourceEvent } from '@sdk/commerce/products/ogTags'
import { isProductListed } from '@sdk/commerce/discovery/productRead'
import { PRODUCT_KIND, productAddress, productPath } from '@sdk/commerce/products/productUrls'
import { SEO_SITEMAP_MAX_PRODUCTS } from '@sdk/commerce/products/seoHtml'
import { LABEL_DELETION_KIND, LABEL_EVENT_KIND, LABEL_NAMESPACE, LABEL_VALUE_TEST } from '@sdk/config/test-label-constants'
import { isVerifiedProduct, pickFallbackRelays, requestEvents, withRelay, type RelayEvent } from '../ogMeta'
import { buildDeletionLookupFilters } from '@sdk/core/event-store/read'
import { DELETION_REQUEST_KIND, isDeletedBy, isNewerVersion, readDeletionTargets } from '@sdk/core/event-store/mergeRules'

export const SEO_CATEGORY_DEADLINE_MS = 2_500
export const SEO_SITEMAP_DEADLINE_MS = 5_000
export const SEO_CATEGORY_CACHE_TTL_MS = 5 * 60 * 1000
export const SEO_SITEMAP_CACHE_TTL_MS = 15 * 60 * 1000
export const SEO_SITEMAP_RETRY_MS = 60 * 1000
/** Per-relay REQ limits: the app relay holds this shop; public relays hold everyone. */
const APP_RELAY_SCAN_LIMIT = 2_000
const PUBLIC_RELAY_SCAN_LIMIT = 500
/** The browse page's own read size (`productsQueryOptions(500)`). */
export const BROWSE_SCAN_LIMIT = 500
const LABEL_SCAN_LIMIT = 2_000
const DELETION_CHUNK = 100
/** The listings' share of a read's deadline; the NIP-09 lookup gets the rest (ADR-0048 §6b). */
const LISTING_SHARE_OF_DEADLINE = 0.6

/** Read one filter from one relay before the deadline; null when the relay fails. */
export type FetchEvents = (relayUrl: string, filter: Filter, deadline: number) => Promise<RelayEvent[] | null>

export interface CatalogDeps {
	appRelay: string | undefined
	/** The public relays `/api/config` gives browsers. */
	publicRelays: () => readonly string[]
	/** The server's blacklist: seller pubkeys and product coordinates. */
	isBlacklisted: (pubkey: string) => boolean
	isProductBlacklisted: (address: string) => boolean
	/** The app key and the admin/editor set: whose test labels count. */
	isLabeler: (pubkey: string) => boolean
	fetchEvents?: FetchEvents
	now?: () => number
	/** Overrides for tests; the defaults are the ADR's 2.5 s and 5 s. */
	deadlines?: { browseMs?: number; sitemapMs?: number }
}

/** A listing a page may link to. */
export interface CatalogListing {
	title: string
	path: string
	address: string
	createdAt: number
	/** The signed event, for the page's render and its hydration payload. */
	event: RelayEvent
	/** In stock or pre-order: what the browse page lists (`purchasable`). */
	purchasable: boolean
}

const defaultFetchEvents: FetchEvents = (relayUrl, filter, deadline) =>
	withRelay(relayUrl, deadline, (relay, until) => requestEvents(relay, filter, until))

/** Settle with `fallback` at the deadline, whatever the work does. */
function beforeDeadline<T>(work: Promise<T>, deadline: number, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(fallback), Math.max(deadline - Date.now(), 0))
	})
	return Promise.race([work.catch(() => fallback), timeout]).finally(() => clearTimeout(timer))
}

function tag(event: { tags: string[][] }, name: string): string | undefined {
	return event.tags.find((t) => t[0] === name)?.[1]
}

/** Product coordinates labeled as tests by an authorized labeler and not since un-labeled (ADR-0009). */
async function testLabeledAddresses(deps: CatalogDeps, fetchEvents: FetchEvents, deadline: number): Promise<Set<string>> {
	const labeled = new Set<string>()
	if (!deps.appRelay) return labeled
	const labels = (
		(await beforeDeadline(
			fetchEvents(
				deps.appRelay,
				{ kinds: [LABEL_EVENT_KIND], '#L': [LABEL_NAMESPACE], '#l': [LABEL_VALUE_TEST], limit: LABEL_SCAN_LIMIT },
				deadline,
			),
			deadline,
			null,
		)) ?? []
	).filter(
		(event) =>
			event.kind === LABEL_EVENT_KIND &&
			deps.isLabeler(event.pubkey) &&
			event.tags.some((t) => t[0] === 'l' && t[1] === LABEL_VALUE_TEST && t[2] === LABEL_NAMESPACE) &&
			verifyEvent(event as Parameters<typeof verifyEvent>[0]),
	)
	if (labels.length === 0) return labeled

	const deleted = new Set<string>()
	const ids = labels.map((label) => label.id)
	for (let i = 0; i < ids.length; i += DELETION_CHUNK) {
		const chunk = ids.slice(i, i + DELETION_CHUNK)
		const deletions =
			(await beforeDeadline(fetchEvents(deps.appRelay, { kinds: [LABEL_DELETION_KIND], '#e': chunk }, deadline), deadline, null)) ?? []
		for (const deletion of deletions) {
			if (deletion.kind !== LABEL_DELETION_KIND || !verifyEvent(deletion as Parameters<typeof verifyEvent>[0])) continue
			for (const t of deletion.tags) {
				const label = t[0] === 'e' ? labels.find((l) => l.id === t[1]) : undefined
				// Only the labeler can take its own label back.
				if (label && label.pubkey === deletion.pubkey) deleted.add(label.id)
			}
		}
	}
	for (const label of labels) {
		if (deleted.has(label.id)) continue
		for (const t of label.tags) if (t[0] === 'a' && t[1]?.startsWith(`${PRODUCT_KIND}:`)) labeled.add(t[1])
	}
	return labeled
}

/** Addresses whose newest version its author deleted (NIP-09), asked of the same relays the scan read. */
async function deletedAddresses(
	candidates: readonly RelayEvent[],
	relayUrls: readonly string[],
	fetchEvents: FetchEvents,
	deadline: number,
): Promise<Set<string>> {
	const byAddress = new Map<string, RelayEvent>()
	const byId = new Map<string, RelayEvent>()
	for (const event of candidates) {
		byAddress.set(productAddress(event.pubkey, tag(event, 'd') ?? ''), event)
		byId.set(event.id, event)
	}
	const lookups: Array<Promise<RelayEvent[] | null>> = []
	for (let i = 0; i < candidates.length; i += DELETION_CHUNK) {
		for (const filter of buildDeletionLookupFilters(candidates.slice(i, i + DELETION_CHUNK))) {
			for (const url of relayUrls) lookups.push(beforeDeadline(fetchEvents(url, filter as Filter, deadline), deadline, null))
		}
	}
	const deleted = new Set<string>()
	for (const deletions of await Promise.all(lookups)) {
		for (const deletion of deletions ?? []) {
			if (deletion.kind !== DELETION_REQUEST_KIND || !verifyEvent(deletion as Parameters<typeof verifyEvent>[0])) continue
			const targets = readDeletionTargets(deletion)
			const hits = [...targets.coordinates.map((c) => byAddress.get(c)), ...targets.eventIds.map((id) => byId.get(id))]
			for (const event of hits) {
				if (event && isDeletedBy(event, targets)) deleted.add(productAddress(event.pubkey, tag(event, 'd') ?? ''))
			}
		}
	}
	return deleted
}

interface ScanOptions {
	limits: { app: number; public: number }
	/** Ask every public relay the browser reads (browse), or at most three (sitemap). */
	allPublicRelays: boolean
	/** Keep only the newest `window` listings before the visitor filters, as the browser's read does. */
	window?: number
}

/**
 * Ask the app relay and the public relays in parallel, keep the newest
 * signed version of each listing, drop what its author deleted, and drop
 * what a visitor would not see.
 */
async function scanListings(deps: CatalogDeps, filter: Omit<Filter, 'limit'>, options: ScanOptions, deadline: number) {
	const fetchEvents = deps.fetchEvents ?? defaultFetchEvents
	const { limits } = options
	const relays: Array<{ url: string; limit: number }> = []
	if (deps.appRelay) relays.push({ url: deps.appRelay, limit: limits.app })
	const publicRelays = options.allPublicRelays
		? pickFallbackRelays(deps.appRelay ?? '', deps.publicRelays(), Number.POSITIVE_INFINITY)
		: pickFallbackRelays(deps.appRelay ?? '', deps.publicRelays())
	for (const url of publicRelays) relays.push({ url, limit: limits.public })
	const listingDeadline = Date.now() + Math.max(deadline - Date.now(), 0) * LISTING_SHARE_OF_DEADLINE

	const [results, testLabeled] = await Promise.all([
		Promise.all(
			relays.map(({ url, limit }) =>
				beforeDeadline(fetchEvents(url, { ...filter, kinds: [PRODUCT_KIND], limit }, listingDeadline), listingDeadline, null),
			),
		),
		beforeDeadline(testLabeledAddresses(deps, fetchEvents, deadline), deadline, new Set<string>()),
	])
	const answered = results.some((events) => events !== null)

	const newest = new Map<string, RelayEvent>()
	for (const events of results) {
		for (const event of events ?? []) {
			const d = tag(event, 'd')
			if (d === undefined || !isVerifiedProduct(event)) continue
			const address = productAddress(event.pubkey, d)
			const seen = newest.get(address)
			// The event store's rule: newer created_at, then the lower id (NIP-01).
			if (!seen || isNewerVersion(event, seen)) newest.set(address, event)
		}
	}

	const deleted = await beforeDeadline(
		deletedAddresses(
			[...newest.values()],
			relays.map((r) => r.url),
			fetchEvents,
			deadline,
		),
		deadline,
		new Set<string>(),
	)
	let current = [...newest.entries()]
		.filter(([address]) => !deleted.has(address))
		.sort(([, a], [, b]) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))
	if (options.window !== undefined) current = current.slice(0, options.window)

	const listings: CatalogListing[] = []
	for (const [address, event] of current) {
		if (isNsfwProductEvent(event as unknown as OgTagSourceEvent)) continue
		if ((tag(event, 'visibility') || 'on-sale') === 'hidden') continue
		if (deps.isBlacklisted(event.pubkey) || deps.isProductBlacklisted(address) || testLabeled.has(address)) continue
		listings.push({
			title: tag(event, 'title') || 'Untitled Product',
			path: productPath({ pubkey: event.pubkey, tags: event.tags }),
			address,
			createdAt: event.created_at,
			event,
			purchasable: isProductListed(event, 'purchasable'),
		})
	}
	return { listings, answered }
}

interface CacheEntry<T> {
	value: T
	expiresAt: number
}

/** The browse read and the sitemap's product list, cached and single-flight. */
export function createSeoCatalog(deps: CatalogDeps) {
	const now = deps.now ?? Date.now
	let browseCache: CacheEntry<CatalogListing[] | null> | null = null
	let browseInFlight: Promise<CatalogListing[] | null> | null = null
	let sitemapCache: CacheEntry<CatalogListing[]> | null = null
	let sitemapInFlight: Promise<CatalogListing[]> | null = null

	return {
		/**
		 * The purchasable listings among the newest 500, as the browse page
		 * reads them (ADR-0048 §6b): the tiles count them and each category
		 * page lists its own. Null when no
		 * relay answered; misses are cached too, so a dead relay costs one wait
		 * per 5 minutes.
		 */
		browseListings(): Promise<CatalogListing[] | null> {
			if (browseCache && browseCache.expiresAt > now()) return Promise.resolve(browseCache.value)
			if (browseInFlight) return browseInFlight
			browseInFlight = scanListings(
				deps,
				{},
				{ limits: { app: BROWSE_SCAN_LIMIT, public: BROWSE_SCAN_LIMIT }, allPublicRelays: true, window: BROWSE_SCAN_LIMIT },
				Date.now() + (deps.deadlines?.browseMs ?? SEO_CATEGORY_DEADLINE_MS),
			)
				.then(({ listings, answered }) => (answered ? listings.filter((l) => l.purchasable) : null))
				.catch(() => null)
				.then((value) => {
					browseCache = { value, expiresAt: now() + SEO_CATEGORY_CACHE_TTL_MS }
					return value
				})
				.finally(() => {
					browseInFlight = null
				})
			return browseInFlight
		},

		/** Up to 2,000 listings for the sitemap, newest first; empty when no relay answered. */
		sitemapListings(): Promise<CatalogListing[]> {
			if (sitemapCache && sitemapCache.expiresAt > now()) return Promise.resolve(sitemapCache.value)
			if (sitemapInFlight) return sitemapInFlight
			sitemapInFlight = scanListings(
				deps,
				{},
				{ limits: { app: APP_RELAY_SCAN_LIMIT, public: PUBLIC_RELAY_SCAN_LIMIT }, allPublicRelays: false },
				Date.now() + (deps.deadlines?.sitemapMs ?? SEO_SITEMAP_DEADLINE_MS),
			)
				.then(({ listings, answered }) => ({ value: listings.slice(0, SEO_SITEMAP_MAX_PRODUCTS), answered }))
				.catch(() => ({ value: [] as CatalogListing[], answered: false }))
				.then(({ value, answered }) => {
					// A build no relay answered is retried sooner, so a cold start does not hide every listing for 15 minutes.
					sitemapCache = { value, expiresAt: now() + (answered ? SEO_SITEMAP_CACHE_TTL_MS : SEO_SITEMAP_RETRY_MS) }
					return value
				})
				.finally(() => {
					sitemapInFlight = null
				})
			return sitemapInFlight
		},
	}
}

export type SeoCatalog = ReturnType<typeof createSeoCatalog>
