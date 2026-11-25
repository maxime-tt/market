/**
 * platform/server/http/resolve.test.ts — the `/resolve` proxy surface.
 *
 * Pinned here: the route exists only for the `rabbithole` provider; a valid
 * JSON request is forwarded whole to `<upstream>/resolve`; invalid JSON is a
 * 400 without a dial; an unreachable upstream is a 502; the upstream JSON and
 * status pass through.
 */

import { afterEach, describe, expect, test } from 'bun:test'
import { BROWSE_SEARCH_DEFAULT_UPSTREAM } from './browseSearch'
import { RESOLVE_PROXY_PATH, buildResolveRoutes } from './resolve'

const realFetch = globalThis.fetch

afterEach(() => {
	globalThis.fetch = realFetch
})

type ResolveHandler = (request: Request) => Promise<Response>

function resolveHandler(env: Record<string, string | undefined>): ResolveHandler {
	const route = buildResolveRoutes(env)[RESOLVE_PROXY_PATH] as unknown as { POST: ResolveHandler }
	return route.POST
}

interface Forwarded {
	url: string
	method: string
	headers: Headers
	body: string | null
}

/** Point global `fetch` at a canned upstream response and record what the proxy forwarded. */
function stubUpstream(respond: (forwarded: Forwarded) => Response): Forwarded {
	const forwarded: Forwarded = { url: '', method: '', headers: new Headers(), body: null }
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		forwarded.url = String(input)
		forwarded.method = init?.method ?? 'GET'
		forwarded.headers = new Headers(init?.headers)
		forwarded.body = typeof init?.body === 'string' ? init.body : null
		return respond(forwarded)
	}) as unknown as typeof fetch
	return forwarded
}

describe('buildResolveRoutes — mounted only for rabbithole', () => {
	test('the local provider mounts no resolve route', () => {
		expect(buildResolveRoutes({})).toEqual({})
		expect(buildResolveRoutes({ BROWSE_SEARCH_PROVIDER: 'local' })).toEqual({})
		expect(buildResolveRoutes({ BROWSE_SEARCH_PROVIDER: 'rabbit' })).toEqual({})
	})

	test('the rabbithole provider mounts POST on the same-origin path only', () => {
		const routes = buildResolveRoutes({ BROWSE_SEARCH_PROVIDER: 'rabbithole' })
		expect(Object.keys(routes)).toEqual([RESOLVE_PROXY_PATH])
		const route = routes[RESOLVE_PROXY_PATH] as unknown as Record<string, unknown>
		expect(Object.keys(route)).toEqual(['POST'])
	})
})

describe('the resolve proxy', () => {
	test('forwards the JSON body to <upstream>/resolve and passes status, type and body through', async () => {
		const forwarded = stubUpstream(
			() =>
				new Response(JSON.stringify({ status: 'not_indexed', coordinate: null }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				}),
		)

		const response = await resolveHandler({ BROWSE_SEARCH_PROVIDER: 'rabbithole' })(
			new Request('http://app.test/api/resolve', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{"code":"abcd1234","categorySlug":"bitcoin"}',
			}),
		)

		expect(forwarded.url).toBe(`${BROWSE_SEARCH_DEFAULT_UPSTREAM}/resolve`)
		expect(forwarded.method).toBe('POST')
		expect(forwarded.headers.get('content-type')).toBe('application/json')
		expect(forwarded.body).toBe('{"code":"abcd1234","categorySlug":"bitcoin"}')
		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toBe('application/json')
		expect(response.headers.get('cache-control')).toBe('no-store')
		expect(await response.json()).toEqual({ status: 'not_indexed', coordinate: null })
	})

	test('an upstream error status passes through unchanged', async () => {
		stubUpstream(() => new Response('{"error":"boom"}', { status: 500, headers: { 'content-type': 'application/json' } }))
		const response = await resolveHandler({ BROWSE_SEARCH_PROVIDER: 'rabbithole' })(
			new Request('http://app.test/api/resolve', { method: 'POST', body: '{"code":"abcd1234"}' }),
		)
		expect(response.status).toBe(500)
	})

	test('invalid JSON is a 400 without dialling the upstream', async () => {
		let dialled = false
		globalThis.fetch = (async () => {
			dialled = true
			return new Response('{}')
		}) as unknown as typeof fetch

		const response = await resolveHandler({ BROWSE_SEARCH_PROVIDER: 'rabbithole' })(
			new Request('http://app.test/api/resolve', { method: 'POST', body: '{not json' }),
		)
		expect(response.status).toBe(400)
		expect(dialled).toBe(false)
	})

	test('a dead upstream answers 502 rather than throwing', async () => {
		globalThis.fetch = (async () => {
			throw new TypeError('fetch failed')
		}) as unknown as typeof fetch

		const response = await resolveHandler({ BROWSE_SEARCH_PROVIDER: 'rabbithole' })(
			new Request('http://app.test/api/resolve', { method: 'POST', body: '{"coordinate":"30402:aa:bb"}' }),
		)
		const body: unknown = await response.json()
		expect(response.status).toBe(502)
		if (typeof body !== 'object' || body === null || !('error' in body) || typeof body.error !== 'string') {
			throw new Error('expected a JSON error body')
		}
		expect(body.error).toContain('unreachable')
	})
})