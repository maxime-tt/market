/**
 * platform/web/ssr/ssrPayload.ts — the data a server-rendered product or
 * category page was rendered with (ADR-0048).
 *
 * The server renders the app with this payload and writes it into the page as
 * `<script type="application/json" id="__AR_SSR__">`. Before hydrating, the
 * browser seeds its own query cache from the same payload with the same
 * function (`seedQueryClient`), so its first render reproduces the server's
 * HTML exactly. The payload holds only public data: the instance config that
 * `/api/config` serves, and signed kind 30402 events read from the relays
 * the browser reads.
 */
import type { QueryClient } from '@tanstack/react-query'
import type { PublicAppConfig } from '@sdk/config/instance-config'
import { configKeys, productKeys, profileKeys } from '@sdk/core/query/queryKeyFactory'
import { eventFromSsrPayload, profileFromSsrPayload, type NdkEventContext } from '@platform/web/ndk/ndkEvents'
import { productResolveKeys } from '@platform/web/products/productUrlResolve'

export const SSR_PAYLOAD_ID = '__AR_SSR__'

/** A signed Nostr event as relays send it. */
export interface SsrRawEvent {
	id: string
	pubkey: string
	created_at: number
	kind: number
	tags: string[][]
	content: string
	sig: string
}

export interface SsrPayload {
	v: 1
	/** The path the server rendered; the browser hydrates only on this path. */
	path: string
	config: PublicAppConfig
	/**
	 * The browse page's listings (`productsQueryOptions(500)`), as the server
	 * reads them. The renderer turns them into `tiles` and drops them, so the
	 * page never carries 500 events.
	 */
	products?: SsrRawEvent[]
	/** The category tiles the server rendered, built from `products`. */
	tiles?: SsrCategoryTile[]
	/** The first listings the category list shows, as the server filtered them (default filters). */
	stream?: { tag: string | undefined; events: SsrRawEvent[] }
	/** The product a clean product URL resolved to. */
	product?: { code: string; event: SsrRawEvent; sellerProfile?: SsrRawEvent }
	/**
	 * The app bar's nav-fit estimate (`@ui/appbar/nav-fit-estimate`), made by
	 * the renderer for the brand and labels it rendered. The bar uses it only
	 * while it still shows those (see `platform/web/layout/AppBar.tsx`).
	 */
	appBar?: SsrAppBarFit
}

export interface SsrAppBarFit {
	brand: string
	hasLogo: boolean
	labels: string[]
	minWidth: number
}

export interface SsrCategoryTile {
	name: string
	count: number
	imageUrl?: string
}

/** Most listings the category list's seed carries: the first screens of a 20-card list. */
export const SSR_STREAM_SEED_MAX = 40

/** Query key for the server's category tiles (read once, at mount, until the page's own read answers). */
export const ssrTilesKey = ['ssr', 'tiles'] as const

/** Query key for the server's seed of `useStreamingProducts` (read once, at mount). */
export const ssrStreamSeedKey = (tag: string | undefined) => ['ssr', 'stream-seed', tag ?? ''] as const

/** Query key for the server's app bar estimate (read once, at mount). */
export const ssrAppBarKey = ['ssr', 'app-bar'] as const

function toEvent(raw: SsrRawEvent) {
	return eventFromSsrPayload(raw)
}

/**
 * Bind the seeded events to the browser's NDK once the page has hydrated.
 *
 * The payload's events are built without an NDK (the server has none to give
 * and the first client render must match its HTML), so anything gated on
 * `event.ndk` (the reaction and comment buttons) renders disabled. After
 * hydration the browser swaps each seeded event for the same event bound to
 * its NDK, keeping the cache's timestamp; an entry a query has already
 * replaced, or one already bound, is left alone.
 */
export function bindSeededEvents(queryClient: QueryClient, payload: SsrPayload, ndk: NdkEventContext): void {
	if (!ndk) return
	type Seeded = { id: string; ndk?: unknown }
	const rebind = (key: readonly unknown[], next: () => unknown, isSeeded: (current: unknown) => boolean) => {
		const current = queryClient.getQueryData<unknown>(key)
		if (current === undefined || !isSeeded(current)) return
		queryClient.setQueryData(key, next(), { updatedAt: queryClient.getQueryState(key)?.dataUpdatedAt })
	}
	const unbound = (raw: SsrRawEvent) => (current: unknown) => (current as Seeded).id === raw.id && !(current as Seeded).ndk
	if (payload.stream) {
		const events = payload.stream.events
		rebind(
			ssrStreamSeedKey(payload.stream.tag),
			() => events.map((raw) => eventFromSsrPayload(raw, ndk)),
			(current) =>
				Array.isArray(current) &&
				current.length === events.length &&
				current.every((event: Seeded, i) => event.id === events[i]!.id && !event.ndk),
		)
	}
	if (payload.product) {
		const raw = payload.product.event
		rebind(productResolveKeys.code(payload.product.code), () => eventFromSsrPayload(raw, ndk), unbound(raw))
		rebind(productKeys.details(raw.id), () => eventFromSsrPayload(raw, ndk), unbound(raw))
	}
}

/**
 * Put the payload into a query cache. The server calls it before rendering
 * and the browser before hydrating, so both caches hold the same values.
 * Queries the payload leaves out stay pending on both sides.
 */
export function seedQueryClient(queryClient: QueryClient, payload: SsrPayload, updatedAt = Date.now()): void {
	queryClient.setQueryData(configKeys.all, payload.config, { updatedAt })
	if (payload.appBar) queryClient.setQueryData(ssrAppBarKey, payload.appBar, { updatedAt })
	if (payload.tiles) queryClient.setQueryData(ssrTilesKey, payload.tiles, { updatedAt })
	if (payload.stream) queryClient.setQueryData(ssrStreamSeedKey(payload.stream.tag), payload.stream.events.map(toEvent), { updatedAt })
	if (payload.product) {
		const event = toEvent(payload.product.event)
		queryClient.setQueryData(productResolveKeys.code(payload.product.code), event, { updatedAt })
		queryClient.setQueryData(productKeys.details(event.id), event, { updatedAt })
		const profile = payload.product.sellerProfile
		if (profile && profile.kind === 0 && profile.pubkey === event.pubkey) {
			// `useProfile`'s shape ({ profile, user }); with no `user` the card
			// encodes the npub from the pubkey, as it does after a client read.
			queryClient.setQueryData(profileKeys.details(event.pubkey), { profile: profileFromSsrPayload(profile), user: null }, { updatedAt })
		} else {
			// No kind 0 within the server's budget: the card shows the npub, as it
			// does when a client read finds none, rather than "Loading…". Seeded
			// as stale (updatedAt 0), so the browser still looks for the profile
			// once mounted and the name replaces the npub if one turns up.
			queryClient.setQueryData(profileKeys.details(event.pubkey), { profile: null, user: null }, { updatedAt: 0 })
		}
	}
}

/**
 * JSON for an inline `<script>`: `<` and the two JavaScript line separators
 * are escaped, so no relay-supplied string can close the script or break the
 * parse (`platform/server/routes/pageHtml.ts` `serializePagePayload`, same rule).
 */
export function serializeSsrPayload(payload: SsrPayload): string {
	return JSON.stringify(payload)
		.replace(/</g, '\\u003c')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029')
}

export function ssrPayloadScript(payload: SsrPayload): string {
	return `<script type="application/json" id="${SSR_PAYLOAD_ID}">${serializeSsrPayload(payload)}</script>`
}

/** The payload in this document, if the server rendered the page at this path. */
export function readSsrPayload(doc: Document = document, pathname: string = window.location.pathname): SsrPayload | null {
	const text = doc.getElementById(SSR_PAYLOAD_ID)?.textContent
	if (!text) return null
	try {
		const parsed = JSON.parse(text) as Partial<SsrPayload>
		if (parsed.v !== 1 || typeof parsed.path !== 'string' || !parsed.config) return null
		if (parsed.path.replace(/\/+$/, '') !== pathname.replace(/\/+$/, '')) return null
		return parsed as SsrPayload
	} catch {
		return null
	}
}
