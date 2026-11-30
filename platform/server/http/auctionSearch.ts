import type { AuctionSearchPublicConfig } from '@platform/auctionSearchConfig'
import type { AuctionIndexProvider } from '@sdk/core/query/queryKeyFactory'
import type { BunRoutes } from './types'

/**
 * platform/server/http/auctionSearch.ts — the auction-lots index surface: the
 * settings read from the server's environment, and the same-origin streaming
 * proxy that makes the service's `/auctions` endpoint reachable from an
 * ordinary browser.
 *
 * Two facts shape this module, exactly as they shape `browseSearch.ts`:
 *
 *   1. The index client runs in the BROWSER, and the service binds loopback on
 *      the SERVER's box. `http://127.0.0.1:7711` in a visitor's browser is the
 *      visitor's own machine, so a remote browser can never reach the service
 *      directly; the proxy mounts it under the app's own origin instead.
 *   2. The service answers `/auctions` with ONE streamed NDJSON response whose
 *      frames must arrive as they are produced (`rabbitholeAuctionsClient.ts`
 *      reads the body chunk by chunk). The proxy therefore hands the upstream
 *      `ReadableStream` straight back — it never buffers the body.
 *
 * Its own switch, NOT browse search's: the lots index is a separate upstream
 * feature and either can be deployed without the other (a deployment may
 * already run `BROWSE_SEARCH_PROVIDER=rabbithole` and still have no auctions
 * index). Default-off: with no environment set the provider resolves to
 * `local` and {@link buildAuctionSearchRoutes} mounts nothing at all.
 */

/** Selects the provider. Anything other than `rabbithole` (case-insensitive) means `local`. */
export const AUCTION_INDEX_PROVIDER_ENV = 'AUCTION_INDEX_PROVIDER'

/** The upstream API base the proxy forwards to (server-side, on this box). */
export const AUCTION_INDEX_UPSTREAM_ENV = 'AUCTION_INDEX_UPSTREAM_URL'

/** The upstream service binds loopback on the app's own box; public exposure is a reverse-proxy decision for the owner. */
export const AUCTION_INDEX_DEFAULT_UPSTREAM = 'http://127.0.0.1:7711'

/** The same-origin path the proxy is mounted under — and therefore the base the browser posts to. */
export const AUCTION_INDEX_PROXY_PREFIX = '/api/auction-search'

/** The environment map the settings are read from (`process.env` in production). */
export type AuctionSearchEnv = Record<string, string | undefined>

/**
 * Resolve the auction-index settings from the server's environment.
 *
 * Unset — or any value other than `rabbithole` — resolves to `local`, which is
 * exactly the behaviour the instance had before this switch existed.
 */
export function resolveAuctionSearchSettings(env: AuctionSearchEnv = process.env): AuctionSearchPublicConfig {
	const provider: AuctionIndexProvider = env[AUCTION_INDEX_PROVIDER_ENV]?.trim().toLowerCase() === 'rabbithole' ? 'rabbithole' : 'local'
	if (provider === 'local') return { provider }

	return {
		provider,
		baseUrl: AUCTION_INDEX_PROXY_PREFIX,
		// A trailing slash would double the separator when a path is appended.
		upstream: (env[AUCTION_INDEX_UPSTREAM_ENV]?.trim() || AUCTION_INDEX_DEFAULT_UPSTREAM).replace(/\/+$/, ''),
	}
}

/**
 * The proxy's routes: the same-origin path, mounted only when the provider is
 * `rabbithole`. Returns an empty record otherwise, so `buildServer` spreads
 * nothing and the app owns no auction-index route at all by default.
 */
export function buildAuctionSearchRoutes(env: AuctionSearchEnv = process.env): BunRoutes {
	const settings = resolveAuctionSearchSettings(env)
	if (settings.provider !== 'rabbithole' || !settings.upstream) return {}

	const upstream = settings.upstream
	const handler = (request: Request): Promise<Response> => proxyAuctionSearchRequest(request, upstream)
	return {
		[AUCTION_INDEX_PROXY_PREFIX]: handler,
		[`${AUCTION_INDEX_PROXY_PREFIX}/*`]: handler,
	}
}

/**
 * Forward one request to the upstream `/auctions` endpoint and hand its response
 * back unbuffered: the returned `Response` is built around the upstream
 * `ReadableStream`, so each NDJSON frame reaches the browser as it arrives.
 * Only the RESPONSE is streamed — an auction request is a bounded JSON document
 * (≤512-char query), so it is read whole and sent as a buffer.
 *
 * Only the framing `content-type` crosses back on the response. The body is
 * already decoded by `fetch`, so forwarding `content-encoding`/`content-length`
 * would misdescribe the stream handed out; `cache-control: no-store` keeps a
 * streamed read out of any cache.
 *
 * The target is built by appending the request's path to the configured
 * upstream base, with leading separators stripped — a request can reach a path
 * on the upstream origin and nothing else (a `//host` or `http://host` suffix
 * cannot escape it).
 */
async function proxyAuctionSearchRequest(request: Request, upstreamBase: string): Promise<Response> {
	const url = new URL(request.url)
	const suffix = url.pathname.slice(AUCTION_INDEX_PROXY_PREFIX.length).replace(/^[/\\]+/, '')

	let target: URL
	try {
		// Trailing slash stripped so `base + '/' + suffix` never doubles the separator.
		target = new URL(`${upstreamBase.replace(/\/+$/, '')}/${suffix}${url.search}`)
	} catch {
		return Response.json({ error: `Auction index upstream is not a valid URL: ${upstreamBase}` }, { status: 502 })
	}

	const forwardBody = request.method !== 'GET' && request.method !== 'HEAD'

	let upstreamResponse: Response
	try {
		upstreamResponse = await fetch(target, {
			method: request.method,
			headers: forwardRequestHeaders(request.headers, forwardBody),
			body: forwardBody ? await request.arrayBuffer() : undefined,
		})
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		return Response.json({ error: `Auction index upstream unreachable: ${message}` }, { status: 502 })
	}

	return new Response(upstreamResponse.body, {
		status: upstreamResponse.status,
		headers: {
			'content-type': upstreamResponse.headers.get('content-type') ?? 'application/x-ndjson',
			'cache-control': 'no-store',
		},
	})
}

/** The request headers worth forwarding: the content type, and nothing that describes a body we re-frame. */
function forwardRequestHeaders(headers: Headers, withBody: boolean): Headers {
	const forwarded = new Headers()
	const contentType = headers.get('content-type')
	if (withBody && contentType) forwarded.set('content-type', contentType)
	const accept = headers.get('accept')
	if (accept) forwarded.set('accept', accept)
	return forwarded
}
