import { describe, expect, test } from 'bun:test'
import { productAddress, productCode } from '@sdk/commerce/products/productUrls'
import {
	BROAD_SCAN_LIMIT,
	CATEGORY_SCAN_LIMIT,
	collectProductEvents,
	resolveLegacyProduct,
	resolveProductByCode,
	type CodeRef,
	type IndexedResolveResult,
	type ProductResolveDeps,
} from './productUrlResolve'

const SELLER = 'a'.repeat(64)

type TestEvent = { id: string; kind: number; pubkey: string; created_at: number; tags: string[][] }

function listing(d: string, t: string[] = ['Bitcoin'], id = `id-${d}`): TestEvent {
	return { id, kind: 30402, pubkey: SELLER, created_at: 1, tags: [['d', d], ['title', `Listing ${d}`], ...t.map((v) => ['t', v])] }
}

function deps(overrides: Partial<ProductResolveDeps<TestEvent>> & { scans?: Record<string, TestEvent[]> } = {}) {
	const calls: {
		fetchMany: unknown[]
		fetchByAddress: Array<[string, string]>
		resolveFromIndex: CodeRef[]
	} = { fetchMany: [], fetchByAddress: [], resolveFromIndex: [] }
	const scans = overrides.scans ?? {}
	const value: ProductResolveDeps<TestEvent> = {
		hintAddress: overrides.hintAddress ?? (() => null),
		cachedEvents: overrides.cachedEvents ?? (() => []),
		fetchByAddress:
			overrides.fetchByAddress ??
			(async (pubkey, d) => {
				calls.fetchByAddress.push([pubkey, d])
				return { ...listing(d), id: `fresh-${d}` }
			}),
		fetchMany:
			overrides.fetchMany ??
			(async (filter) => {
				calls.fetchMany.push(filter)
				const tags = filter['#t'] ?? []
				const hit = tags.map((tag) => scans[tag]).find((events) => events !== undefined)
				return hit ?? scans['*'] ?? []
			}),
		resolveFromIndex:
			overrides.resolveFromIndex ??
			(async (ref) => {
				calls.resolveFromIndex.push(ref)
				return { status: 'not_indexed', event: null }
			}),
	}
	return { value, calls }
}

/** A service answer as the stubbed seam, recording the ref it was asked for. */
function depsWithService(answer: IndexedResolveResult<TestEvent>, overrides: Parameters<typeof deps>[0] = {}) {
	const harness = deps(overrides)
	harness.value.resolveFromIndex = async (ref: CodeRef) => {
		harness.calls.resolveFromIndex.push(ref)
		return answer
	}
	return harness
}

describe('resolveProductByCode', () => {
	test('a server hint that hashes to the code is fetched by address, with no scan and no service call', async () => {
		const { value, calls } = deps({ hintAddress: () => productAddress(SELLER, 'miner') })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event?.id).toBe('fresh-miner')
		expect(outcome.serviceStatus).toBeNull()
		expect(calls.fetchByAddress).toEqual([[SELLER, 'miner']])
		expect(calls.fetchMany).toEqual([])
		expect(calls.resolveFromIndex).toEqual([])
	})

	test('a stale hint for another listing is ignored', async () => {
		const { value, calls } = deps({ hintAddress: () => productAddress(SELLER, 'something-else'), scans: { Bitcoin: [listing('miner')] } })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event?.id).toBe('id-miner')
		expect(calls.fetchByAddress).toEqual([])
	})

	test('listings already in memory resolve without a relay request or a service call', async () => {
		const cached = listing('miner')
		const { value, calls } = deps({ cachedEvents: () => [listing('other'), cached] })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event).toBe(cached)
		expect(outcome.serviceStatus).toBeNull()
		expect(calls.resolveFromIndex).toEqual([])
		expect(calls.fetchMany).toEqual([])
	})

	test('the index is asked between the cache walk and the scans, and a found event short-circuits them', async () => {
		const indexed = listing('miner', ['Bitcoin'], 'indexed-miner')
		const { value, calls } = depsWithService(
			{ status: 'found', event: indexed },
			{ cachedEvents: () => [listing('other')] },
		)
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)

		expect(outcome.event).toBe(indexed)
		expect(outcome.serviceStatus).toBe('found')
		expect(calls.resolveFromIndex).toEqual([{ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin', titleSlug: undefined }])
		expect(calls.fetchMany).toEqual([])
	})

	test('a found event whose address does not hash to the code is rejected and the scans run', async () => {
		const { value, calls } = deps({
			resolveFromIndex: async (ref) => {
				calls.resolveFromIndex.push(ref)
				return { status: 'found', event: listing('someone-else') }
			},
			scans: { Bitcoin: [listing('miner')] },
		})
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event?.id).toBe('id-miner')
		expect(outcome.serviceStatus).toBe('unavailable')
		expect(calls.fetchMany).toHaveLength(1)
	})

	test('an absent verdict is definitive: no scan runs and nothing is returned', async () => {
		const { value, calls } = deps({
			resolveFromIndex: async (ref) => {
				calls.resolveFromIndex.push(ref)
				return { status: 'absent', event: null }
			},
			scans: { Bitcoin: [listing('miner')], '*': [listing('miner')] },
		})
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event).toBeNull()
		expect(outcome.serviceStatus).toBe('absent')
		expect(calls.fetchMany).toEqual([])
	})

	test('not_indexed falls through to the scans and remembers the verdict', async () => {
		const wanted = listing('miner')
		const { value, calls } = deps({ scans: { Bitcoin: [wanted] } })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event).toBe(wanted)
		expect(outcome.serviceStatus).toBe('not_indexed')
		expect(calls.fetchMany).toHaveLength(1)
		expect(calls.resolveFromIndex).toHaveLength(1)
	})

	test('unknown + scan failure is reported as unknown, never as absent', async () => {
		const { value, calls } = deps({
			resolveFromIndex: async (ref) => {
				calls.resolveFromIndex.push(ref)
				return { status: 'unknown', event: null }
			},
			scans: { Bitcoin: [], '*': [] },
		})
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'missing'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event).toBeNull()
		expect(outcome.serviceStatus).toBe('unknown')
		// The scans still ran: the index is a hint, not the only reader.
		expect(calls.fetchMany).toHaveLength(2)
	})

	test('an unavailable service (fetch failure) falls through to the scans', async () => {
		const wanted = listing('miner')
		const { value } = deps({
			resolveFromIndex: async () => {
				throw new Error('proxy down')
			},
			scans: { '*': [wanted] },
		})
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event).toBe(wanted)
		expect(outcome.serviceStatus).toBe('unavailable')
	})

	test('scans the URL category first, asking both the canonical name and the space-separated slug', async () => {
		const wanted = listing('cake', ['Food & Drink'])
		const { value, calls } = deps({ scans: { 'Food & Drink': [listing('tea', ['Food & Drink']), wanted] } })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'cake'), categorySlug: 'food-and-drink' }, value)
		expect(outcome.event).toBe(wanted)
		expect(calls.fetchMany).toEqual([{ kinds: [30402], '#t': ['Food & Drink', 'food and drink'], limit: CATEGORY_SCAN_LIMIT }])
	})

	test('a seller-created category is reachable by its space-separated tag', async () => {
		// The URL says `ropa-de-mujer`; the event's own `t` tag is `ropa de mujer`.
		const wanted = listing('vestido', ['ropa de mujer'])
		const { value, calls } = deps({ scans: { 'ropa de mujer': [wanted] } })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'vestido'), categorySlug: 'ropa-de-mujer' }, value)
		expect(outcome.event).toBe(wanted)
		expect(calls.fetchMany).toEqual([{ kinds: [30402], '#t': ['ropa-de-mujer', 'ropa de mujer'], limit: CATEGORY_SCAN_LIMIT }])
	})

	test('a single-word unknown category asks its one tag once', async () => {
		const wanted = listing('lampara', ['ropa'])
		const { value, calls } = deps({ scans: { ropa: [wanted] } })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'lampara'), categorySlug: 'ropa' }, value)
		expect(outcome.event).toBe(wanted)
		expect(calls.fetchMany).toEqual([{ kinds: [30402], '#t': ['ropa'], limit: CATEGORY_SCAN_LIMIT }])
	})

	test('falls back to a broad scan when the category in the URL is stale', async () => {
		const moved = listing('miner', ['Art'])
		const { value, calls } = deps({ scans: { Bitcoin: [listing('other')], '*': [moved] } })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'miner'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event).toBe(moved)
		expect(calls.fetchMany).toEqual([
			{ kinds: [30402], '#t': ['Bitcoin', 'bitcoin'], limit: CATEGORY_SCAN_LIMIT },
			{ kinds: [30402], limit: BROAD_SCAN_LIMIT },
		])
	})

	test('returns null with the service verdict when no listing has the code', async () => {
		const { value } = deps({ scans: { Bitcoin: [listing('a')], '*': [listing('b')] } })
		const outcome = await resolveProductByCode({ code: productCode(SELLER, 'missing'), categorySlug: 'bitcoin' }, value)
		expect(outcome.event).toBeNull()
		expect(outcome.serviceStatus).toBe('not_indexed')
	})
})

describe('resolveLegacyProduct', () => {
	test('event ids go to the id fetch and naddrs to the address fetch; misses are null', async () => {
		const seen: string[] = []
		const legacyDeps = {
			fetchById: async (id: string) => (seen.push(`id:${id}`), id === 'f'.repeat(64) ? 'by-id' : null),
			fetchByAddress: async (pubkey: string, d: string) => (seen.push(`addr:${d}`), 'by-address'),
		}
		expect(await resolveLegacyProduct({ type: 'event-id', id: 'f'.repeat(64) }, legacyDeps)).toBe('by-id')
		expect(await resolveLegacyProduct({ type: 'address', pubkey: SELLER, d: 'miner' }, legacyDeps)).toBe('by-address')
		expect(await resolveLegacyProduct({ type: 'event-id', id: 'e'.repeat(64) }, legacyDeps)).toBeNull()
		expect(seen).toEqual([`id:${'f'.repeat(64)}`, 'addr:miner', `id:${'e'.repeat(64)}`])
	})

	test('a throwing fetch (not found) reads as a miss', async () => {
		const legacyDeps = {
			fetchById: async () => {
				throw new Error('Product not found')
			},
			fetchByAddress: async () => null,
		}
		expect(await resolveLegacyProduct({ type: 'event-id', id: 'f'.repeat(64) }, legacyDeps)).toBeNull()
	})
})

describe('collectProductEvents', () => {
	test('finds listings in arrays, infinite-query pages and single entries, and skips other kinds', () => {
		const a = listing('a')
		const b = listing('b')
		const c = listing('c')
		const note = { kind: 1, pubkey: SELLER, tags: [] }
		expect(collectProductEvents([a, note]) as unknown[]).toEqual([a])
		expect(collectProductEvents({ pages: [[b], [note]] }) as unknown[]).toEqual([b])
		expect(collectProductEvents(c) as unknown[]).toEqual([c])
		expect(collectProductEvents(undefined)).toEqual([])
	})
})