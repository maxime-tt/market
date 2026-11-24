/**
 * platform/web/browse/browseClickBeacon.ts — the browse result click beacon.
 *
 * When a visitor OPENS a listing from a browse result, the search service wants
 * to know which result it was: the query, the listing's `30402` coordinate, and
 * the row's 1-based rank in what was actually rendered. That is the only way it
 * can learn whether its own relevance order is the order a buyer picks from.
 *
 * Three rules shape this module, and each one is a way a beacon usually goes
 * wrong:
 *
 *  1. It never blocks or delays navigation. The request is started and then
 *     forgotten — nothing awaits it, nothing reads its response.
 *  2. It never throws into React. A rejected request is swallowed here; a
 *     visitor's click must not depend on a telemetry endpoint being up.
 *  3. It states nothing it does not know. A local-provider browse (no search
 *     service) sends nothing at all, and a card whose query is empty has no
 *     query to attribute the click to, so it sends nothing either.
 *
 * The request goes to the app's OWN origin (`/api/browse-search/click`), not to
 * the service: the service binds loopback on the server's box, and the app's
 * browse-search proxy forwards the path to it (`browseSearch.ts` forwards the
 * whole `/api/browse-search/*` prefix, so `/click` lands on the service's own
 * `/click` route).
 */

import type { BrowseProduct } from './browseProductMap'
import { getBrowseSearchBaseUrl, getBrowseSearchProvider } from './browseQuery'

/** The app's own proxy path for a browse click, used when no base is configured. */
export const BROWSE_CLICK_PATH = '/api/browse-search/click'

/**
 * What the service receives. `tier` is `null` by contract — the ranking tier is
 * the service's own business, not something the app may invent.
 */
export interface BrowseClickPayload {
	/** The query that produced the result. */
	q: string
	/** The listing's canonical `30402:<pubkey>:<d>` coordinate. */
	coordinate: string
	/** The row's 1-based position in the rendered result list. */
	position: number
	tier: null
}

/** A listing's canonical kind-30402 coordinate, built the way the service builds it. */
export function browseResultCoordinate(product: Pick<BrowseProduct, 'pubkey' | 'id'>): string {
	return `30402:${product.pubkey}:${product.id}`
}

/**
 * The beacon payload for opening `id` from `products`, or `null` when there is
 * nothing honest to send.
 *
 * `products` is the RENDERED list, in render order — which is the index's
 * relevance order for a RabbitHole search — so its index is the rank the
 * visitor saw. `q` must be the term that produced it: an empty term (a card
 * opened from the home or a category row) is not a search result, so it sends
 * nothing rather than attributing the click to no query at all.
 */
export function browseResultClickPayload(products: readonly BrowseProduct[], id: string, q: string): BrowseClickPayload | null {
	const term = q.trim()
	if (!term) return null
	const index = products.findIndex((product) => product.id === id)
	if (index === -1) return null
	const product = products[index]
	return {
		q: term,
		coordinate: browseResultCoordinate(product),
		position: index + 1,
		tier: null,
	}
}

export interface RecordBrowseClickOptions {
	/** The `fetch` to use (stubbed in tests). Defaults to the global fetch. */
	fetchImpl?: typeof fetch
	/** The API base. Defaults to the configured base, then the app's own proxy path. */
	baseUrl?: string
}

/**
 * Send the click — fire and forget.
 *
 * Returns nothing and awaits nothing: the caller navigates immediately, and the
 * request rides along (`keepalive` lets it survive the navigation). Any failure
 * — a rejected fetch, a synchronous throw from a stub, a missing provider — is
 * absorbed here, so a click can never fail because a beacon did.
 *
 * Nothing is sent for the `local` provider: that browse session has no search
 * service behind it, so there is no relevance order to report a click against.
 */
export function recordBrowseResultClick(payload: BrowseClickPayload | null, options: RecordBrowseClickOptions = {}): void {
	if (!payload) return
	if (getBrowseSearchProvider() !== 'rabbithole') return

	const fetchImpl = options.fetchImpl ?? fetch
	const base = (options.baseUrl ?? getBrowseSearchBaseUrl() ?? '').replace(/\/+$/, '')
	const url = base ? `${base}/click` : BROWSE_CLICK_PATH

	try {
		const request = fetchImpl(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload),
			// The navigation this click triggers must not cancel the beacon.
			keepalive: true,
		})
		// Never awaited, never surfaced: a rejected beacon is not the page's problem.
		void Promise.resolve(request).catch(() => {})
	} catch {
		// A synchronous throw (a broken stub, a blocked fetch) is swallowed too.
	}
}
