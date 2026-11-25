/**
 * platform/web/collections/collectionQuery.test.ts — a collection must resolve from the
 * `30405:<pubkey>:<d>` coordinate the app itself emits and the search index stores.
 *
 * Regression pinned here: `fetchCollectionById` accepted a d-tag or a 64-hex event id only.
 * A coordinate is neither — the `#d` lookup searched for the literal `30405:…:…` string and
 * the event-id branch was never entered — so opening `/collection/30405:…:…` answered
 * "The collection you're looking for doesn't exist." The coordinate is the form typed
 * collection/seller result rows link with, so it has to resolve through the existing
 * a-tag/naddr path.
 *
 * Every case asserts the relay traffic the resolver actually produced, so a path that
 * "works" by falling through to another lookup is caught.
 */
import { beforeEach, afterEach, describe, expect, mock, test } from 'bun:test'
import { nip19 } from 'nostr-tools'

/** A real index coordinate's author (collections index, 2026-11-25). */
const PUBKEY = '7b3979f5936f590541eb4f51c2ce3094194d1c57386e706dd05aca98766a7ceb'
const EVENT_ID = 'b2'.repeat(32)

/** Relay traffic the resolver actually produced — the assertions read these, not spies. */
const dTagLookups: string[] = []
const naddrLookups: string[] = []
const eventIdLookups: string[] = []

/** Minimal event shape: only what the resolver and the assertions touch. */
const collectionEvent = (pubkey: string, dTag: string) =>
	({
		id: EVENT_ID,
		kind: 30405,
		pubkey,
		created_at: 1795014469,
		tags: [
			['d', dTag],
			['title', 'Featured Products'],
		],
		content: '',
	})
/** Reach the resolver through the real fixtures, then settle any a-tag read for it. */
const actualReadContext = await import('@platform/web/readContext')

mock.module('@platform/web/readContext', () => ({
	...actualReadContext,
	fetchEventsByFilter: async (filter: Record<string, unknown>) => {
		const dTag = ((filter?.['#d'] as string[] | undefined) ?? [])[0] ?? ''
		dTagLookups.push(dTag)
		return dTag === 'featured_products' ? [collectionEvent(PUBKEY, dTag)] : []
	},
	fetchEventById: async (id: string) => {
		eventIdLookups.push(id)
		return id === EVENT_ID ? collectionEvent(PUBKEY, 'by-id') : null
	},
	fetchEventByNaddr: async (naddr: string) => {
		naddrLookups.push(naddr)
		const decoded = nip19.decode(naddr)
		if (decoded.type !== 'naddr' || decoded.data.kind !== 30405) return null
		return collectionEvent(decoded.data.pubkey, decoded.data.identifier)
	},
}))

// `fetchCollectionById`'s index path wraps a service event in the app's NDK handle. The real
// bridge is imported first so only `getAppNdk` is replaced; `null` exercises the no-handle fallback.
const actualPublishContext = await import('@platform/web/ndkPublishContext')
let appNdk: unknown = {}
mock.module('@platform/web/ndkPublishContext', () => ({ ...actualPublishContext, getAppNdk: () => appNdk }))

const { fetchCollectionById, parseCollectionCoordinate } = await import('@platform/web/collections/collectionQuery')

/** The `/api/resolve` bodies the resolver posted (the app's own path is elsewhere). */
const serviceCalls: Array<{ url: string; body: unknown }> = []
const realFetch = globalThis.fetch

function stubService(answer: unknown) {
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		serviceCalls.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) })
		return Response.json(answer)
	}) as unknown as typeof fetch
}

/** A complete service envelope; each test overrides the verdict and the event. */
const serviceAnswer = (overrides: Record<string, unknown>) => ({
	status: 'found',
	coordinate: `30405:${PUBKEY}:featured_products`,
	relaysQueried: ['wss://relay.example.com'],
	relaysAnswered: ['wss://relay.example.com'],
	relaysFailed: [],
	elapsedMs: 3,
	...overrides,
})

const indexedCollection = (dTag: string) => ({
	id: 'f'.repeat(64),
	kind: 30405,
	pubkey: PUBKEY,
	created_at: 1795014469,
	tags: [
		['d', dTag],
		['title', 'Indexed Collection'],
	],
	content: '',
})

beforeEach(() => {
	dTagLookups.length = 0
	naddrLookups.length = 0
	eventIdLookups.length = 0
	serviceCalls.length = 0
	appNdk = {}
	globalThis.fetch = realFetch
})

afterEach(() => {
	globalThis.fetch = realFetch
	appNdk = {}
})

describe('fetchCollectionById resolves a 30405 coordinate through the a-tag/naddr path', () => {
	test('a real index coordinate resolves, and no #d lookup is issued', async () => {
		const coordinate = `30405:${PUBKEY}:featured_products`

		const event = await fetchCollectionById(coordinate)

		expect(event).not.toBeNull()
		expect(event?.tags).toContainEqual(['d', 'featured_products'])
		// The coordinate must never travel as a `#d` filter value.
		expect(dTagLookups).toEqual([])
		expect(eventIdLookups).toEqual([])
		expect(naddrLookups).toHaveLength(1)
	})

	test('the naddr handed to the relay carries kind 30405, the coordinate pubkey and the d tag', async () => {
		await fetchCollectionById(`30405:${PUBKEY}:harbor-agent-kits`)

		expect(naddrLookups).toHaveLength(1)
		const decoded = nip19.decode(naddrLookups[0])
		expect(decoded.type).toBe('naddr')
		if (decoded.type !== 'naddr') return
		expect(decoded.data.kind).toBe(30405)
		expect(decoded.data.pubkey).toBe(PUBKEY)
		expect(decoded.data.identifier).toBe('harbor-agent-kits')
	})

	test('a d tag that itself contains a colon keeps every segment after the pubkey', async () => {
		await fetchCollectionById(`30405:${PUBKEY}:Dark Roast: v2`)

		expect(naddrLookups).toHaveLength(1)
		const decoded = nip19.decode(naddrLookups[0])
		if (decoded.type !== 'naddr') throw new Error(`expected naddr, got ${decoded.type}`)
		expect(decoded.data.identifier).toBe('Dark Roast: v2')
	})
})

describe('the existing id and tag paths still work', () => {
	test('a plain d tag still resolves through the #d filter and never builds an naddr', async () => {
		const event = await fetchCollectionById('featured_products')

		expect(event?.pubkey).toBe(PUBKEY)
		expect(dTagLookups).toEqual(['featured_products'])
		expect(naddrLookups).toEqual([])
		expect(eventIdLookups).toEqual([])
	})

	test('a 64-hex event id still resolves when no d tag matches', async () => {
		const event = await fetchCollectionById(EVENT_ID)

		expect(event?.id).toBe(EVENT_ID)
		expect(dTagLookups).toEqual([EVENT_ID])
		expect(eventIdLookups).toEqual([EVENT_ID])
	})

	test('an unknown id returns null without inventing an event', async () => {
		expect(await fetchCollectionById('no-such-collection')).toBeNull()
		expect(dTagLookups).toEqual(['no-such-collection'])
		expect(naddrLookups).toEqual([])
	})
})

describe('parseCollectionCoordinate only accepts a usable coordinate', () => {
	test('splits pubkey and d tag', () => {
		expect(parseCollectionCoordinate(`30405:${PUBKEY}:featured_products`)).toEqual({
			pubkey: PUBKEY,
			dTag: 'featured_products',
		})
	})

	test('rejects other kinds, a missing separator, a malformed pubkey and an empty d tag', () => {
		expect(parseCollectionCoordinate(`30402:${PUBKEY}:some-product`)).toBeNull()
		expect(parseCollectionCoordinate('30405:no-separator')).toBeNull()
		expect(parseCollectionCoordinate('30405:not-a-pubkey:featured_products')).toBeNull()
		expect(parseCollectionCoordinate(`30405:${PUBKEY}:`)).toBeNull()
	})

	test('a rejected coordinate falls back to the d-tag lookup instead of throwing', async () => {
		expect(await fetchCollectionById(`30405:not-a-pubkey:featured_products`)).toBeNull()
		expect(naddrLookups).toEqual([])
	})
})

describe('fetchCollectionById asks the index first for a bare d tag', () => {
	test('found short-circuits the relay read and wraps the event in the app NDK handle', async () => {
		stubService(serviceAnswer({ event: indexedCollection('featured_products') }))

		const event = await fetchCollectionById('featured_products')

		expect(event).not.toBeNull()
		expect(event?.kind).toBe(30405)
		expect(event?.tags).toContainEqual(['d', 'featured_products'])
		expect(serviceCalls).toHaveLength(1)
		expect(serviceCalls[0].url).toBe('/api/resolve')
		expect(serviceCalls[0].body).toEqual({ collection: { d: 'featured_products' } })
		// No relay read at all: neither the #d filter, an naddr, nor an event-id lookup.
		expect(dTagLookups).toEqual([])
		expect(naddrLookups).toEqual([])
		expect(eventIdLookups).toEqual([])
	})

	test('absent is definitive: null with no #d lookup', async () => {
		stubService(serviceAnswer({ status: 'absent', event: undefined }))

		expect(await fetchCollectionById('featured_products')).toBeNull()
		expect(serviceCalls).toHaveLength(1)
		expect(dTagLookups).toEqual([])
		expect(naddrLookups).toEqual([])
	})

	test('an ambiguous d tag falls back to the #d read and never guesses a candidate', async () => {
		stubService(
			serviceAnswer({
				status: 'unknown',
				event: undefined,
				ambiguous: true,
				candidates: [`30405:${PUBKEY}:featured_products`, `30405:${'c'.repeat(64)}:featured_products`],
			}),
		)

		const event = await fetchCollectionById('featured_products')

		// Today's relay read decided it; none of the candidate coordinates was dialled.
		expect(event?.pubkey).toBe(PUBKEY)
		expect(dTagLookups).toEqual(['featured_products'])
		expect(naddrLookups).toEqual([])
		expect(eventIdLookups).toEqual([])
	})

	test('not_indexed and a transport failure both fall back to the #d read', async () => {
		stubService(serviceAnswer({ status: 'not_indexed', coordinate: null, event: undefined }))
		expect((await fetchCollectionById('featured_products'))?.pubkey).toBe(PUBKEY)
		expect(dTagLookups).toEqual(['featured_products'])

		dTagLookups.length = 0
		globalThis.fetch = (async () => {
			throw new TypeError('fetch failed')
		}) as unknown as typeof fetch
		expect((await fetchCollectionById('featured_products'))?.pubkey).toBe(PUBKEY)
		expect(dTagLookups).toEqual(['featured_products'])
	})

	test('a found event for another d tag is not returned; the relay read decides', async () => {
		stubService(serviceAnswer({ event: indexedCollection('something-else') }))

		const event = await fetchCollectionById('featured_products')

		expect(event?.tags).toContainEqual(['d', 'featured_products'])
		expect(dTagLookups).toEqual(['featured_products'])
	})

	test('with no NDK handle the found event is not wrapped; the relay read decides', async () => {
		appNdk = null
		stubService(serviceAnswer({ event: indexedCollection('featured_products') }))

		const event = await fetchCollectionById('featured_products')

		expect(event?.pubkey).toBe(PUBKEY)
		expect(dTagLookups).toEqual(['featured_products'])
	})

	test('coordinates and 64-hex event ids never consult the service', async () => {
		stubService(serviceAnswer({ event: indexedCollection('featured_products') }))

		await fetchCollectionById(`30405:${PUBKEY}:featured_products`)
		await fetchCollectionById(EVENT_ID)

		expect(serviceCalls).toEqual([])
		expect(naddrLookups).toHaveLength(1)
		expect(eventIdLookups).toEqual([EVENT_ID])
	})
})
