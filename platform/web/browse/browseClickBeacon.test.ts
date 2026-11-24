/**
 * platform/web/browse/browseClickBeacon.test.ts — the click beacon's contract.
 *
 * What it must do: state the query, the listing's coordinate and the row's
 * 1-based rank in the RENDERED list, once, and only for a RabbitHole search.
 * What it must never do: delay or break the click that produced it.
 *
 * The fetch is stubbed at the module's own seam (`recordBrowseResultClick`'s
 * `fetchImpl`), so these assertions are about the beacon, not a network.
 */

import { beforeEach, describe, expect, test } from 'bun:test'
import { configureBrowseSearch, resetBrowseSearchConfig } from './browseQuery'
import { BROWSE_CLICK_PATH, browseResultClickPayload, browseResultCoordinate, recordBrowseResultClick } from './browseClickBeacon'
import type { BrowseProduct } from './browseProductMap'

const PUBKEY_A = 'a'.repeat(64)
const PUBKEY_B = 'b'.repeat(64)

function product(id: string, pubkey: string, title: string): BrowseProduct {
	return { id, eventId: `evt-${id}`, pubkey, title, categories: [] }
}

/** The rendered list, in the index's relevance order. */
const RENDERED: BrowseProduct[] = [
	product('onekey', PUBKEY_A, 'OneKey Classic 1S'),
	product('pour-over', PUBKEY_B, 'Ceramic Pour-Over Set'),
	product('ceramic-ball', PUBKEY_A, 'Handcrafted Ceramic Ball'),
]

beforeEach(() => {
	resetBrowseSearchConfig()
})

describe('browseResultClickPayload', () => {
	test('states the coordinate and the 1-based rank in the rendered list', () => {
		expect(browseResultClickPayload(RENDERED, 'pour-over', 'cold wallet')).toEqual({
			q: 'cold wallet',
			coordinate: `30402:${PUBKEY_B}:pour-over`,
			position: 2,
			tier: null,
		})
	})

	test('ranks by the rendered order, not by the product’s own id', () => {
		// The list is the index's order; position 1 is whatever renders first.
		expect(browseResultClickPayload(RENDERED, 'onekey', 'cold wallet')?.position).toBe(1)
		expect(browseResultClickPayload(RENDERED, 'ceramic-ball', 'cold wallet')?.position).toBe(3)
	})

	test('trims the query it attributes the click to', () => {
		expect(browseResultClickPayload(RENDERED, 'onekey', '  cold wallet  ')?.q).toBe('cold wallet')
	})

	test('sends nothing for an empty query — a card opened from the home is not a search result', () => {
		expect(browseResultClickPayload(RENDERED, 'onekey', '   ')).toBeNull()
	})

	test('sends nothing for a card that is not in the rendered list', () => {
		expect(browseResultClickPayload(RENDERED, 'not-here', 'cold wallet')).toBeNull()
	})

	test('builds the canonical kind-30402 coordinate', () => {
		expect(browseResultCoordinate(RENDERED[0])).toBe(`30402:${PUBKEY_A}:onekey`)
	})
})

describe('recordBrowseResultClick', () => {
	test('posts once, to the app’s own click path, with the exact payload', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		const calls: Array<{ url: string; init?: RequestInit }> = []
		const fetchImpl = (async (url: string, init?: RequestInit) => {
			calls.push({ url, init })
			return new Response(null, { status: 204 })
		}) as unknown as typeof fetch

		recordBrowseResultClick(browseResultClickPayload(RENDERED, 'pour-over', 'cold wallet'), { fetchImpl })
		await Promise.resolve()

		expect(calls).toHaveLength(1)
		expect(calls[0].url).toBe('/api/browse-search/click')
		expect(calls[0].init?.method).toBe('POST')
		expect(calls[0].init?.keepalive).toBe(true)
		expect(JSON.parse(String(calls[0].init?.body))).toEqual({
			q: 'cold wallet',
			coordinate: `30402:${PUBKEY_B}:pour-over`,
			position: 2,
			tier: null,
		})
	})

	test('falls back to the app’s own path when no base is configured', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		let seen = ''
		const fetchImpl = (async (url: string) => {
			seen = url
			return new Response(null, { status: 204 })
		}) as unknown as typeof fetch

		recordBrowseResultClick(browseResultClickPayload(RENDERED, 'onekey', 'cold wallet'), { fetchImpl })
		await Promise.resolve()

		expect(seen).toBe(BROWSE_CLICK_PATH)
		expect(seen).toBe('/api/browse-search/click')
	})

	test('honours a configured base, without doubling the separator', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search/' })
		let seen = ''
		const fetchImpl = (async (url: string) => {
			seen = url
			return new Response(null, { status: 204 })
		}) as unknown as typeof fetch

		recordBrowseResultClick(browseResultClickPayload(RENDERED, 'onekey', 'cold wallet'), { fetchImpl })
		await Promise.resolve()

		expect(seen).toBe('/api/browse-search/click')
	})

	test('sends nothing for a local-provider browse — there is no relevance order to report', async () => {
		configureBrowseSearch({ provider: 'local' })
		const calls: string[] = []
		const fetchImpl = (async (url: string) => {
			calls.push(url)
			return new Response(null, { status: 204 })
		}) as unknown as typeof fetch

		recordBrowseResultClick(browseResultClickPayload(RENDERED, 'onekey', 'cold wallet'), { fetchImpl })
		await Promise.resolve()

		expect(calls).toEqual([])
	})

	test('sends nothing for a null payload', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		const calls: string[] = []
		const fetchImpl = (async (url: string) => {
			calls.push(url)
			return new Response(null, { status: 204 })
		}) as unknown as typeof fetch

		recordBrowseResultClick(null, { fetchImpl })
		await Promise.resolve()

		expect(calls).toEqual([])
	})

	test('a rejected request never throws into the caller', async () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		const fetchImpl = (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch

		expect(() => recordBrowseResultClick(browseResultClickPayload(RENDERED, 'onekey', 'cold wallet'), { fetchImpl })).not.toThrow()
		// Let the rejection settle: an unhandled one would fail this run.
		await new Promise((resolve) => setTimeout(resolve, 10))
	})

	test('a fetch that throws synchronously never throws into the caller', () => {
		configureBrowseSearch({ provider: 'rabbithole', baseUrl: '/api/browse-search' })
		const fetchImpl = (() => {
			throw new Error('blocked by a browser extension')
		}) as unknown as typeof fetch

		expect(() => recordBrowseResultClick(browseResultClickPayload(RENDERED, 'onekey', 'cold wallet'), { fetchImpl })).not.toThrow()
	})
})
