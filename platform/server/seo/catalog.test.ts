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
		deadlines: { categoryMs: 200, sitemapMs: 200 },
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

	test('a category lists in-stock listings only, newest first, capped at 50', async () => {
		const many = Array.from({ length: 60 }, (_, i) => product(`n${i}`))
		const out = product('out', [['stock', '0']])
		const pre = product('pre', [
			['stock', '0'],
			['visibility', 'pre-order'],
		])
		const art = product('art', [['t', 'Art']])
		const { fetchEvents, calls } = fakeRelays({ [APP_RELAY]: [...many, out, pre, art] })
		const catalog = createSeoCatalog(deps(fetchEvents))
		const items = (await catalog.categoryListings('bitcoin'))!
		expect(items).toHaveLength(50)
		expect(items[0]!.title).toBe('Item pre')
		expect(items.some((i) => i.title === 'Item out')).toBe(false)
		expect(items.some((i) => i.title === 'Item art')).toBe(false)
		expect(items[1]!.priceText).toBe('1,000 sats')
		// One #t scan per relay: the app relay and the public relays.
		const scans = calls.filter((c) => c.filter.kinds?.includes(30402))
		expect(scans.map((c) => c.url).sort()).toEqual([APP_RELAY, ...PUBLIC].sort())
		expect(scans.every((c) => c.filter['#t']?.[0] === 'Bitcoin')).toBe(true)
	})

	test('an unknown category reads no relay', async () => {
		const { fetchEvents, calls } = fakeRelays({})
		const catalog = createSeoCatalog(deps(fetchEvents))
		expect(await catalog.categoryListings('not-a-category')).toBeNull()
		expect(calls).toHaveLength(0)
	})
})

describe('seo catalog: deadlines, caches and single flight', () => {
	test('a relay that never answers is cut off at the deadline; the others still count', async () => {
		const { fetchEvents } = fakeRelays({ [PUBLIC[0]!]: [product('from-public')] }, { hang: [APP_RELAY, PUBLIC[1]!] })
		const catalog = createSeoCatalog(deps(fetchEvents))
		const started = Date.now()
		const items = await catalog.categoryListings('bitcoin')
		expect(Date.now() - started).toBeLessThan(1_000)
		expect(items!.map((i) => i.title)).toEqual(['Item from-public'])
	})

	test('when no relay answers, the category is null (page without a list) and the sitemap is empty', async () => {
		const { fetchEvents } = fakeRelays({}, { hang: [APP_RELAY, ...PUBLIC] })
		const catalog = createSeoCatalog(deps(fetchEvents))
		expect(await catalog.categoryListings('bitcoin')).toBeNull()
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

		// An empty category is a miss, and a miss is cached too.
		expect(await catalog.categoryListings('art')).toEqual([])
		const afterOne = calls.length
		expect(await catalog.categoryListings('art')).toEqual([])
		expect(calls.length).toBe(afterOne)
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
