/**
 * `productIndexRead.test.ts` — the products index as the storefront product
 * reads' second source: the filter language it speaks, and the provider gate
 * that decides whether it is a source at all.
 *
 * The filter strings are the contract with the search service (Meilisearch
 * filter syntax), so they are pinned here rather than discovered in a render
 * test: `coordinate`/`category_tags` are the only address shapes the listings
 * index exposes, and each is ONE `IN` filter — several filters are ANDed by the
 * service, which would turn "any of these tags" into "all of these tags".
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { configureBrowseSearch, resetBrowseSearchConfig } from '@platform/web/browse/browseQuery'
import {
	isProductIndexEnabled,
	productCoordinateIndexQueryOptions,
	productIndexFilters,
	productIndexHasSource,
	productIndexQueryOptions,
} from './productIndexRead'

const AUTHOR = 'a'.repeat(64)
const COORDINATE = `30402:${AUTHOR}:tee`

afterEach(() => {
	resetBrowseSearchConfig()
})

describe('productIndexFilters', () => {
	test('coordinates become one quoted IN filter', () => {
		expect(productIndexFilters({ coordinates: [COORDINATE, `30402:${AUTHOR}:mug`], limit: 10 })).toEqual([
			`coordinate IN ["${COORDINATE}", "30402:${AUTHOR}:mug"]`,
		])
	})

	test('tags become ONE filter, never one per tag', () => {
		// One filter per tag would be ANDed into "carries every tag".
		expect(productIndexFilters({ tags: ['pottery', 'mug'], limit: 10 })).toEqual(['category_tags IN ["pottery", "mug"]'])
	})

	test('an author becomes a pubkey equality filter', () => {
		expect(productIndexFilters({ author: AUTHOR, limit: 10 })).toEqual([`pubkey = "${AUTHOR}"`])
	})

	test('a narrowed read carries every filter it was given, and no other', () => {
		expect(productIndexFilters({ coordinates: [COORDINATE], tags: ['pottery'], author: AUTHOR, limit: 10 })).toEqual([
			`coordinate IN ["${COORDINATE}"]`,
			'category_tags IN ["pottery"]',
			`pubkey = "${AUTHOR}"`,
		])
	})

	test('an empty request names nothing — the service refuses an unnarrowed read', () => {
		expect(productIndexFilters({ limit: 10 })).toEqual([])
		expect(productIndexHasSource({ limit: 10 })).toBe(false)
		expect(productIndexHasSource({ coordinates: [COORDINATE], limit: 10 })).toBe(true)
	})

	test('empty lists are not a source', () => {
		expect(productIndexFilters({ coordinates: [], tags: [], limit: 10 })).toEqual([])
		expect(productIndexHasSource({ tags: [], limit: 10 })).toBe(false)
	})
})

describe('the provider gate', () => {
	test('local (the default): the index is not a source and the read refuses to dial', async () => {
		expect(isProductIndexEnabled()).toBe(false)
		const options = productIndexQueryOptions({ tags: ['pottery'], limit: 5 })
		expect(options.enabled).toBe(false)
		// A caller that builds the options before the switch flipped re-reads the
		// provider in `queryFn` and throws rather than reaching for a proxy that
		// may not be mounted.
		await expect(options.queryFn!({} as never)).rejects.toThrow(/no provider/)
	})

	test('rabbithole: the read is enabled, and the provider is part of the key', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		expect(isProductIndexEnabled()).toBe(true)
		const options = productIndexQueryOptions({ tags: ['pottery'], limit: 5 })
		expect(options.enabled).toBe(true)
		expect(JSON.stringify(options.queryKey)).toContain('rabbithole')
	})

	test('an unnarrowed request stays off even with the index selected', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		expect(productIndexQueryOptions({ limit: 5 }).enabled).toBe(false)
		// A held read (a section below the fold) is off too.
		expect(productIndexQueryOptions({ tags: ['pottery'], limit: 5, enabled: false }).enabled).toBe(false)
	})
})

describe('the single-coordinate read', () => {
	test('local: off, and the fn refuses to dial', async () => {
		const options = productCoordinateIndexQueryOptions(COORDINATE)
		expect(options.enabled).toBe(false)
		await expect(options.queryFn!({} as never)).rejects.toThrow(/no provider/)
	})

	test('rabbithole: a found verdict yields the event, and the request names the coordinate', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const event = { id: 'e'.repeat(64), pubkey: AUTHOR, kind: 30402, content: '', tags: [['d', 'tee']] }
		const calls: Array<{ path: string; body: unknown }> = []
		const originalFetch = globalThis.fetch
		globalThis.fetch = (async (path: string, init: RequestInit) => {
			calls.push({ path: String(path), body: JSON.parse(String(init.body)) })
			return new Response(
				JSON.stringify({
					status: 'found',
					coordinate: COORDINATE,
					event,
					relaysQueried: [],
					relaysAnswered: [],
					relaysFailed: [],
					elapsedMs: 3,
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}) as typeof fetch

		try {
			const options = productCoordinateIndexQueryOptions(COORDINATE)
			expect(options.enabled).toBe(true)
			expect(await options.queryFn!({} as never)).toEqual(event)
			expect(calls).toHaveLength(1)
			expect(calls[0]!.path).toContain('/api/resolve')
			expect(calls[0]!.body).toEqual({ coordinate: COORDINATE })
		} finally {
			globalThis.fetch = originalFetch
		}
	})

	test('rabbithole: anything but found is the caller’s fallback, not a guess', async () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const originalFetch = globalThis.fetch
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({ status: 'not_indexed', coordinate: null, relaysQueried: [], relaysAnswered: [], relaysFailed: [], elapsedMs: 1 }),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)) as unknown as typeof fetch

		try {
			const options = productCoordinateIndexQueryOptions(COORDINATE)
			expect(await options.queryFn!({} as never)).toBeNull()
		} finally {
			globalThis.fetch = originalFetch
		}
	})
})
