import { describe, expect, test } from 'bun:test'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import type { Filter } from 'nostr-tools'
import { productAddress, productPath } from '@sdk/commerce/products/productUrls'
import { createSeoCatalog, type CatalogDeps, type FetchEvents } from './catalog'
import type { RelayEvent } from '../ogMeta'

const APP_RELAY = 'ws://app.relay'
const PUBLIC = ['wss://public-a.relay', 'wss://public-b.relay']
const seller = generateSecretKey()
const sellerPk = getPublicKey(seller)
const admin = generateSecretKey()
const adminPk = getPublicKey(admin)
const stranger = generateSecretKey()

let clock = 1_700_000_000
function product(d: string, extra: string[][] = [], key = seller, createdAt = clock++): RelayEvent {
	return finalizeEvent(
		{
			kind: 30402,
			created_at: createdAt,
			content: `About ${d}`,
			// `extra` replaces a default tag of the same name.
			tags: [
				...[
					['d', d],
					['title', `Item ${d}`],
					['price', '1000', 'SATS'],
					['t', 'Bitcoin'],
					['stock', '3'],
				].filter((t) => !extra.some((e) => e[0] === t[0])),
				...extra,
			],
		},
		key,
	) as unknown as RelayEvent
}

function testLabel(address: string, key = admin): RelayEvent {
	return finalizeEvent(
		{
			kind: 1985,
			created_at: clock++,
			content: '',
			tags: [
				['L', 'com.plebeian.market'],
				['l', 'test', 'com.plebeian.market'],
				['a', address],
			],
		},
		key,
	) as unknown as RelayEvent
}

/** A NIP-09 request deleting a listing by its coordinate. */
function addressDeletion(address: string, key = seller, createdAt = clock++): RelayEvent {
	return finalizeEvent({ kind: 5, created_at: createdAt, content: '', tags: [['a', address]] }, key) as unknown as RelayEvent
}

function deletion(labelId: string, key = admin): RelayEvent {
	return finalizeEvent({ kind: 5, created_at: clock++, content: '', tags: [['e', labelId]] }, key) as unknown as RelayEvent
}

/** A listing with a broken signature, through JSON as from a relay (nostr-tools caches a verified mark on objects it signed). */
function forgedEvent(): RelayEvent {
	return { ...JSON.parse(JSON.stringify(product('forged'))), sig: '0'.repeat(128) } as RelayEvent
}

/** A fake relay set: products per relay, plus labels and deletions on the app relay. */
function fakeRelays(byRelay: Record<string, RelayEvent[]>, opts: { hang?: string[]; fail?: string[] } = {}) {
	const calls: Array<{ url: string; filter: Filter }> = []
	const fetchEvents: FetchEvents = async (url, filter) => {
		calls.push({ url, filter })
		if (opts.hang?.includes(url)) return new Promise<never>(() => {})
		if (opts.fail?.includes(url)) return null
		const events = byRelay[url] ?? []
		return events.filter((event) => {
			if (!filter.kinds?.includes(event.kind)) return false
			if (filter['#t'] && !event.tags.some((t) => t[0] === 't' && filter['#t']!.includes(t[1]!))) return false
			if (filter['#e'] && !event.tags.some((t) => t[0] === 'e' && filter['#e']!.includes(t[1]!))) return false
			if (filter['#a'] && !event.tags.some((t) => t[0] === 'a' && filter['#a']!.includes(t[1]!))) return false
			if (filter.authors && !filter.authors.includes(event.pubkey)) return false
			return true
		})
	}
	return { fetchEvents, calls }
}

function deps(fetchEvents: FetchEvents, overrides: Partial<CatalogDeps> = {}): CatalogDeps {
	return {
		appRelay: APP_RELAY,
		publicRelays: () => PUBLIC,
		isBlacklisted: () => false,
		isProductBlacklisted: () => false,
		isLabeler: (pubkey) => pubkey === adminPk,
		fetchEvents,
		deadlines: { browseMs: 200, sitemapMs: 200 },
		...overrides,
	}
}

describe('seo catalog: what a visitor would see', () => {
	test('drops NSFW, hidden, blacklisted and test-labeled listings; keeps the newest version', async () => {
		const keep = product('keep')
		const older = product('edited', [], seller, 100)
		const newer = product('edited', [['title', 'Edited later']], seller, 200)
		const nsfw = product('nsfw', [['content-warning', 'nsfw']])
		const hidden = product('hidden', [['visibility', 'hidden']])
		const banned = product('banned')
		const bannedSeller = product('other-seller', [], stranger)
		const tested = product('tested')
		const untested = product('untested')
		const label = testLabel(productAddress(sellerPk, 'tested'))
		const takenBack = testLabel(productAddress(sellerPk, 'untested'))
		const strangerLabel = testLabel(productAddress(sellerPk, 'keep'), stranger)

		const { fetchEvents } = fakeRelays({
			[APP_RELAY]: [keep, older, nsfw, hidden, banned, tested, untested, label, takenBack, deletion(takenBack.id), strangerLabel],
			[PUBLIC[0]!]: [newer, bannedSeller],
		})
		const catalog = createSeoCatalog(
			deps(fetchEvents, {
				isBlacklisted: (pk) => pk === getPublicKey(stranger),
				isProductBlacklisted: (address) => address === productAddress(sellerPk, 'banned'),
			}),
		)
		const listings = await catalog.sitemapListings()
		const titles = listings.map((l) => l.title).sort()
		expect(titles).toEqual(['Edited later', 'Item keep', 'Item untested'])
		expect(listings.find((l) => l.title === 'Item keep')!.path).toBe(productPath({ pubkey: sellerPk, tags: keep.tags }))
	})

	// ogMeta.test.ts stubs `verifyEvent` for the whole bun process, so this
	// only runs when the real one is loaded (e.g. `bun test platform/server/seo`).
	test.skipIf(verifyEvent({ ...forgedEvent() }))('drops listings with a bad signature', async () => {
		const { fetchEvents } = fakeRelays({ [APP_RELAY]: [forgedEvent(), product('signed')] })
		const listings = await createSeoCatalog(deps(fetchEvents)).sitemapListings()
		expect(listings.map((l) => l.title)).toEqual(['Item signed'])
	})

	test('the browse read lists purchasable listings only (in stock or pre-order), newest first, with their signed events', async () => {
		const many = Array.from({ length: 60 }, (_, i) => product(`n${i}`))
		const out = product('out', [['stock', '0']])
		const pre = product('pre', [
			['stock', '0'],
			['visibility', 'pre-order'],
		])
		const art = product('art', [['t', 'Art']])
		const { fetchEvents, calls } = fakeRelays({ [APP_RELAY]: [...many, out, pre, art] })
		const catalog = createSeoCatalog(deps(fetchEvents))
		const items = (await catalog.browseListings())!
		// Every category, as the browse page reads them: the 60, the pre-order and the Art one.
		expect(items).toHaveLength(62)
		expect(items[0]!.title).toBe('Item art')
		expect(items[1]!.title).toBe('Item pre')
		expect(items.some((i) => i.title === 'Item out')).toBe(false)
		expect(items.every((i) => i.purchasable)).toBe(true)
		expect(items[1]!.event.id).toBe(pre.id)
		// One scan per relay, without a category filter: the app relay and the public relays.
		const scans = calls.filter((c) => c.filter.kinds?.includes(30402))
		expect(scans.map((c) => c.url).sort()).toEqual([APP_RELAY, ...PUBLIC].sort())
		expect(scans.every((c) => c.filter['#t'] === undefined && c.filter.limit === 500)).toBe(true)
	})
})

describe('seo catalog: deadlines, caches and single flight', () => {
	test('a relay that never answers is cut off at the deadline; the others still count', async () => {
		const { fetchEvents } = fakeRelays({ [PUBLIC[0]!]: [product('from-public')] }, { hang: [APP_RELAY, PUBLIC[1]!] })
		const catalog = createSeoCatalog(deps(fetchEvents))
		const started = Date.now()
		const items = await catalog.browseListings()
		expect(Date.now() - started).toBeLessThan(1_000)
		expect(items!.map((i) => i.title)).toEqual(['Item from-public'])
	})

	test('when no relay answers, the browse read is null (pages without a list) and the sitemap is empty', async () => {
		const { fetchEvents } = fakeRelays({}, { hang: [APP_RELAY, ...PUBLIC] })
		const catalog = createSeoCatalog(deps(fetchEvents))
		expect(await catalog.browseListings()).toBeNull()
		expect(await catalog.sitemapListings()).toEqual([])
	})

	test('results are cached (misses too) and concurrent builds share one scan', async () => {
		let now = 0
		const { fetchEvents, calls } = fakeRelays({ [APP_RELAY]: [product('cached')] })
		const catalog = createSeoCatalog(deps(fetchEvents, { now: () => now }))
		const [a, b] = await Promise.all([catalog.sitemapListings(), catalog.sitemapListings()])
		expect(a).toBe(b)
		const firstBuild = calls.length
		await catalog.sitemapListings()
		expect(calls.length).toBe(firstBuild)
		now += 16 * 60 * 1000
		await catalog.sitemapListings()
		expect(calls.length).toBeGreaterThan(firstBuild)

		// The browse read is cached for 5 minutes, a miss (no relay answered) included.
		const before = calls.length
		const first = await catalog.browseListings()
		expect(first!.map((l) => l.title)).toEqual(['Item cached'])
		const afterOne = calls.length
		expect(afterOne).toBeGreaterThan(before)
		expect(await catalog.browseListings()).toBe(first)
		expect(calls.length).toBe(afterOne)
		now += 6 * 60 * 1000
		await catalog.browseListings()
		expect(calls.length).toBeGreaterThan(afterOne)

		const { fetchEvents: dead, calls: deadCalls } = fakeRelays({}, { fail: [APP_RELAY, ...PUBLIC] })
		const offline = createSeoCatalog(deps(dead, { now: () => now }))
		expect(await offline.browseListings()).toBeNull()
		const missCalls = deadCalls.length
		expect(await offline.browseListings()).toBeNull()
		expect(deadCalls.length).toBe(missCalls)
	})

	test('only server-configured relays are asked, at most three public ones', async () => {
		const { fetchEvents, calls } = fakeRelays({})
		const many = ['wss://a', 'wss://b', 'wss://c', 'wss://d', 'not-a-relay', APP_RELAY]
		const catalog = createSeoCatalog(deps(fetchEvents, { publicRelays: () => many }))
		await catalog.sitemapListings()
		const urls = new Set(calls.map((c) => c.url))
		expect([...urls].sort()).toEqual([APP_RELAY, 'wss://a', 'wss://b', 'wss://c'].sort())
	})
})

describe('seo catalog: counts what the browser counts (ADR-0048 §6b)', () => {
	test('a listing its author deleted (NIP-09) is gone; a stranger cannot delete it; a later edit survives', async () => {
		const deleted = product('deleted', [], seller, 1_000)
		const strangerDeleted = product('stranger-deleted', [], seller, 1_001)
		const republished = product('republished', [], seller, 3_000)
		const { fetchEvents } = fakeRelays({
			[APP_RELAY]: [deleted, strangerDeleted, republished, addressDeletion(productAddress(sellerPk, 'stranger-deleted'), stranger)],
			// The deletion sits on a public relay only: the browser would see it there too.
			[PUBLIC[1]!]: [addressDeletion(productAddress(sellerPk, 'deleted'), seller, 2_000)],
			[PUBLIC[0]!]: [addressDeletion(productAddress(sellerPk, 'republished'), seller, 2_000)],
		})
		const catalog = createSeoCatalog(deps(fetchEvents))
		const browse = (await catalog.browseListings())!.map((l) => l.address)
		const sitemap = (await catalog.sitemapListings()).map((l) => l.address)
		for (const addresses of [browse, sitemap]) {
			expect(addresses).not.toContain(productAddress(sellerPk, 'deleted'))
			expect(addresses).toContain(productAddress(sellerPk, 'stranger-deleted'))
			expect(addresses).toContain(productAddress(sellerPk, 'republished'))
		}
	})

	test('the browse read asks every public relay the browser reads; the sitemap keeps three', async () => {
		const { fetchEvents, calls } = fakeRelays({})
		const many = ['wss://a', 'wss://b', 'wss://c', 'wss://d', 'wss://e', 'not-a-relay', APP_RELAY]
		await createSeoCatalog(deps(fetchEvents, { publicRelays: () => many })).browseListings()
		const urls = new Set(calls.filter((c) => c.filter.kinds?.includes(30402)).map((c) => c.url))
		expect([...urls].sort()).toEqual([APP_RELAY, 'wss://a', 'wss://b', 'wss://c', 'wss://d', 'wss://e'].sort())
	})

	test('two versions with the same created_at: the lower id wins, as in the event store', async () => {
		const a = product('tie', [['title', 'One']], seller, 5_000)
		const b = product('tie', [['title', 'Two']], seller, 5_000)
		const lower = a.id < b.id ? a : b
		const { fetchEvents } = fakeRelays({ [APP_RELAY]: [a], [PUBLIC[0]!]: [b] })
		const { fetchEvents: reversed } = fakeRelays({ [APP_RELAY]: [b], [PUBLIC[0]!]: [a] })
		for (const fetch of [fetchEvents, reversed]) {
			const listings = (await createSeoCatalog(deps(fetch)).browseListings())!
			expect(listings.map((l) => l.event.id)).toEqual([lower.id])
		}
	})

	test('the 500 cut comes before the visitor filters, as productsQueryOptions(500) reads', async () => {
		const events: RelayEvent[] = []
		for (let i = 0; i < 500; i++) events.push(product(`w${i}`, [], seller, 10_000 + i))
		// The newest is hidden, so the browser's newest 500 hold 499 listed ones; one older listing falls outside.
		events.push(product('hidden-newest', [['visibility', 'hidden']], seller, 20_000))
		const { fetchEvents } = fakeRelays({ [APP_RELAY]: events })
		const listings = (await createSeoCatalog(deps(fetchEvents)).browseListings())!
		expect(listings).toHaveLength(499)
		expect(listings.map((l) => l.address)).not.toContain(productAddress(sellerPk, 'w0'))
	})
})
