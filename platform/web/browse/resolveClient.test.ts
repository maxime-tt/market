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