/**
 * platform/server/seo/catalog.ts — the listings the category pages and the
 * sitemap name (ADR-0048 §3, §4).
 *
 * Reads go only to server-controlled relays: `APP_RELAY_URL` and up to three
 * of the public relays `/api/config` gives browsers. Nothing in a request
 * picks a relay. Every read runs under one deadline; a slow relay gives a
 * shorter list, never a hung response. Results are cached, misses included,
 * and at most one build per key runs at a time.
 *
 * Left out, as a visitor's default view leaves them out: NSFW listings, hidden
 * listings, blacklisted sellers and listings, and listings labeled as tests by
 * the app or an admin/editor (ADR-0009). Category lists also leave out
 * out-of-stock listings, as the browse page does by default.
 */
import type { Filter } from 'nostr-tools'
import { verifyEvent } from 'nostr-tools/pure'
import { isNsfwProductEvent, type OgTagSourceEvent } from '@sdk/commerce/products/ogTags'
import { isProductInStock } from '@sdk/commerce/discovery/productAvailability'
import { PRODUCT_KIND, productAddress, productPath, categoryNameFromSlug } from '@sdk/commerce/products/productUrls'
import { formatListedPrice, SEO_CATEGORY_MAX_ITEMS, SEO_SITEMAP_MAX_PRODUCTS, type SeoProductLink } from '@sdk/commerce/products/seoHtml'
import { LABEL_DELETION_KIND, LABEL_EVENT_KIND, LABEL_NAMESPACE, LABEL_VALUE_TEST } from '@sdk/config/test-label-constants'
import { isVerifiedProduct, pickFallbackRelays, requestEvents, withRelay, type RelayEvent } from '../ogMeta'

export const SEO_CATEGORY_DEADLINE_MS = 2_500
export const SEO_SITEMAP_DEADLINE_MS = 5_000
export const SEO_CATEGORY_CACHE_TTL_MS = 5 * 60 * 1000
export const SEO_SITEMAP_CACHE_TTL_MS = 15 * 60 * 1000
export const SEO_SITEMAP_RETRY_MS = 60 * 1000
/** Per-relay REQ limits: the app relay holds this shop; public relays hold everyone. */
const APP_RELAY_SCAN_LIMIT = 2_000
const PUBLIC_RELAY_SCAN_LIMIT = 500
const CATEGORY_SCAN_LIMIT = 200
const LABEL_SCAN_LIMIT = 2_000
const DELETION_CHUNK = 100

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
	deadlines?: { categoryMs?: number; sitemapMs?: number }
}

/** A listing a page may link to. */
export interface CatalogListing {
	title: string
	path: string
	address: string
	createdAt: number
	priceText?: string
	inStock: boolean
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

/**
 * Ask the app relay and the public relays in parallel, keep the newest
 * signed version of each listing, and drop what a visitor would not see.
 */
async function scanListings(deps: CatalogDeps, filter: Omit<Filter, 'limit'>, limits: { app: number; public: number }, deadline: number) {
	const fetchEvents = deps.fetchEvents ?? defaultFetchEvents
	const relays: Array<{ url: string; limit: number }> = []
	if (deps.appRelay) relays.push({ url: deps.appRelay, limit: limits.app })
	for (const url of pickFallbackRelays(deps.appRelay ?? '', deps.publicRelays())) relays.push({ url, limit: limits.public })

	const [results, testLabeled] = await Promise.all([
		Promise.all(
			relays.map(({ url, limit }) =>
				beforeDeadline(fetchEvents(url, { ...filter, kinds: [PRODUCT_KIND], limit }, deadline), deadline, null),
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
			if (!seen || event.created_at > seen.created_at) newest.set(address, event)
		}
	}

	const listings: CatalogListing[] = []
	for (const [address, event] of newest) {
		if (isNsfwProductEvent(event as unknown as OgTagSourceEvent)) continue
		if ((tag(event, 'visibility') || 'on-sale') === 'hidden') continue
		if (deps.isBlacklisted(event.pubkey) || deps.isProductBlacklisted(address) || testLabeled.has(address)) continue
		const priceTag = event.tags.find((t) => t[0] === 'price')
		const price = formatListedPrice(priceTag ? Number.parseFloat(priceTag[1] ?? '') : undefined, priceTag?.[2])
		listings.push({
			title: tag(event, 'title') || 'Untitled Product',
			path: productPath({ pubkey: event.pubkey, tags: event.tags }),
			address,
			createdAt: event.created_at,
			...(price ? { priceText: price.text } : {}),
			inStock: isProductInStock(event),
		})
	}
	listings.sort((a, b) => b.createdAt - a.createdAt)
	return { listings, answered }
}

interface CacheEntry<T> {
	value: T
	expiresAt: number
}

/** The category lists and the sitemap's product list, cached and single-flight. */
export function createSeoCatalog(deps: CatalogDeps) {
	const now = deps.now ?? Date.now
	const categoryCache = new Map<string, CacheEntry<SeoProductLink[] | null>>()
	const categoryInFlight = new Map<string, Promise<SeoProductLink[] | null>>()
	let sitemapCache: CacheEntry<CatalogListing[]> | null = null
	let sitemapInFlight: Promise<CatalogListing[]> | null = null

	return {
		/**
		 * Up to 50 in-stock listings in a known category, newest first. Null for
		 * an unknown category (no relay read) or when no relay answered.
		 */
		categoryListings(slug: string): Promise<SeoProductLink[] | null> {
			const name = categoryNameFromSlug(slug)
			if (!name) return Promise.resolve(null)
			const cached = categoryCache.get(name)
			if (cached && cached.expiresAt > now()) return Promise.resolve(cached.value)
			const running = categoryInFlight.get(name)
			if (running) return running
			const build = scanListings(
				deps,
				{ '#t': [name] },
				{ app: CATEGORY_SCAN_LIMIT, public: CATEGORY_SCAN_LIMIT },
				Date.now() + (deps.deadlines?.categoryMs ?? SEO_CATEGORY_DEADLINE_MS),
			)
				.then(({ listings, answered }) =>
					answered
						? listings
								.filter((listing) => listing.inStock)
								.slice(0, SEO_CATEGORY_MAX_ITEMS)
								.map(({ title, path, priceText }) => ({ title, path, ...(priceText ? { priceText } : {}) }))
						: null,
				)
				.catch(() => null)
				.then((value) => {
					categoryCache.set(name, { value, expiresAt: now() + SEO_CATEGORY_CACHE_TTL_MS })
					return value
				})
				.finally(() => categoryInFlight.delete(name))
			categoryInFlight.set(name, build)
			return build
		},

		/** Up to 2,000 listings for the sitemap, newest first; empty when no relay answered. */
		sitemapListings(): Promise<CatalogListing[]> {
			if (sitemapCache && sitemapCache.expiresAt > now()) return Promise.resolve(sitemapCache.value)
			if (sitemapInFlight) return sitemapInFlight
			sitemapInFlight = scanListings(
				deps,
				{},
				{ app: APP_RELAY_SCAN_LIMIT, public: PUBLIC_RELAY_SCAN_LIMIT },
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
