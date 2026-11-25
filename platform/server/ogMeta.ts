/**
 * Server-side product lookup for social preview (og:) meta injection.
 *
 * When a crawler or link-unfurler requests a product page, the server
 * needs the product's kind 30402 event to render og: tags into the initial
 * HTML. This module fetches that event from the app relay (APP_RELAY_URL —
 * the same relay the server already talks to for invoices and publishing, so
 * no new egress destination), verifies its signature, derives preview meta,
 * and caches the result briefly so repeated crawler hits do not re-query.
 *
 * Product pages are `/products/<category>/<title>-<code>` (ADR-0047); the
 * old `/products/<event id>` and `/products/<naddr>` still resolve. A code is
 * matched against an in-memory code index, then a category scan, then a
 * broad scan of the app relay (see ADR-0047 for the cost).
 *
 * App relay first, then the public relays, under one short budget: the app
 * relay is asked first; when it does not hold the listing (sellers often
 * publish only to public relays), up to OG_MAX_FALLBACK_RELAYS of the
 * instance's public relays are asked in parallel. Those are the same
 * server-configured relays `/api/config` hands browsers (never anything from
 * the request), so the page the visitor sees and its preview come from the
 * same place. One ~2.5s deadline covers every connect and REQ, so a slow or
 * unreachable relay can never stall a crawler; the app relay gets at most
 * OG_APP_RELAY_BUDGET_MS of it when fallbacks exist. On any failure the
 * lookup returns null and the caller serves the untouched SPA shell
 * (graceful degradation, because this feature is SEO-only and must never
 * break the production app).
 *
 * Aggregate work bound: rotating random product ids could otherwise drive
 * unbounded concurrent server-side relay lookups. A small process-wide
 * concurrency cap (OG_MAX_CONCURRENT_LOOKUPS) bounds how many lookups may be
 * in flight at once; when the cap is saturated a new lookup falls back to
 * the plain shell (null) immediately rather than queueing. Concurrent
 * lookups for the SAME id are coalesced onto a single in-flight relay query
 * and share its result, so a burst of crawler hits on one product never
 * fans out into N identical relay queries.
 *
 * Every entry point here is best-effort: on any failure (relay down, timeout,
 * unknown id, bad signature) it returns null and the caller serves the
 * untouched SPA shell. A crawler-friendly page must never hang or 5xx.
 *
 * SEAM NOTE (ADR-0002): this module performs server-runtime relay I/O via raw
 * nostr-tools. ADR-0002 scopes the io.ts seam to app-first migration and
 * defers server runtime to Wave E; the seam's default adapter (NDK browser
 * singleton) cannot execute under Bun. This mirrors the existing
 * `platform/web/app/entry.tsx` server pattern, adds no NDK/adapter imports, and is flagged
 * for the Wave E io-server adapter.
 */
import { Relay } from 'nostr-tools'
import { verifyEvent } from 'nostr-tools/pure'
import type { Filter } from 'nostr-tools'
import { z } from 'zod'

/**
 * The two nostr-tools calls this module makes, behind one seam so a test can
 * drive a fake relay without `mock.module('nostr-tools…')`. A module mock is
 * process-wide in a non-isolated `bun test` run and leaked a tautological
 * `verifyEvent` into every later file (e.g. pagesHttp's bad-signature test).
 */
const defaultOgRelayIo = {
	connect: (url: string): Promise<Relay> => Relay.connect(url),
	verifyEvent: (event: Parameters<typeof verifyEvent>[0]): boolean => verifyEvent(event),
}
let ogRelayIo = defaultOgRelayIo

/**
 * The service call behind one seam: a test can drive a found / not_indexed /
 * 5xx answer without a socket (ADR-0005). Production uses the platform fetch.
 */
type ResolveFetch = (input: string, init?: RequestInit) => Promise<Response>
const defaultResolveFetch: ResolveFetch = (input, init) => fetch(input, init)
let resolveFetch: ResolveFetch = defaultResolveFetch

/** Test seam only: swap the relay connect / signature check, then `reset()`. */
export const ogMetaTestUtils = {
	setRelayIo(io: Partial<typeof defaultOgRelayIo>): void {
		ogRelayIo = { ...defaultOgRelayIo, ...io }
	},
	setResolveFetch(fetchImpl: ResolveFetch | null): void {
		resolveFetch = fetchImpl ?? defaultResolveFetch
	},
	reset(): void {
		ogRelayIo = defaultOgRelayIo
		resolveFetch = defaultResolveFetch
	},
}
import { buildOgProductMeta, type OgProductMeta, type OgTagSourceEvent } from '@sdk/commerce/products/ogTags'
import { resolveBrowseSearchSettings } from './http/browseSearch'
import {
	PRODUCT_CODE_LENGTH,
	categoryTagFromSlug,
	fullProductCode,
	parseProductAddress,
	parseProductsPath,
	pickProductForCode,
	productAddress,
	productCodeMatches,
} from '@sdk/commerce/products/productUrls'

/** Hard global deadline covering connect + REQ for the whole lookup. Crawlers won't wait much longer anyway. */
const OG_FETCH_TIMEOUT_MS = 2_500
/** The app relay's share of the deadline when public relays are there to fall back on. */
const OG_APP_RELAY_BUDGET_MS = 1_500
/** Public relays asked, in parallel, when the app relay misses. */
const OG_MAX_FALLBACK_RELAYS = 3
/** Cache TTL for successful and negative lookups. */
const OG_CACHE_TTL_MS = 5 * 60 * 1000
/** Bounds memory; keys are short (an id, an address or a code). */
const OG_CACHE_MAX_ENTRIES = 128
/**
 * Process-wide cap on concurrent relay lookups. Rotating random ids must not
 * be able to drive unbounded concurrent server-side work; when this many
 * lookups are already in flight, a new one falls back to the plain shell.
 */
const OG_MAX_CONCURRENT_LOOKUPS = 4
/** ADR-0047 code scans: listings asked for per category, then overall. */
const OG_CATEGORY_SCAN_LIMIT = 500
const OG_BROAD_SCAN_LIMIT = 1000
/** ADR-0047: short code → address, filled from every listing a scan sees. */
const OG_CODE_INDEX_MAX_ENTRIES = 2000

const PRODUCT_KIND = 30_402

/** How long SSR waits on `/resolve` before falling back to the existing relay lookup. */
const RESOLVE_SERVICE_TIMEOUT_MS = 3_000

/** The service's `/resolve` reply: only `found` with a shape-complete event is usable here. */
const ServiceResolveReplySchema = z
	.object({
		status: z.enum(['found', 'absent', 'unknown', 'not_indexed']),
		event: z
			.object({
				id: z.string(),
				kind: z.number(),
				pubkey: z.string(),
				created_at: z.number(),
				tags: z.array(z.array(z.string())),
				content: z.string(),
				sig: z.string(),
			})
			.optional(),
	})
	.refine((reply) => reply.status !== 'found' || reply.event !== undefined, {
		message: '`found` requires an event',
		path: ['event'],
	})

interface OgCacheEntry {
	meta: OgProductMeta | null
	expiresAt: number
}

const ogMetaCache = new Map<string, OgCacheEntry>()
const codeIndex = new Map<string, string>()

/** Number of relay lookups currently in flight (the concurrency gate). */
let inFlightLookups = 0
/**
 * In-flight lookups keyed by lookup key, so concurrent requests for the same
 * product coalesce onto a single relay query and share its result.
 */
const inFlightById = new Map<string, Promise<OgProductMeta | null>>()

/** What a `/products/...` path asks the server to look up. */
type OgLookup =
	| { key: string; type: 'event-id'; id: string }
	| { key: string; type: 'address'; pubkey: string; d: string }
	| { key: string; type: 'code'; code: string; categorySlug: string; titleSlug: string }

/**
 * Classify the part of the path after `/products/`: a legacy 64-hex event id,
 * a legacy naddr, or an ADR-0047 `<category>/<title>-<code>` pair. Category
 * pages and anything else return null (no relay IO).
 */
export function parseOgLookup(productRef: string): OgLookup | null {
	const ref = parseProductsPath(`/products/${productRef.trim()}`)
	if (ref.type === 'legacy') {
		if (ref.ref.type === 'event-id') return { key: `id:${ref.ref.id}`, type: 'event-id', id: ref.ref.id }
		return { key: `addr:${ref.ref.pubkey}:${ref.ref.d}`, type: 'address', pubkey: ref.ref.pubkey, d: ref.ref.d }
	}
	if (ref.type === 'product') {
		return { key: `code:${ref.code}`, type: 'code', code: ref.code, categorySlug: ref.categorySlug, titleSlug: ref.titleSlug }
	}
	return null
}

/**
 * Fetch (or recall from cache) preview meta for a product path. Returns null
 * for category pages and other non-product paths, NSFW products, and any
 * lookup failure (relay unreachable or slow). The caller serves the
 * untouched SPA shell when null is returned. The meta carries the listing's
 * canonical path and address (ADR-0047), for `og:url`, the canonical link and
 * the client's lookup hint.
 *
 * Concurrency: when the process-wide cap is saturated, or when the same
 * product is already being looked up, this returns without opening a new
 * relay query — either the shared in-flight result (same product) or null
 * (saturated).
 *
 * @param relayUrl - app relay URL (APP_RELAY_URL; when unset or blank the lookup is skipped)
 * @param productRef - the path after `/products/`: a 64-hex event id, an naddr, or `<category>/<title>-<code>`
 * @param fallbackRelays - the instance's public relays, asked when the app relay misses (server config only)
 */
export async function getProductOgMeta(
	relayUrl: string | undefined,
	productRef: string,
	fallbackRelays: readonly string[] = [],
): Promise<OgProductMeta | null> {
	const lookup = parseOgLookup(productRef)
	if (!lookup) return null

	const relay = relayUrl?.trim()
	if (!relay) return null

	const cached = ogMetaCache.get(lookup.key)
	if (cached && cached.expiresAt > Date.now()) return cached.meta

	// Same-product coalescing: if this product is already being looked up,
	// share the in-flight query instead of opening a second relay connection.
	const inFlight = inFlightById.get(lookup.key)
	if (inFlight) return inFlight

	// Aggregate work bound: when the cap is saturated, fall back to the plain
	// shell immediately rather than queueing unbounded server-side work.
	if (inFlightLookups >= OG_MAX_CONCURRENT_LOOKUPS) {
		console.warn('og: lookup concurrency cap reached, serving plain shell')
		return null
	}

	const pending = performLookup(relay, pickFallbackRelays(relay, fallbackRelays), lookup)
	inFlightById.set(lookup.key, pending)
	inFlightLookups++

	try {
		return await pending
	} finally {
		inFlightById.delete(lookup.key)
		inFlightLookups--
	}
}

/** Distinct ws(s) relays other than the app relay, at most OG_MAX_FALLBACK_RELAYS. */
export function pickFallbackRelays(appRelay: string, relays: readonly string[], max: number = OG_MAX_FALLBACK_RELAYS): string[] {
	const normalize = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase()
	const seen = new Set([normalize(appRelay)])
	const picked: string[] = []
	for (const raw of relays) {
		const url = raw.trim()
		if (!/^wss?:\/\//i.test(url) || seen.has(normalize(url))) continue
		seen.add(normalize(url))
		picked.push(url)
		if (picked.length >= max) break
	}
	return picked
}

/** Run the actual relay lookup, cache the result, and return preview meta. */
async function performLookup(relayUrl: string, fallbackRelays: string[], lookup: OgLookup): Promise<OgProductMeta | null> {
	// ADR-0054 D6: a code lookup asks the index before it scans relays. A
	// `found` answer short-circuits every relay; any other verdict (or a
	// failure) falls through to the existing lookup unchanged.
	if (lookup.type === 'code' && resolveServiceEnabled()) {
		const indexed = await resolveCodeFromService(lookup)
		if (indexed) return rememberMeta(lookup, indexed, null)
	}

	const deadline = Date.now() + OG_FETCH_TIMEOUT_MS
	const appDeadline = fallbackRelays.length > 0 ? Math.min(deadline, Date.now() + OG_APP_RELAY_BUDGET_MS) : deadline
	// ADR-0048: on the app relay, the seller's kind 0 rides the same connection.
	let sellerProfile: RelayEvent | null = null
	let event = await withRelay(relayUrl, appDeadline, async (relay, until) => {
		const found = await findProductEvent(relay, lookup, until, true)
		if (found) sellerProfile = await fetchProfileEvent(relay, found.pubkey, until)
		return found
	})
	if (!event && fallbackRelays.length > 0 && Date.now() < deadline) {
		// Public relays hold far more than this shop, so they get no broad scan.
		event = await firstNonNull(
			fallbackRelays.map((url) => withRelay(url, deadline, (relay, until) => findProductEvent(relay, lookup, until, false))),
		)
	}
	return rememberMeta(lookup, event, sellerProfile)
}

/**
 * ADR-0054 D6: the service's answer for a code, when the provider is enabled.
 * Only a verified kind-30402 event whose address hashes to the code counts;
 * every other outcome (including a broken or slow service) is null, which
 * falls through to the relay lookup.
 */
function resolveServiceEnabled(): boolean {
	const settings = resolveBrowseSearchSettings(process.env)
	return settings.provider === 'rabbithole' && !!settings.upstream
}

async function resolveCodeFromService(lookup: Extract<OgLookup, { type: 'code' }>): Promise<RelayEvent | null> {
	const settings = resolveBrowseSearchSettings(process.env)
	if (settings.provider !== 'rabbithole' || !settings.upstream) return null

	let response: Response
	try {
		response = await resolveFetch(`${settings.upstream.replace(/\/+$/, '')}/resolve`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({
				code: lookup.code,
				categorySlug: lookup.categorySlug,
				titleSlug: lookup.titleSlug,
			}),
			signal: AbortSignal.timeout(RESOLVE_SERVICE_TIMEOUT_MS),
		})
	} catch {
		return null
	}
	if (!response.ok) return null

	let raw: unknown
	try {
		raw = await response.json()
	} catch {
		return null
	}
	const parsed = ServiceResolveReplySchema.safeParse(raw)
	if (!parsed.success || parsed.data.status !== 'found' || !parsed.data.event) return null

	const event = parsed.data.event
	const d = dTag(event)
	if (d === undefined || !productCodeMatches(lookup.code, event.pubkey, d)) return null
	return isVerifiedProduct(event) ? event : null
}

/** Build preview meta from a found (or missing) event and cache it under the lookup key. */
function rememberMeta(lookup: OgLookup, event: RelayEvent | null, sellerProfile: RelayEvent | null): OgProductMeta | null {
	const built = event ? buildOgProductMeta(event as unknown as OgTagSourceEvent) : null
	// ADR-0048: the signed event too, for the server's render of the page.
	const profile = event ? sellerProfile : null
	const meta =
		built && event
			? {
					...built,
					sourceEvent: event as unknown as OgTagSourceEvent,
					...(profile && profile.pubkey === event.pubkey ? { sellerProfileEvent: profile as unknown as OgTagSourceEvent } : {}),
				}
			: null

	ogMetaCache.set(lookup.key, { meta, expiresAt: Date.now() + OG_CACHE_TTL_MS })
	if (ogMetaCache.size > OG_CACHE_MAX_ENTRIES) {
		// Map preserves insertion order: drop the oldest entry.
		const oldest = ogMetaCache.keys().next().value
		if (oldest !== undefined) ogMetaCache.delete(oldest)
	}

	return meta
}

export interface RelayEvent {
	id: string
	kind: number
	pubkey: string
	created_at: number
	tags: string[][]
	content: string
	sig: string
}

/** Untrusted relay data: only a valid-signed kind 30402 event counts. */
export function isVerifiedProduct(event: RelayEvent): boolean {
	return event.kind === PRODUCT_KIND && ogRelayIo.verifyEvent(event as Parameters<typeof verifyEvent>[0])
}

/** Most of the lookup budget a seller's profile may use; a slow profile never costs the product. */
export const OG_PROFILE_BUDGET_MS = 400

/**
 * The newest valid-signed kind 0 for `pubkey`, or null. Bounded by its own
 * short budget and resolved, never rejected, so the product it follows is
 * kept whatever the relay does.
 */
export async function fetchProfileEvent(relay: Relay, pubkey: string, deadline: number): Promise<RelayEvent | null> {
	const budget = Math.min(deadline - Date.now() - 50, OG_PROFILE_BUDGET_MS)
	if (budget <= 0) return null
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<RelayEvent[]>((resolve) => {
		timer = setTimeout(() => resolve([]), budget)
	})
	try {
		const events = await Promise.race([
			requestEvents(relay, { kinds: [0], authors: [pubkey], limit: 1 }, deadline, (event) => event.kind === 0 && event.pubkey === pubkey),
			timeout,
		])
		const verified = events
			.filter((event) => ogRelayIo.verifyEvent(event as Parameters<typeof verifyEvent>[0]))
			.sort((a, b) => b.created_at - a.created_at)
		return verified[0] ?? null
	} catch {
		return null
	} finally {
		clearTimeout(timer)
	}
}

function dTag(event: RelayEvent): string | undefined {
	return event.tags.find((tag) => tag[0] === 'd')?.[1]
}

function rememberCode(event: RelayEvent) {
	const d = dTag(event)
	if (d === undefined || event.kind !== PRODUCT_KIND) return
	// The code is a hash of the address, so an unverified event cannot point
	// a code at the wrong address; the address is still fetched and verified.
	codeIndex.set(fullProductCode(event.pubkey, d).slice(0, PRODUCT_CODE_LENGTH), productAddress(event.pubkey, d))
	if (codeIndex.size > OG_CODE_INDEX_MAX_ENTRIES) {
		const oldest = codeIndex.keys().next().value
		if (oldest !== undefined) codeIndex.delete(oldest)
	}
}

/** The first promise to resolve with a value; null once all have resolved empty. */
function firstNonNull<T>(promises: Array<Promise<T | null>>): Promise<T | null> {
	return new Promise((resolve) => {
		let pending = promises.length
		if (pending === 0) return resolve(null)
		for (const promise of promises) {
			promise.then(
				(value) => {
					pending--
					if (value !== null) resolve(value)
					else if (pending === 0) resolve(null)
				},
				() => {
					pending--
					if (pending === 0) resolve(null)
				},
			)
		}
	})
}

async function findProductEvent(relay: Relay, lookup: OgLookup, deadline: number, broadScan: boolean): Promise<RelayEvent | null> {
	if (lookup.type === 'event-id') {
		// Discard anything that is not the exact product event asked for: a
		// misbehaving relay could answer with a different valid-signed event.
		const events = await requestEvents(
			relay,
			{ ids: [lookup.id], kinds: [PRODUCT_KIND], limit: 1 },
			deadline,
			(event) => event.id === lookup.id,
		)
		return events.find(isVerifiedProduct) ?? null
	}
	if (lookup.type === 'address') return fetchByAddress(relay, lookup.pubkey, lookup.d, deadline)

	// ADR-0047 code lookup: the in-memory index first, then a category scan,
	// then a broad scan. Only events whose address hashes to the code are
	// verified, so a scan costs one hash per listing.
	const hints = { categorySlug: lookup.categorySlug, titleSlug: lookup.titleSlug }
	const indexed = parseProductAddress(codeIndex.get(lookup.code.slice(0, PRODUCT_CODE_LENGTH)) ?? '')
	if (indexed && productCodeMatches(lookup.code, indexed.pubkey, indexed.d)) {
		const event = await fetchByAddress(relay, indexed.pubkey, indexed.d, deadline)
		if (event) return event
	}
	const scans: Filter[] = [
		{ kinds: [PRODUCT_KIND], '#t': [categoryTagFromSlug(lookup.categorySlug)], limit: OG_CATEGORY_SCAN_LIMIT },
		...(broadScan ? [{ kinds: [PRODUCT_KIND], limit: OG_BROAD_SCAN_LIMIT }] : []),
	]
	for (const filter of scans) {
		const events = await requestEvents(relay, filter, deadline)
		events.forEach(rememberCode)
		const matching = events.filter((event) => {
			const d = dTag(event)
			return d !== undefined && productCodeMatches(lookup.code, event.pubkey, d) && isVerifiedProduct(event)
		})
		const picked = pickProductForCode(lookup.code, matching, hints)
		if (picked) return picked
	}
	return null
}

async function fetchByAddress(relay: Relay, pubkey: string, d: string, deadline: number): Promise<RelayEvent | null> {
	const events = await requestEvents(
		relay,
		{ kinds: [PRODUCT_KIND], authors: [pubkey], '#d': [d], limit: 5 },
		deadline,
		(event) => event.pubkey === pubkey && dTag(event) === d,
	)
	const verified = events.filter(isVerifiedProduct).sort((a, b) => b.created_at - a.created_at)
	return verified[0] ?? null
}

/**
 * Connect to the relay and run `work` before `deadline`, which covers the
 * connect and every REQ. Best-effort by contract: any failure means "no
 * preview meta".
 */
export async function withRelay<T>(
	relayUrl: string,
	deadline: number,
	work: (relay: Relay, deadline: number) => Promise<T | null>,
): Promise<T | null> {
	let relay: Relay | null = null
	try {
		// The connect deadline is the terminal failure path for a slow
		// relay: race the connect against it and observe the losing
		// connect even after the race is over, so a connect that
		// resolves late can never leak an open socket.
		const connectTimeout = rejectAfter(Math.max(deadline - Date.now(), 1), 'og: relay connect timeout')
		const connectPromise = ogRelayIo.connect(relayUrl)
		try {
			relay = await Promise.race([connectPromise, connectTimeout.promise])
		} catch (error) {
			// The deadline won while `relay` was still null, so the
			// cleanup below is a no-op — yet the connect can still
			// resolve later with an open WebSocket nobody would close.
			// Close it on late success; a late failure has no socket.
			connectPromise
				.then((lateRelay) => {
					try {
						lateRelay.close()
					} catch {
						// Connection may already be closed.
					}
				})
				.catch(() => {
					// Connect ultimately failed; nothing to close.
				})
			throw error
		} finally {
			// Clear the deadline timer as soon as the race settles, so
			// the winning path does not carry a pending timer into the
			// request phase.
			connectTimeout.cancel()
		}

		const requestTimeout = rejectAfter(Math.max(deadline - Date.now(), 1), 'og: relay request timeout')
		try {
			return await Promise.race([work(relay, deadline), requestTimeout.promise])
		} finally {
			requestTimeout.cancel()
		}
	} catch (error) {
		console.warn('og: product lookup failed:', error instanceof Error ? error.message : String(error))
		return null
	} finally {
		try {
			relay?.close()
		} catch {
			// Connection may already be closed.
		}
	}
}

/**
 * Subscribe with one filter and collect events until EOSE, close or the
 * deadline. With `accept`, events it rejects are dropped, and the first
 * accepted event settles the request when the filter asks for one event.
 */
export function requestEvents(
	relay: Relay,
	filter: Filter,
	deadline: number,
	accept?: (event: RelayEvent) => boolean,
): Promise<RelayEvent[]> {
	return new Promise((resolve) => {
		let settled = false
		const collected: RelayEvent[] = []
		// No timer of its own: the lookup's single request deadline in
		// withRelay ends every REQ (and closes the relay) when it fires.
		if (Date.now() >= deadline) return resolve(collected)

		const sub = relay.subscribe([filter], {
			onevent: (raw) => {
				const event = raw as unknown as RelayEvent
				if (accept && !accept(event)) return
				collected.push(event)
				if (filter.limit === 1 && isVerifiedProduct(event)) settle()
			},
			oneose: () => settle(),
			onclose: () => settle(),
		})

		function settle() {
			if (settled) return
			settled = true
			try {
				sub.close()
			} catch {
				// Subscription may already be closed.
			}
			resolve(collected)
		}
	})
}

function rejectAfter(ms: number, message: string): { promise: Promise<never>; cancel: () => void } {
	let timer: ReturnType<typeof setTimeout>
	const promise = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(message)), ms)
	})
	return {
		promise,
		cancel: () => clearTimeout(timer),
	}
}
