/**
 * platform/web/browse/resolveClient.test.ts — the browser side of `/resolve`.
 *
 * No network (ADR-0005): fetch is injected. Pinned here: the same-origin path
 * and JSON body, the deadline signal, and strict validation of the service's
 * untrusted body (a malformed reply throws rather than reading as absent).
 */

import { describe, expect, test } from 'bun:test'
import {
	RESOLVE_DEFAULT_TIMEOUT_MS,
	RESOLVE_PROXY_PATH,
	ResolveClientError,
	parseResolveResponse,
	resolveIndexedCollection,
	resolveIndexedListing,
	resolveIndexedProfile,
} from './resolveClient'

const FOUND = {
	status: 'found',
	coordinate: '30402:' + 'a'.repeat(64) + ':miner',
	event: { id: 'b'.repeat(64), kind: 30402, pubkey: 'a'.repeat(64), tags: [['d', 'miner']] },
	source: 'wss://relay.example.com',
	relaysQueried: ['wss://relay.example.com'],
	relaysAnswered: ['wss://relay.example.com'],
	relaysFailed: [],
	elapsedMs: 12,
}

describe('resolveIndexedListing', () => {
	test('posts the code and URL hints to the same-origin proxy under the default deadline', async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = []
		const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(input), init })
			return Response.json(FOUND)
		}) as unknown as typeof fetch

		const response = await resolveIndexedListing(
			{ code: 'abcd1234', categorySlug: 'bitcoin', titleSlug: 'old-name' },
			{ fetch: fetchImpl },
		)

		expect(response.status).toBe('found')
		expect(response.event?.id).toBe(FOUND.event.id)
		expect(calls).toHaveLength(1)
		expect(calls[0].url).toBe(RESOLVE_PROXY_PATH)
		expect(calls[0].init?.method).toBe('POST')
		expect(new Headers(calls[0].init?.headers).get('content-type')).toBe('application/json')
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({ code: 'abcd1234', categorySlug: 'bitcoin', titleSlug: 'old-name' })
		expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
		expect(RESOLVE_DEFAULT_TIMEOUT_MS).toBeGreaterThanOrEqual(8_000)
	})

	test('accepts a coordinate request and rejects a request with both or neither', async () => {
		const fetchImpl = (async () => Response.json({ ...FOUND, status: 'not_indexed', coordinate: null, event: undefined })) as unknown as typeof fetch
		expect((await resolveIndexedListing({ coordinate: '30402:aa:bb' }, { fetch: fetchImpl })).status).toBe('not_indexed')

		await expect(resolveIndexedListing({ code: 'abcd1234', coordinate: '30402:aa:bb' })).rejects.toBeInstanceOf(ResolveClientError)
		await expect(resolveIndexedListing({})).rejects.toBeInstanceOf(ResolveClientError)
	})

	test('an HTTP failure throws', async () => {
		const fetchImpl = (async () => new Response('{"error":"down"}', { status: 503 })) as unknown as typeof fetch
		await expect(resolveIndexedListing({ code: 'abcd1234' }, { fetch: fetchImpl })).rejects.toBeInstanceOf(ResolveClientError)
	})

	test('a network failure throws', async () => {
		const fetchImpl = (async () => {
			throw new TypeError('fetch failed')
		}) as unknown as typeof fetch
		await expect(resolveIndexedListing({ code: 'abcd1234' }, { fetch: fetchImpl })).rejects.toBeInstanceOf(ResolveClientError)
	})
})

describe('parseResolveResponse', () => {
	test('accepts each of the four verdicts', () => {
		for (const status of ['found', 'absent', 'unknown', 'not_indexed'] as const) {
			const body = { ...FOUND, status, ...(status === 'found' ? {} : { event: undefined }) }
			expect(parseResolveResponse(body).status).toBe(status)
		}
	})

	test('a found verdict without an event is invalid', () => {
		expect(() => parseResolveResponse({ ...FOUND, event: undefined })).toThrow('`found` requires an event')
	})

	test('an unknown status, bad arrays, bad relay failures and bad elapsedMs are invalid', () => {
		expect(() => parseResolveResponse({ ...FOUND, status: 'maybe' })).toThrow('status')
		expect(() => parseResolveResponse({ ...FOUND, relaysQueried: 'not-an-array' })).toThrow('relaysQueried')
		expect(() => parseResolveResponse({ ...FOUND, relaysAnswered: [1] })).toThrow('relaysAnswered')
		expect(() => parseResolveResponse({ ...FOUND, relaysFailed: [{ relay: 'x' }] })).toThrow('relaysFailed')
		expect(() => parseResolveResponse({ ...FOUND, elapsedMs: Number.NaN })).toThrow('elapsedMs')
		expect(() => parseResolveResponse(null)).toThrow(ResolveClientError)
	})
})
/** Record what the client posts and answer with a canned body. */
function captureFetch(respond: unknown) {
	const calls: Array<{ url: string; init?: RequestInit }> = []
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push({ url: String(input), init })
		return Response.json(respond)
	}) as unknown as typeof fetch
	return { calls, fetchImpl }
}

const PUBKEY = 'a'.repeat(64)
const COLLECTION_COORDINATE = `30405:${PUBKEY}:featured_products`

describe('resolveIndexedCollection', () => {
	test('a bare d posts { collection: { d } } to the same-origin proxy', async () => {
		const { calls, fetchImpl } = captureFetch({
			...FOUND,
			coordinate: COLLECTION_COORDINATE,
			event: { id: 'b'.repeat(64), kind: 30405, pubkey: PUBKEY, tags: [['d', 'featured_products']] },
		})

		const response = await resolveIndexedCollection({ d: 'featured_products' }, { fetch: fetchImpl })

		expect(response.status).toBe('found')
		expect(calls).toHaveLength(1)
		expect(calls[0].url).toBe(RESOLVE_PROXY_PATH)
		expect(calls[0].init?.method).toBe('POST')
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({ collection: { d: 'featured_products' } })
	})

	test('a coordinate posts { collection: { coordinate } }', async () => {
		const { calls, fetchImpl } = captureFetch({ ...FOUND, status: 'not_indexed', coordinate: null, event: undefined })

		await resolveIndexedCollection({ coordinate: COLLECTION_COORDINATE }, { fetch: fetchImpl })

		expect(JSON.parse(String(calls[0].init?.body))).toEqual({ collection: { coordinate: COLLECTION_COORDINATE } })
	})

	test('rejects both or neither form, an empty d, and a malformed coordinate', async () => {
		await expect(resolveIndexedCollection({ d: 'x', coordinate: COLLECTION_COORDINATE })).rejects.toBeInstanceOf(ResolveClientError)
		await expect(resolveIndexedCollection({} as never)).rejects.toBeInstanceOf(ResolveClientError)
		await expect(resolveIndexedCollection({ d: '' })).rejects.toBeInstanceOf(ResolveClientError)
		await expect(resolveIndexedCollection({ coordinate: '30405:abc:featured' })).rejects.toBeInstanceOf(ResolveClientError)
	})
})

describe('resolveIndexedProfile', () => {
	test('posts { profile: { pubkey } }', async () => {
		const { calls, fetchImpl } = captureFetch({
			...FOUND,
			coordinate: `0:${PUBKEY}:`,
			event: { id: 'c'.repeat(64), kind: 0, pubkey: PUBKEY, content: '{"name":"alice"}', tags: [] },
		})

		const response = await resolveIndexedProfile({ pubkey: PUBKEY }, { fetch: fetchImpl })

		expect(response.status).toBe('found')
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({ profile: { pubkey: PUBKEY } })
	})

	test('rejects a non-hex or truncated pubkey before any request', async () => {
		await expect(resolveIndexedProfile({ pubkey: 'a'.repeat(63) })).rejects.toBeInstanceOf(ResolveClientError)
		await expect(resolveIndexedProfile({ pubkey: 'npub1xyz' })).rejects.toBeInstanceOf(ResolveClientError)
	})
})

describe('ambiguous and candidates', () => {
	test('an ambiguous unknown verdict parses with its candidates', () => {
		const body = { ...FOUND, status: 'unknown', event: undefined, ambiguous: true, candidates: ['30405:aa:Kids Menu', '30405:bb:Kids Menu'] }
		const parsed = parseResolveResponse(body)
		expect(parsed.status).toBe('unknown')
		expect(parsed.ambiguous).toBe(true)
		expect(parsed.candidates).toEqual(body.candidates)
	})

	test('an ambiguous verdict without candidates is invalid', () => {
		expect(() => parseResolveResponse({ ...FOUND, status: 'unknown', event: undefined, ambiguous: true })).toThrow('`ambiguous` requires `candidates`')
		expect(() => parseResolveResponse({ ...FOUND, ambiguous: false })).not.toThrow()
		expect(() => parseResolveResponse({ ...FOUND, candidates: ['30405:aa:x'] })).not.toThrow()
	})

	test('a found collection answer still requires an event, through the collection builder', async () => {
		const { fetchImpl } = captureFetch({ ...FOUND, status: 'found', event: undefined })
		await expect(resolveIndexedCollection({ d: 'featured_products' }, { fetch: fetchImpl })).rejects.toThrow('`found` requires an event')
	})
})
