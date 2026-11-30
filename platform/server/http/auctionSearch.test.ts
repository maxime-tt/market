/**
 * platform/server/http/auctionSearch.test.ts — the auction-lots index server surface.
 *
 * Two things are pinned here:
 *
 *   - the environment default is `local` and the proxy is NOT mounted, so an
 *     unconfigured instance keeps the exact behaviour it had before the switch —
 *     and, unlike browse search, this switch is its OWN: selecting the
 *     browse-search provider must not mount the auction proxy;
 *   - when the provider is `rabbithole`, the proxy forwards to the configured
 *     upstream and streams the body back in MORE THAN ONE READ — the frames must
 *     reach the client as they arrive, exactly as they do against the direct API.
 */

import { afterEach, describe, expect, test } from 'bun:test'
import {
	AUCTION_INDEX_DEFAULT_UPSTREAM,
	AUCTION_INDEX_PROXY_PREFIX,
	buildAuctionSearchRoutes,
	resolveAuctionSearchSettings,
} from './auctionSearch'

const realFetch = globalThis.fetch

afterEach(() => {
	globalThis.fetch = realFetch
})

type ProxyHandler = (request: Request) => Promise<Response>

/** The route record's value type is the `BunRouteValue` union; this test knows it just built a function. */
function proxyHandler(env: Record<string, string | undefined>): ProxyHandler {
	return buildAuctionSearchRoutes(env)[`${AUCTION_INDEX_PROXY_PREFIX}/*`] as unknown as ProxyHandler
}

interface Forwarded {
	url: string
	method: string
	headers: Headers
	/** The forwarded request body, decoded (the proxy sends an ArrayBuffer). */
	body: string | null
}

/** Point global `fetch` at a canned upstream response and record what the proxy forwarded. */
function stubUpstream(respond: (forwarded: Forwarded) => Response): Forwarded {
	const forwarded: Forwarded = { url: '', method: '', headers: new Headers(), body: null }
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		forwarded.url = String(input)
		forwarded.method = init?.method ?? 'GET'
		forwarded.headers = new Headers(init?.headers)
		forwarded.body = init?.body instanceof ArrayBuffer ? new TextDecoder().decode(init.body) : null
		return respond(forwarded)
	}) as unknown as typeof fetch
	return forwarded
}

// ---------------------------------------------------------------------------
// The settings read from the server's environment
// ---------------------------------------------------------------------------

describe('resolveAuctionSearchSettings — the environment surface', () => {
	test('unset means local — no route is mounted and no client dials an index', () => {
		expect(resolveAuctionSearchSettings({})).toEqual({ provider: 'local' })
	})

	test('an unrecognised value still means local', () => {
		expect(resolveAuctionSearchSettings({ AUCTION_INDEX_PROVIDER: '' })).toEqual({ provider: 'local' })
		expect(resolveAuctionSearchSettings({ AUCTION_INDEX_PROVIDER: 'rabbit-hole' })).toEqual({ provider: 'local' })
		expect(resolveAuctionSearchSettings({ AUCTION_INDEX_PROVIDER: 'remote' })).toEqual({ provider: 'local' })
	})

	test('rabbithole selects the same-origin base and the loopback upstream', () => {
		expect(resolveAuctionSearchSettings({ AUCTION_INDEX_PROVIDER: 'rabbithole' })).toEqual({
			provider: 'rabbithole',
			baseUrl: AUCTION_INDEX_PROXY_PREFIX,
			upstream: AUCTION_INDEX_DEFAULT_UPSTREAM,
		})
		// The provider name is not case-sensitive.
		expect(resolveAuctionSearchSettings({ AUCTION_INDEX_PROVIDER: 'RabbitHole' }).provider).toBe('rabbithole')
	})

	test('a configured upstream wins, with a trailing slash stripped', () => {
		expect(
			resolveAuctionSearchSettings({
				AUCTION_INDEX_PROVIDER: 'rabbithole',
				AUCTION_INDEX_UPSTREAM_URL: 'http://127.0.0.1:9001/',
			}).upstream,
		).toBe('http://127.0.0.1:9001')
	})

	test('the browse-search provider does not answer for the lots index', () => {
		expect(resolveAuctionSearchSettings({ BROWSE_SEARCH_PROVIDER: 'rabbithole' })).toEqual({ provider: 'local' })
	})
})

// ---------------------------------------------------------------------------
// Mounting — nothing at all unless the index provider is selected
// ---------------------------------------------------------------------------

describe('buildAuctionSearchRoutes — mounted only for the index provider', () => {
	test('the local provider mounts no route', () => {
		expect(buildAuctionSearchRoutes({})).toEqual({})
		expect(buildAuctionSearchRoutes({ AUCTION_INDEX_PROVIDER: 'local' })).toEqual({})
		expect(buildAuctionSearchRoutes({ AUCTION_INDEX_PROVIDER: 'rabbit' })).toEqual({})
	})

	test('the index provider mounts the proxy on both the bare prefix and its subtree', () => {
		const routes = buildAuctionSearchRoutes({ AUCTION_INDEX_PROVIDER: 'rabbithole' })
		expect(Object.keys(routes).sort()).toEqual([AUCTION_INDEX_PROXY_PREFIX, `${AUCTION_INDEX_PROXY_PREFIX}/*`].sort())
	})

	test('selecting browse search alone mounts nothing here', () => {
		expect(buildAuctionSearchRoutes({ BROWSE_SEARCH_PROVIDER: 'rabbithole' })).toEqual({})
	})
})

// ---------------------------------------------------------------------------
// Forwarding
// ---------------------------------------------------------------------------

describe('the auction-index proxy', () => {
	test('forwards method, path, query, body, and content type to the upstream', async () => {
		const forwarded = stubUpstream(
			() => new Response('{"type":"auction"}\n', { status: 200, headers: { 'content-type': 'application/x-ndjson' } }),
		)

		const response = await proxyHandler({ AUCTION_INDEX_PROVIDER: 'rabbithole' })(
			new Request('http://app.test/api/auction-search/auctions?q=card', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{"q":"card"}',
			}),
		)

		expect(forwarded.url).toBe('http://127.0.0.1:7711/auctions?q=card')
		expect(forwarded.method).toBe('POST')
		expect(forwarded.headers.get('content-type')).toBe('application/json')
		expect(forwarded.body).toBe('{"q":"card"}')
		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toBe('application/x-ndjson')
		expect(response.headers.get('cache-control')).toBe('no-store')
	})

	test('a configured upstream is the forwarding target', async () => {
		const forwarded = stubUpstream(() => new Response('ok', { status: 200 }))
		await proxyHandler({
			AUCTION_INDEX_PROVIDER: 'rabbithole',
			AUCTION_INDEX_UPSTREAM_URL: 'http://127.0.0.1:9001',
		})(new Request('http://app.test/api/auction-search/auctions'))

		expect(forwarded.url).toBe('http://127.0.0.1:9001/auctions')
	})

	test('a path suffix cannot move the request off the upstream origin', async () => {
		const forwarded = stubUpstream(() => new Response('ok', { status: 200 }))
		await proxyHandler({ AUCTION_INDEX_PROVIDER: 'rabbithole' })(new Request('http://app.test/api/auction-search//evil.test/steal'))

		expect(forwarded.url).toBe('http://127.0.0.1:7711/evil.test/steal')
	})

	test('a dead upstream answers 502 rather than throwing', async () => {
		globalThis.fetch = (async () => {
			throw new TypeError('fetch failed')
		}) as unknown as typeof fetch

		const response = await proxyHandler({ AUCTION_INDEX_PROVIDER: 'rabbithole' })(
			new Request('http://app.test/api/auction-search/auctions', { method: 'POST', body: '{}' }),
		)
		const body: unknown = await response.json()

		expect(response.status).toBe(502)
		if (typeof body !== 'object' || body === null || !('error' in body) || typeof body.error !== 'string') {
			throw new Error('expected a JSON error body')
		}
		expect(body.error).toContain('unreachable')
	})
})

// ---------------------------------------------------------------------------
// Streaming — the whole point of the proxy
// ---------------------------------------------------------------------------

describe('the auction-index proxy streams', () => {
	test('a chunked upstream response reaches the caller in more than one read', async () => {
		const encoder = new TextEncoder()
		const frames = ['{"type":"auction","hits":[]}\n', '{"type":"outcome","status":"complete"}\n']
		let produced = 0
		// `pull` produces ONE frame per demand: if the proxy buffered the body,
		// the caller would see a single read; a pass-through yields one read per
		// frame, and the first frame arrives while later ones do not yet exist.
		const upstreamBody = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (produced >= frames.length) {
					controller.close()
					return
				}
				controller.enqueue(encoder.encode(frames[produced]))
				produced++
			},
		})
		stubUpstream(() => new Response(upstreamBody, { status: 200, headers: { 'content-type': 'application/x-ndjson' } }))

		const response = await proxyHandler({ AUCTION_INDEX_PROVIDER: 'rabbithole' })(
			new Request('http://app.test/api/auction-search/auctions', { method: 'POST', body: '{"q":"card"}' }),
		)

		const reader = response.body!.getReader()
		const decoder = new TextDecoder()
		const reads: string[] = []
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			reads.push(decoder.decode(value, { stream: true }))
		}

		// One read per frame: a proxy that buffered the body would deliver a
		// single read, and the frames would not be separately observable.
		expect(reads.length).toBe(frames.length)
		expect(reads.join('')).toBe(frames.join(''))
	})
})
