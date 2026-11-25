/**
 * Unit tests for the single-relay lookup path in ogMeta.ts.
 *
 * Per the repo test-isolation rules these tests exercise only the
 * non-network paths (input validation, relay-configuration guards, and the
 * connect-timeout race against a fully mocked relay driven by fake timers);
 * real relay round-trips are covered by the e2e suite against the local CI
 * relay. Failure/timeout behavior (null → untouched SPA shell) is covered by
 * the renderProductPageHtml tests in ogTags.test.ts.
 */
import { afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test'
import type { Relay } from 'nostr-tools'

// --- Mock the relay layer so the connect lifecycle can be driven without
// any network: Relay.connect returns a deferred the test settles manually.
// Settling it only AFTER the lookup's connect deadline fired is what proves
// the late-resolving socket gets closed (the socket-leak regression).
const closeMock = mock(() => {})
let resolveConnect: ((relay: unknown) => void) | null = null
let rejectConnect: ((reason: unknown) => void) | null = null
// Concurrency bookkeeping: every Relay.connect call is counted and its
// deferred is recorded so tests can drive N concurrent lookups and assert
// how many actually reached the relay (the concurrency-cap regression).
let connectCount = 0
const connectUrls: string[] = []
const connectDeferreds: Array<{ resolve: (relay: unknown) => void; reject: (reason: unknown) => void }> = []
// Relay-read containment bookkeeping: the latest subscribe opts are captured
// so a test can drive `onevent`/`oneose` and assert a wrong-kind / wrong-id
// event is discarded (the untrusted-relay-data trust-boundary regression).
let lastSubscribeOpts: { onevent?: (e: unknown) => void; oneose?: () => void } | null = null

const fakeRelayConnect = (url: string) => {
	connectCount++
	connectUrls.push(url)
	return new Promise((resolve, reject) => {
		const deferred = { resolve, reject }
		connectDeferreds.push(deferred)
		resolveConnect = resolve
		rejectConnect = reject
	})
}

import { getProductOgMeta, ogMetaTestUtils, pickFallbackRelays } from '@platform/server/ogMeta'
import { productCode } from '@sdk/commerce/products/productUrls'

/** Drain the microtask queue so promise chains (race settlement, late-close handlers) complete. */
const flushMicrotasks = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve()
}

beforeEach(() => {
	// The mock's verifyEvent is a tautology; it is scoped to this file through
	// the module's seam, not a process-wide mock.module.
	ogMetaTestUtils.setRelayIo({ connect: fakeRelayConnect as (url: string) => Promise<Relay>, verifyEvent: () => true })
	// The provider defaults to local, and even when a developer's shell enables
	// it, the service call is stubbed so no test touches the network (ADR-0005).
	delete process.env.BROWSE_SEARCH_PROVIDER
	delete process.env.BROWSE_SEARCH_UPSTREAM_URL
	ogMetaTestUtils.setResolveFetch(async () => new Response('{}', { status: 503 }))
})

afterEach(() => {
	ogMetaTestUtils.reset()
	jest.useRealTimers()
	closeMock.mockClear()
	resolveConnect = null
	rejectConnect = null
	connectCount = 0
	connectUrls.length = 0
	connectDeferreds.length = 0
	lastSubscribeOpts = null
	delete process.env.BROWSE_SEARCH_PROVIDER
	delete process.env.BROWSE_SEARCH_UPSTREAM_URL
})

describe('getProductOgMeta', () => {
	test('returns null for ids that are not 64-hex event ids (no relay IO)', async () => {
		expect(await getProductOgMeta('wss://relay.example.com', 'not-an-id')).toBeNull()
		expect(await getProductOgMeta('wss://relay.example.com', '')).toBeNull()
		expect(await getProductOgMeta('wss://relay.example.com', 'z'.repeat(64))).toBeNull()
		expect(await getProductOgMeta('wss://relay.example.com', 'a'.repeat(63))).toBeNull()
		expect(await getProductOgMeta('wss://relay.example.com', 'a'.repeat(65))).toBeNull()
	})

	test('accepts uppercase hex ids by normalizing to lowercase', async () => {
		// Uppercase hex is a valid event id once lowercased; no relay is
		// configured so the lookup still stops before any network IO.
		expect(await getProductOgMeta(undefined, 'B'.repeat(64))).toBeNull()
	})

	test('returns null before any relay IO when no relay is configured', async () => {
		expect(await getProductOgMeta(undefined, 'a'.repeat(64))).toBeNull()
		expect(await getProductOgMeta(undefined, 'c'.repeat(64))).toBeNull()
		expect(await getProductOgMeta('', 'd'.repeat(64))).toBeNull()
		expect(await getProductOgMeta('   ', 'e'.repeat(64))).toBeNull()
	})
})

describe('connect-timeout race (socket-leak regression)', () => {
	// The lookup budget (OG_FETCH_TIMEOUT_MS) is 2.5s; advancing well past it
	// fires the connect deadline while the mocked Relay.connect is pending.
	const PAST_DEADLINE_MS = 10_000

	// Unique 64-hex product ids per test: completed lookups (including null
	// results) are cached by id.
	const TIMEOUT_ID = 'f'.repeat(64)
	const LATE_REJECT_ID = 'e'.repeat(64)
	const CONNECT_WINS_ID = 'd'.repeat(64)

	// Capture (and silence) the best-effort failure log so tests can assert
	// which terminal failure fired — same pattern as external.test.ts.
	let originalWarn: typeof console.warn
	const warns: string[] = []

	beforeEach(() => {
		originalWarn = console.warn
		console.warn = (...args: unknown[]) => {
			warns.push(args.map(String).join(' '))
		}
	})
	afterEach(() => {
		console.warn = originalWarn
		warns.length = 0
	})

	test('closes a late-resolving connect after the connect timeout (no socket leak)', async () => {
		jest.useFakeTimers()

		const lookup = getProductOgMeta('wss://relay.example.com', TIMEOUT_ID)

		// The connect deadline passes while Relay.connect is still pending.
		jest.advanceTimersByTime(PAST_DEADLINE_MS)
		expect(await lookup).toBeNull() // graceful degradation

		// The terminal failure is still the connect timeout, with its log.
		expect(warns.join('\n')).toContain('og: relay connect timeout')

		// The losing connect now resolves with an OPEN relay. The lookup
		// already returned null — `relay` was null when the cleanup ran, so
		// nothing else will ever close this socket. The fix must close it.
		const lateRelay = { close: closeMock } as unknown as Relay
		resolveConnect!(lateRelay)
		await flushMicrotasks()

		expect(closeMock).toHaveBeenCalledTimes(1)
	})

	test('stays quiet when the late connect rejects instead of resolving', async () => {
		jest.useFakeTimers()

		const lookup = getProductOgMeta('wss://relay.example.com', LATE_REJECT_ID)
		jest.advanceTimersByTime(PAST_DEADLINE_MS)
		expect(await lookup).toBeNull()

		// The connect ultimately fails: there is no socket to close, and the
		// late rejection must not surface as an unhandled rejection.
		rejectConnect!(new Error('connect failed'))
		await flushMicrotasks()

		expect(closeMock).not.toHaveBeenCalled()
	})

	test('connect wins: relay stays open for the REQ, closes once on settle, connect timer cleared', async () => {
		jest.useFakeTimers()

		// The mock subscribe never settles, so the lookup ends via the request
		// deadline — exercising the normal single-close cleanup path.
		const lookup = getProductOgMeta('wss://relay.example.com', CONNECT_WINS_ID)
		const relay = { close: closeMock, subscribe: () => ({ close: () => {} }) } as unknown as Relay

		resolveConnect!(relay)
		await flushMicrotasks()

		// Connect won: the relay is in use by the REQ and must stay open, and
		// the connect deadline timer must already be cleared so it does not
		// stay pending through the request phase — only the request deadline
		// remains armed.
		expect(closeMock).not.toHaveBeenCalled()
		expect(jest.getTimerCount()).toBe(1)

		jest.advanceTimersByTime(PAST_DEADLINE_MS)
		expect(await lookup).toBeNull()
		expect(warns.join('\n')).toContain('og: relay request timeout')

		// The in-use relay is closed exactly once by the normal cleanup, and
		// no fake timer is left pending afterwards.
		expect(closeMock).toHaveBeenCalledTimes(1)
		expect(jest.getTimerCount()).toBe(0)
	})
})

describe('concurrency cap + same-ID coalescing (aggregate work bound)', () => {
	// The process-wide cap (OG_MAX_CONCURRENT_LOOKUPS) is 4. Firing 5
	// concurrent distinct-id lookups must reach the relay at most 4 times;
	// the saturated 5th must fall back to the plain shell (null) immediately
	// instead of queueing unbounded server-side work.
	const PAST_DEADLINE_MS = 10_000

	// Fresh hex ids not used by any other test in this file (the module-level
	// cache persists across tests, so reusing an id would short-circuit on
	// cache and never reach the relay).
	const CAP_IDS = ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64), '4'.repeat(64), '5'.repeat(64)]
	const COALESCE_ID = '6'.repeat(64)

	test('caps concurrent distinct-id lookups and falls back to plain shell when saturated', async () => {
		jest.useFakeTimers()

		const lookups = CAP_IDS.map((id) => getProductOgMeta('wss://relay.example.com', id))

		// Only the cap (4) lookups reach the relay; the 5th is saturated.
		expect(connectCount).toBe(4)

		// The saturated lookup resolves immediately to null (plain-shell
		// fallback) — it must not wait for a slot or open a relay query.
		await expect(lookups[4]).resolves.toBeNull()

		// Complete the 4 in-flight lookups: resolve their connects, then let
		// the request deadline fire (the mock subscribe never settles).
		for (let i = 0; i < 4; i++) {
			connectDeferreds[i].resolve({ close: closeMock, subscribe: () => ({ close: () => {} }) })
		}
		await flushMicrotasks()
		jest.advanceTimersByTime(PAST_DEADLINE_MS)

		for (let i = 0; i < 4; i++) {
			await expect(lookups[i]).resolves.toBeNull()
		}

		// After completion the cap is released: a fresh lookup reaches the relay.
		expect(connectCount).toBe(4)
		const fresh = getProductOgMeta('wss://relay.example.com', '7'.repeat(64))
		expect(connectCount).toBe(5)
		connectDeferreds[4].resolve({ close: closeMock, subscribe: () => ({ close: () => {} }) })
		await flushMicrotasks()
		jest.advanceTimersByTime(PAST_DEADLINE_MS)
		await expect(fresh).resolves.toBeNull()
	})

	test('coalesces concurrent lookups for the same id onto a single relay query', async () => {
		jest.useFakeTimers()

		const p1 = getProductOgMeta('wss://relay.example.com', COALESCE_ID)
		const p2 = getProductOgMeta('wss://relay.example.com', COALESCE_ID)

		// Two concurrent same-id lookups share one relay query.
		expect(connectCount).toBe(1)

		// Both resolve to the same result once the shared query completes.
		connectDeferreds[0].resolve({ close: closeMock, subscribe: () => ({ close: () => {} }) })
		await flushMicrotasks()
		jest.advanceTimersByTime(PAST_DEADLINE_MS)

		await expect(p1).resolves.toBeNull()
		await expect(p2).resolves.toBeNull()
	})
})

describe('relay-read containment (untrusted relay data)', () => {
	// Per the module contract, a product lookup must only accept the exact
	// event it asked for. A misbehaving/compromised relay answering the REQ
	// with a *different* valid-signed event — another product's event, or a
	// wrong-kind note — must be discarded, not rendered as this product's og
	// tags. The mock's verifyEvent is a tautology (always true), so this test
	// isolates the kind/id containment which must hold independent of
	// signature verification.
	const PRODUCT_KIND = 30_402

	// Build a relay whose subscribe captures the opts so the test can drive
	// `onevent` with a crafted verified-looking event.
	function capturingRelay() {
		return {
			close: closeMock,
			subscribe: (_filters: unknown, opts: { onevent?: (e: unknown) => void; oneose?: () => void }) => {
				lastSubscribeOpts = opts
				return { close: () => {} }
			},
		} as unknown as Relay
	}

	// Resolve the connect for the first pending lookup, then drive onevent.
	// The subscribe callback runs on a microtask after the connect resolves,
	// so flush before emitting.
	async function connectAndEmit(event: unknown) {
		connectDeferreds[0].resolve(capturingRelay())
		await flushMicrotasks()
		lastSubscribeOpts?.onevent?.(event)
	}

	const WRONG_KIND_ID = 'b'.repeat(64)
	const WRONG_ID_ID = 'a'.repeat(64)
	const GOOD_ID = '9'.repeat(64)

	// Capture the best-effort failure log so tests can assert WHICH terminal
	// path settled the lookup (deadline vs. accepted event).
	function captureWarn() {
		const originalWarn = console.warn
		const warns: string[] = []
		console.warn = (...args: unknown[]) => {
			warns.push(args.map(String).join(' '))
		}
		return { warns, restore: () => (console.warn = originalWarn) }
	}

	test('discards a valid-signed event whose kind is not a product (no meta leak)', async () => {
		jest.useFakeTimers()
		const { warns, restore } = captureWarn()

		const lookup = getProductOgMeta('wss://relay.example.com', WRONG_KIND_ID)
		// A kind-1 note with a matching id would render if kind were unchecked.
		await connectAndEmit({ id: WRONG_KIND_ID, kind: 1, content: 'spam' })
		await flushMicrotasks()

		// The wrong-kind event must NOT settle the lookup: it is discarded, so
		// the request deadline is what resolves it (proven by the timeout log).
		jest.advanceTimersByTime(10_000)
		await expect(lookup).resolves.toBeNull()
		restore()
		expect(warns.join('\n')).toContain('og: relay request timeout')
	})

	test('discards a valid-signed event whose id does not match the requested product', async () => {
		jest.useFakeTimers()
		const { warns, restore } = captureWarn()

		const lookup = getProductOgMeta('wss://relay.example.com', WRONG_ID_ID)
		// A product-kind event with a different id would render as this
		// product's meta if id were unchecked.
		await connectAndEmit({ id: 'c'.repeat(64), kind: PRODUCT_KIND, content: 'other product' })
		await flushMicrotasks()

		jest.advanceTimersByTime(10_000)
		await expect(lookup).resolves.toBeNull()
		restore()
		expect(warns.join('\n')).toContain('og: relay request timeout')
	})

	test('accepts a product-kind event whose id matches the requested product', async () => {
		jest.useFakeTimers()
		const { warns, restore } = captureWarn()

		const lookup = getProductOgMeta('wss://relay.example.com', GOOD_ID)
		// A matching product event settles the lookup (verifyEvent mock returns
		// true, so it proceeds to buildOgProductMeta).
		await connectAndEmit({ id: GOOD_ID, kind: PRODUCT_KIND, content: '{}', tags: [], pubkey: 'e'.repeat(64), created_at: 1 })
		await flushMicrotasks()

		jest.advanceTimersByTime(10_000)
		const meta = await lookup
		restore()

		// The event settled the lookup: no request-timeout log fired, and the
		// relay was closed exactly once by the normal cleanup. The accepted
		// event produced product meta (title derived from the bare event).
		expect(warns.join('\n')).not.toContain('og: relay request timeout')
		expect(closeMock).toHaveBeenCalledTimes(1)
		expect(meta).not.toBeNull()
	})
})

describe('ADR-0047 clean product paths', () => {
	const PRODUCT_KIND = 30_402
	const SELLER = 'd'.repeat(64)

	function listingEvent(d: string, title: string, t: string, id: string) {
		return {
			id,
			kind: PRODUCT_KIND,
			pubkey: SELLER,
			created_at: 1,
			content: 'desc',
			tags: [
				['d', d],
				['title', title],
				['t', t],
			],
		}
	}

	// A relay that records each REQ filter and answers it from `answer`.
	function scriptedRelay(answer: (filter: Record<string, unknown>) => unknown[]) {
		const filters: Array<Record<string, unknown>> = []
		const relay = {
			close: closeMock,
			subscribe: (subFilters: Array<Record<string, unknown>>, opts: { onevent?: (e: unknown) => void; oneose?: () => void }) => {
				filters.push(subFilters[0])
				queueMicrotask(() => {
					for (const event of answer(subFilters[0])) opts.onevent?.(event)
					opts.oneose?.()
				})
				return { close: () => {} }
			},
		} as unknown as Relay
		return { relay, filters }
	}

	test('category pages and unknown shapes do no relay work', async () => {
		expect(await getProductOgMeta('wss://relay.example.com', 'bitcoin')).toBeNull()
		expect(await getProductOgMeta('wss://relay.example.com', 'bitcoin/no-code-here')).toBeNull()
		expect(connectCount).toBe(0)
	})

	test('finds a listing by its code with a category scan and reports its canonical path and address', async () => {
		const { productCode, productPath } = await import('@sdk/commerce/products/productUrls')
		const wanted = listingEvent('miner-og', 'Bitcoin Miner', 'Bitcoin', '1'.repeat(64))
		const code = productCode(SELLER, 'miner-og')
		const { relay, filters } = scriptedRelay((filter) =>
			filter['#t'] ? [listingEvent('other-og', 'Other', 'Bitcoin', '2'.repeat(64)), wanted] : [],
		)

		// A stale title slug in the URL still resolves: lookup is by code.
		const lookup = getProductOgMeta('wss://relay.example.com', `bitcoin/old-name-${code}`)
		connectDeferreds[0].resolve(relay)
		const meta = await lookup

		// ADR-0048: after the hit, one more REQ on the same connection: the seller's kind 0.
		expect(filters).toEqual([
			{ kinds: [PRODUCT_KIND], '#t': ['Bitcoin'], limit: 500 },
			{ kinds: [0], authors: [SELLER], limit: 1 },
		])
		expect(meta?.canonicalPath).toBe(productPath(wanted))
		expect(meta?.canonicalPath).toBe(`/products/bitcoin/bitcoin-miner-${code}`)
		expect(meta?.address).toBe(`30402:${SELLER}:miner-og`)
	})

	test('falls back to a broad scan when the listing moved category', async () => {
		const { productCode } = await import('@sdk/commerce/products/productUrls')
		const moved = listingEvent('moved-og', 'Painting', 'Art', '3'.repeat(64))
		const { relay, filters } = scriptedRelay((filter) => (filter['#t'] ? [] : [moved]))

		const lookup = getProductOgMeta('wss://relay.example.com', `bitcoin/painting-${productCode(SELLER, 'moved-og')}`)
		connectDeferreds[0].resolve(relay)
		const meta = await lookup

		const productFilters = filters.filter((filter) => (filter.kinds as number[]).includes(PRODUCT_KIND))
		expect(productFilters.map((filter) => Boolean(filter['#t']))).toEqual([true, false])
		expect(meta?.canonicalPath).toStartWith('/products/art/painting-')
	})

	test("ADR-0048: the seller's kind 0 from the app relay rides along with the meta", async () => {
		const { productCode } = await import('@sdk/commerce/products/productUrls')
		const wanted = listingEvent('profiled-og', 'Seed Signer', 'Bitcoin', '5'.repeat(64))
		const profile = {
			id: '6'.repeat(64),
			kind: 0,
			pubkey: SELLER,
			created_at: 2,
			sig: 'f'.repeat(128),
			content: '{"name":"Satoshi"}',
			tags: [],
		}
		const someoneElse = { ...profile, id: '7'.repeat(64), pubkey: 'a'.repeat(64), created_at: 9 }
		const { relay } = scriptedRelay((filter) => ((filter.kinds as number[]).includes(0) ? [someoneElse, profile] : [wanted]))

		const lookup = getProductOgMeta('wss://relay.example.com', `bitcoin/seed-signer-${productCode(SELLER, 'profiled-og')}`)
		connectDeferreds[0].resolve(relay)
		const meta = await lookup

		expect((meta?.sourceEvent as { id?: string } | undefined)?.id).toBe(wanted.id)
		expect(meta?.sellerProfileEvent).toEqual(profile)
	})

	test('ADR-0048: a relay that never answers the profile REQ still gives the product, without a profile', async () => {
		const { productCode } = await import('@sdk/commerce/products/productUrls')
		const wanted = listingEvent('silent-og', 'Cold Card', 'Bitcoin', '8'.repeat(64))
		const filters: Array<Record<string, unknown>> = []
		const relay = {
			close: closeMock,
			subscribe: (subFilters: Array<Record<string, unknown>>, opts: { onevent?: (e: unknown) => void; oneose?: () => void }) => {
				filters.push(subFilters[0])
				// Products are answered; the kind 0 REQ is left hanging.
				if ((subFilters[0].kinds as number[]).includes(PRODUCT_KIND))
					queueMicrotask(() => {
						opts.onevent?.(wanted)
						opts.oneose?.()
					})
				return { close: () => {} }
			},
		} as unknown as Relay

		const started = Date.now()
		const lookup = getProductOgMeta('wss://relay.example.com', `bitcoin/cold-card-${productCode(SELLER, 'silent-og')}`)
		connectDeferreds[0].resolve(relay)
		const meta = await lookup

		expect((meta?.sourceEvent as { id?: string } | undefined)?.id).toBe(wanted.id)
		expect(meta?.sellerProfileEvent).toBeUndefined()
		expect(Date.now() - started).toBeLessThan(1_000)
	})

	test('a legacy event id lookup also carries the clean canonical path', async () => {
		const id = '4a'.repeat(32)
		const event = listingEvent('legacy-og', 'Old Link', 'Bitcoin', id)
		const { relay } = scriptedRelay(() => [event])

		const lookup = getProductOgMeta('wss://relay.example.com', id)
		connectDeferreds[0].resolve(relay)
		const meta = await lookup

		expect(meta?.canonicalPath).toStartWith('/products/bitcoin/old-link-')
	})
})

describe('public relay fallback (listing not on the app relay)', () => {
	const PRODUCT_KIND = 30_402
	const SELLER = 'e'.repeat(64)
	const APP = 'wss://app.example.com'
	const PUBLIC = ['wss://one.example.com', 'wss://two.example.com']

	function listing(d: string, id: string) {
		return {
			id,
			kind: PRODUCT_KIND,
			pubkey: SELLER,
			created_at: 1,
			content: 'desc',
			tags: [
				['d', d],
				['title', 'MeshMate One'],
				['t', 'Bitcoin'],
			],
		}
	}

	function relayAnswering(answer: (filter: Record<string, unknown>) => unknown[]) {
		const filters: Array<Record<string, unknown>> = []
		const relay = {
			close: closeMock,
			subscribe: (subFilters: Array<Record<string, unknown>>, opts: { onevent?: (e: unknown) => void; oneose?: () => void }) => {
				filters.push(subFilters[0])
				queueMicrotask(() => {
					for (const event of answer(subFilters[0])) opts.onevent?.(event)
					opts.oneose?.()
				})
				return { close: () => {} }
			},
		} as unknown as Relay
		return { relay, filters }
	}

	/** Resolve the n-th connect once the lookup has asked for it. */
	async function connectNth(n: number, relay: Relay) {
		for (let i = 0; i < 50 && connectDeferreds.length <= n; i++) await flushMicrotasks()
		connectDeferreds[n].resolve(relay)
	}

	test('picks distinct ws relays other than the app relay, at most three', () => {
		expect(
			pickFallbackRelays('wss://app.example.com/', [
				'wss://app.example.com',
				'https://not-a-relay.example.com',
				'wss://a.example.com',
				'wss://A.example.com/',
				'wss://b.example.com',
				'wss://c.example.com',
				'wss://d.example.com',
			]),
		).toEqual(['wss://a.example.com', 'wss://b.example.com', 'wss://c.example.com'])
	})

	test('an old event-id link is found on a public relay when the app relay misses', async () => {
		const id = '5b'.repeat(32)
		const event = listing('meshmate', id)
		const lookup = getProductOgMeta(APP, id, PUBLIC)
		await connectNth(0, relayAnswering(() => []).relay)
		await connectNth(1, relayAnswering(() => []).relay)
		await connectNth(2, relayAnswering(() => [event]).relay)
		const meta = await lookup

		expect(connectUrls).toEqual([APP, ...PUBLIC])
		expect(meta?.title).toBe('MeshMate One')
		expect(meta?.canonicalPath).toStartWith('/products/bitcoin/meshmate-one-')
	})

	test('a clean URL is found on a public relay with a category scan only', async () => {
		const { productCode } = await import('@sdk/commerce/products/productUrls')
		const event = listing('meshmate-clean', '6c'.repeat(32))
		const app = relayAnswering(() => [])
		const pub = relayAnswering((filter) => (filter['#t'] ? [event] : []))
		const lookup = getProductOgMeta(APP, `bitcoin/meshmate-one-${productCode(SELLER, 'meshmate-clean')}`, PUBLIC.slice(0, 1))
		await connectNth(0, app.relay)
		await connectNth(1, pub.relay)
		const meta = await lookup

		expect(app.filters.map((filter) => Boolean(filter['#t']))).toEqual([true, false])
		expect(pub.filters).toEqual([{ kinds: [PRODUCT_KIND], '#t': ['Bitcoin'], limit: 500 }])
		expect(meta?.address).toBe(`30402:${SELLER}:meshmate-clean`)
	})

	test('a hit on the app relay asks no public relay', async () => {
		const id = '7d'.repeat(32)
		const lookup = getProductOgMeta(APP, id, PUBLIC)
		await connectNth(0, relayAnswering(() => [listing('on-app', id)]).relay)
		const meta = await lookup

		expect(meta?.title).toBe('MeshMate One')
		expect(connectUrls).toEqual([APP])
	})

	test('a listing on no relay still falls back to the plain shell', async () => {
		const id = '8e'.repeat(32)
		const lookup = getProductOgMeta(APP, id, PUBLIC)
		for (let n = 0; n < 3; n++) await connectNth(n, relayAnswering(() => []).relay)
		expect(await lookup).toBeNull()
		expect(connectUrls).toEqual([APP, ...PUBLIC])
	})
})

describe('ADR-0054: the resolve service answers a code before the relays', () => {
	const PRODUCT_KIND = 30_402
	const SELLER = 'f'.repeat(64)
	const APP = 'wss://relay.example.com'
	const UPSTREAM = 'http://127.0.0.1:7711'

	function enableResolve(): void {
		process.env.BROWSE_SEARCH_PROVIDER = 'rabbithole'
		process.env.BROWSE_SEARCH_UPSTREAM_URL = UPSTREAM
	}

	function listing(d: string, title: string, id: string) {
		return {
			id,
			kind: PRODUCT_KIND,
			pubkey: SELLER,
			created_at: 1,
			content: 'desc',
			sig: 'f'.repeat(128),
			tags: [
				['d', d],
				['title', title],
				['t', 'Bitcoin'],
			],
		}
	}

	/** A relay that answers every product REQ with `events` and the profile REQ with none. */
	function relayServing(events: unknown[]) {
		return {
			close: closeMock,
			subscribe: (filters: Array<Record<string, unknown>>, opts: { onevent?: (e: unknown) => void; oneose?: () => void }) => {
				queueMicrotask(() => {
					if (!(filters[0].kinds as number[]).includes(0)) for (const event of events) opts.onevent?.(event)
					opts.oneose?.()
				})
				return { close: () => {} }
			},
		} as unknown as Relay
	}

	function notIndexed(): Response {
		return Response.json({
			status: 'not_indexed',
			coordinate: null,
			relaysQueried: [],
			relaysAnswered: [],
			relaysFailed: [],
			elapsedMs: 1,
		})
	}

	test('a found answer builds the meta and never dials a relay', async () => {
		const wanted = listing('svc-found', 'Indexed Miner', '1'.repeat(64))
		const code = productCode(SELLER, 'svc-found')
		enableResolve()

		const requests: Array<{ url: string; body: unknown }> = []
		ogMetaTestUtils.setResolveFetch(async (url, init) => {
			requests.push({ url, body: init?.body ? JSON.parse(init.body as string) : null })
			return Response.json({
				status: 'found',
				coordinate: `30402:${SELLER}:svc-found`,
				event: wanted,
				source: 'wss://relay.nostr.net',
				relaysQueried: ['wss://relay.nostr.net'],
				relaysAnswered: ['wss://relay.nostr.net'],
				relaysFailed: [],
				elapsedMs: 12,
			})
		})

		const meta = await getProductOgMeta(APP, `bitcoin/old-title-${code}`)

		expect(requests).toEqual([
			{ url: `${UPSTREAM}/resolve`, body: { code, categorySlug: 'bitcoin', titleSlug: 'old-title' } },
		])
		expect(connectCount).toBe(0)
		expect(meta?.title).toBe('Indexed Miner')
		expect(meta?.address).toBe(`30402:${SELLER}:svc-found`)
		// The event too, for the server's render of the page.
		expect((meta?.sourceEvent as { id?: string } | undefined)?.id).toBe(wanted.id)
	})

	test('not_indexed falls through to the existing relay lookup', async () => {
		const wanted = listing('svc-fall', 'Relay Miner', '2'.repeat(64))
		enableResolve()
		let resolveCalls = 0
		ogMetaTestUtils.setResolveFetch(async () => {
			resolveCalls++
			return notIndexed()
		})

		const lookup = getProductOgMeta(APP, `bitcoin/fall-${productCode(SELLER, 'svc-fall')}`)
		await flushMicrotasks()
		connectDeferreds[0].resolve(relayServing([wanted]))
		const meta = await lookup

		expect(resolveCalls).toBe(1)
		expect(connectCount).toBe(1)
		expect(meta?.title).toBe('Relay Miner')
		expect(meta?.address).toBe(`30402:${SELLER}:svc-fall`)
	})

	test('an absent verdict also falls through (the index can only narrow, not prove)', async () => {
		const wanted = listing('svc-absent', 'Scan Miner', '3'.repeat(64))
		enableResolve()
		ogMetaTestUtils.setResolveFetch(async () =>
			Response.json({
				status: 'absent',
				coordinate: `30402:${SELLER}:svc-absent`,
				relaysQueried: ['wss://relay.nostr.net'],
				relaysAnswered: ['wss://relay.nostr.net'],
				relaysFailed: [],
				elapsedMs: 4,
			}),
		)

		const lookup = getProductOgMeta(APP, `bitcoin/absent-${productCode(SELLER, 'svc-absent')}`)
		await flushMicrotasks()
		connectDeferreds[0].resolve(relayServing([wanted]))
		const meta = await lookup

		expect(connectCount).toBe(1)
		expect(meta?.address).toBe(`30402:${SELLER}:svc-absent`)
	})

	test('a 5xx falls through to the relay lookup', async () => {
		const wanted = listing('svc-5xx', 'Fallback Miner', '4'.repeat(64))
		enableResolve()
		let resolveCalls = 0
		ogMetaTestUtils.setResolveFetch(async () => {
			resolveCalls++
			return new Response('{"error":"meili down"}', { status: 503 })
		})

		const lookup = getProductOgMeta(APP, `bitcoin/fallback-${productCode(SELLER, 'svc-5xx')}`)
		await flushMicrotasks()
		connectDeferreds[0].resolve(relayServing([wanted]))
		const meta = await lookup

		expect(resolveCalls).toBe(1)
		expect(connectCount).toBe(1)
		expect(meta?.title).toBe('Fallback Miner')
	})

	test('a found event for another address is rejected and the relays are asked', async () => {
		const wrong = listing('not-the-one', 'Wrong Miner', '5'.repeat(64))
		const wanted = listing('svc-mismatch', 'Right Miner', '6'.repeat(64))
		enableResolve()
		ogMetaTestUtils.setResolveFetch(async () =>
			Response.json({
				status: 'found',
				coordinate: `30402:${SELLER}:not-the-one`,
				event: wrong,
				source: 'wss://relay.nostr.net',
				relaysQueried: [],
				relaysAnswered: [],
				relaysFailed: [],
				elapsedMs: 2,
			}),
		)

		const lookup = getProductOgMeta(APP, `bitcoin/mismatch-${productCode(SELLER, 'svc-mismatch')}`)
		await flushMicrotasks()
		connectDeferreds[0].resolve(relayServing([wanted]))
		const meta = await lookup

		expect(connectCount).toBe(1)
		expect(meta?.address).toBe(`30402:${SELLER}:svc-mismatch`)
	})

	test('with the provider local the service is never called', async () => {
		let resolveCalls = 0
		ogMetaTestUtils.setResolveFetch(async () => {
			resolveCalls++
			return notIndexed()
		})

		const lookup = getProductOgMeta(APP, `bitcoin/local-${productCode(SELLER, 'svc-local')}`)
		await flushMicrotasks()
		connectDeferreds[0].resolve(relayServing([]))
		await lookup

		expect(resolveCalls).toBe(0)
		expect(connectCount).toBe(1)
	})
})
