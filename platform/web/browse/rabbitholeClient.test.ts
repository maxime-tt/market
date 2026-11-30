/**
 * platform/web/browse/rabbitholeClient.test.ts — The RabbitHole search client.
 *
 * Tests against a stubbed `fetch` (no network): the NDJSON streaming contract,
 * the frame → `BrowseSearchResult` mapping, the chunk-boundary cases a real
 * relay stream exercises (a frame split mid-line across reads, and several
 * frames in one chunk), the `partial` verdict (failed relays must reach `pending`,
 * never `eose`), a mid-stream `error` frame (an in-band failure, not an HTTP
 * status), and the failure paths the caller falls back from (HTTP-level failure,
 * an unreachable fetch, a truncated stream, an over-limit request).
 */

import { describe, expect, test } from 'bun:test'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { formatPubkeyShort } from '@sdk/core/nostr/pubkeyDisplay'
import { mapProduct, type BrowseProduct, type BrowseSearchRow } from './browseProductMap'
import {
	clampRabbitHoleLimit,
	rabbitholeSearch,
	RabbitHoleError,
	RABBITHOLE_DEFAULT_TIMEOUT_MS,
	RABBITHOLE_LIMITS,
	RABBITHOLE_SERVICE_TOTAL_DEADLINE_MS,
	RABBITHOLE_TIMEOUT_HEADROOM_MS,
	SCOPE_ROWS_BEFORE_FIRST,
	SCOPE_ROWS_BETWEEN,
	spaceScopeRows,
} from './rabbitholeClient'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PUBKEY = 'a'.repeat(64)

function productEvent(id: string, title: string): NostrEventLike {
	return {
		id,
		pubkey: PUBKEY,
		kind: 30402,
		created_at: 1_700_000_000,
		content: `${title} body`,
		tags: [
			['d', id],
			['title', title],
			['price', '2500', 'SATS'],
			['stock', '3'],
			['t', 'pottery'],
		],
	}
}

/**
 * The outcome frame as the SERVICE actually sends it. `relaysFailed` is an array
 * of `{ relay, reason }` OBJECTS, not relay strings — a helper that emitted plain
 * strings made the client's wrong `string[]` declaration look correct, and the
 * mistake only surfaced as a React crash when a reader clicked the relay
 * indicator's "pending" chip. Test the wire, not the wish.
 */
function outcomeFrame(status: 'complete' | 'partial', answered: string[], failed: string[]): string {
	return JSON.stringify({
		type: 'outcome',
		status,
		outcome: {
			relaysQueried: [...answered, ...failed],
			relaysAnswered: answered,
			relaysFailed: failed.map((relay) => ({ relay, reason: 'socket error' })),
			deadlineHit: status === 'partial',
			eventsDelivered: 1,
			eventsDeduped: 0,
			eventsExpired: 0,
			elapsedMs: 702,
		},
	})
}

/** A `fetch` stub returning a canned NDJSON `Response` body (one line per frame). */
function ndjsonResponse(lines: string[], init: ResponseInit = { status: 200 }): Response {
	const encoder = new TextEncoder()
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`))
			controller.close()
		},
	})
	return new Response(body, { headers: { 'content-type': 'application/x-ndjson' }, ...init })
}

function fetchReturning(response: Response): typeof fetch {
	return (async () => response) as unknown as typeof fetch
}

// ---------------------------------------------------------------------------
// The streamed response → BrowseSearchResult
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — the streamed response', () => {
	test('a complete verdict maps delivered events and answered relays', async () => {
		const result = await rabbitholeSearch(
			{ q: 'ceramic mug', limit: 5 },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({ type: 'search', configHash: 'h', query: 'ceramic mug', candidateCount: 1, hits: [], suggested: [] }),
						JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'querying' }),
						JSON.stringify({ type: 'event', sequence: 0, event: productEvent('e1', 'Ceramic Mug') }),
						JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'answered' }),
						outcomeFrame('complete', ['wss://a'], []),
					]),
				),
			},
		)

		expect(result.products).toHaveLength(1)
		expect(result.products[0]).toMatchObject({ id: 'e1', title: 'Ceramic Mug', price: 2500, stock: '3', categories: ['pottery'] })
		expect(result.eose).toEqual(['wss://a'])
		expect(result.pending).toEqual([])
	})

	test('a partial verdict keeps its failed relays in pending, never flattened into eose', async () => {
		const result = await rabbitholeSearch(
			{ q: 'ceramic mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
						JSON.stringify({ type: 'event', event: productEvent('e1', 'Ceramic Mug') }),
						outcomeFrame('partial', ['wss://a'], ['wss://b', 'wss://c']),
					]),
				),
			},
		)

		// The delivered events are real and kept…
		expect(result.products.map((p) => p.id)).toEqual(['e1'])
		// …and the verdict is the relay-failure state: failed relays in `pending`.
		expect(result.eose).toEqual(['wss://a'])
		expect(result.pending).toEqual(['wss://b', 'wss://c'])
		// The non-negotiable: a partial set is never a plain complete-shaped result.
		expect(result.pending.length).toBeGreaterThan(0)
	})

	test("flattens the service's failure OBJECTS to relay URLs — the crash this pins", async () => {
		// The wire states `relaysFailed: [{ relay, reason }]`. Assigning that to a
		// `string[]` compiled, then flowed into the indicator, which wrapped each
		// entry as `{ relay: <entry>, status }` and rendered the object as a React
		// child — React error #31, whole page replaced by the error boundary, one
		// click on "pending" away. Every entry here must be a STRING.
		const result = await rabbitholeSearch(
			{ q: 'ceramic mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
						outcomeFrame('partial', ['wss://a'], ['wss://b']),
					]),
				),
			},
		)

		expect(result.pending).toEqual(['wss://b'])
		for (const entry of result.pending) {
			expect(typeof entry).toBe('string')
		}
		// And the shape the indicator is built from — the one that crashed. The
		// per-relay stat keeps the failure as a STRING relay plus its reason, never
		// the wire object rendered as a React child.
		const failed = result.relays?.find((relay) => relay.relay === 'wss://b')
		expect(failed).toEqual({ relay: 'wss://b', state: 'failed', reason: 'socket error' })
	})

	test('deduplicates events by id (a relay re-sends the same payload)', async () => {
		const result = await rabbitholeSearch(
			{ q: 'ceramic mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
						JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') }),
						JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') }),
						outcomeFrame('complete', ['wss://a'], []),
					]),
				),
			},
		)
		expect(result.products.map((p) => p.id)).toEqual(['e1'])
	})

	test('collapses a delivered family to ONE row, preferring the parent', async () => {
		const address = `30402:${PUBKEY}:trail-runner`
		const parent: NostrEventLike = {
			id: 'family-parent',
			pubkey: PUBKEY,
			kind: 30402,
			created_at: 1_700_000_000,
			content: 'family body',
			tags: [
				['d', 'trail-runner'],
				['type', 'variable'],
				['title', 'Trail Runner'],
				['price', '100', 'SATS'],
			],
		}
		const child = (size: number): NostrEventLike => ({
			id: `family-child-${size}`,
			pubkey: PUBKEY,
			kind: 30402,
			created_at: 1_700_000_000,
			content: '',
			tags: [
				['d', `trail-runner-${size}`],
				['type', 'variation'],
				['a', address],
				['spec', 'size', String(size)],
				['title', `Trail Runner ${size}`],
				['price', '100', 'SATS'],
			],
		})

		const result = await rabbitholeSearch(
			{ q: 'trail runner' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({ type: 'search', candidateCount: 4, hits: [] }),
						JSON.stringify({ type: 'event', event: child(42) }),
						JSON.stringify({ type: 'event', event: child(43) }),
						JSON.stringify({ type: 'event', event: child(44) }),
						JSON.stringify({ type: 'event', event: parent }),
						outcomeFrame('complete', ['wss://a'], []),
					]),
				),
			},
		)

		expect(result.products).toHaveLength(1)
		expect(result.products[0]?.id).toBe('trail-runner')
		expect(result.products[0]?.familyRole).toBe('parent')
		expect(result.products[0]?.variantCount).toBe(3)
	})
})

// ---------------------------------------------------------------------------
// Chunk boundaries — a real relay stream does not respect frame boundaries
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — chunk boundaries', () => {
	test('reassembles a frame split mid-line across two reads', async () => {
		const eventLine = JSON.stringify({ type: 'event', event: productEvent('split', 'Split Mug') })
		const cut = Math.floor(eventLine.length / 2) // split inside the JSON
		const encoder = new TextEncoder()

		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'search', candidateCount: 1, hits: [] })}\n`))
				// Each enqueue is delivered as its own read(), so the frame is
				// genuinely split across two reads: first the partial line (no
				// trailing newline), then the rest of the frame plus the outcome.
				controller.enqueue(encoder.encode(eventLine.slice(0, cut)))
				controller.enqueue(encoder.encode(`${eventLine.slice(cut)}\n`))
				controller.enqueue(encoder.encode(`${outcomeFrame('complete', ['wss://a'], [])}\n`))
				controller.close()
			},
		})

		const result = await rabbitholeSearch({ q: 'ceramic mug' }, { fetchImpl: fetchReturning(new Response(body)) })
		expect(result.products.map((p) => p.id)).toEqual(['split'])
		expect(result.eose).toEqual(['wss://a'])
	})

	test('emits several frames that arrive in one chunk', async () => {
		const encoder = new TextEncoder()
		const chunk =
			[
				JSON.stringify({ type: 'search', candidateCount: 2, hits: [] }),
				JSON.stringify({ type: 'event', event: productEvent('one', 'One') }),
				JSON.stringify({ type: 'event', event: productEvent('two', 'Two') }),
				JSON.stringify({ type: 'dropped', sequence: 3, dropped: 'duplicate', id: 'one' }),
				outcomeFrame('complete', [], []),
			].join('\n') + '\n'

		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(chunk))
				controller.close()
			},
		})

		const result = await rabbitholeSearch({ q: 'ceramic mug' }, { fetchImpl: fetchReturning(new Response(body)) })
		expect(result.products.map((p) => p.id).sort()).toEqual(['one', 'two'])
	})

	test('reassembles a multi-byte UTF-8 character split across reads', async () => {
		// A title with a non-ASCII byte (é) split mid-character across two chunks.
		const eventLine = `${JSON.stringify({ type: 'event', event: productEvent('utf', 'Café Mug') })}\n`
		const encoder = new TextEncoder()
		const bytes = encoder.encode(eventLine)
		// JSON.stringify keeps the raw é (2 UTF-8 bytes); cut one byte in.
		const éByteOffset = encoder.encode(eventLine.slice(0, eventLine.indexOf('é'))).byteLength
		const cut = éByteOffset + 1 // one byte into the 2-byte é

		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes.slice(0, cut))
				controller.enqueue(bytes.slice(cut))
				controller.enqueue(encoder.encode(`${outcomeFrame('complete', [], [])}\n`))
				controller.close()
			},
		})

		const result = await rabbitholeSearch({ q: 'ceramic mug' }, { fetchImpl: fetchReturning(new Response(body)) })
		expect(result.products.map((p) => p.id)).toEqual(['utf'])
		expect(result.products[0].title).toBe('Café Mug')
	})
})

// ---------------------------------------------------------------------------
// The in-stream error frame (a failure after the stream has started)
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — in-stream error frame', () => {
	test('an error frame arriving after the stream starts rejects (the caller falls back)', async () => {
		const encoder = new TextEncoder()
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') })}\n`))
				// A real event is already delivered, then the failure arrives.
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'error', message: 'relay exploded', code: 'E5' })}\n`))
				controller.close()
			},
		})

		await expect(rabbitholeSearch({ q: 'ceramic mug' }, { fetchImpl: fetchReturning(new Response(body)) })).rejects.toMatchObject({
			code: 'stream-error',
		})
	})
})

// ---------------------------------------------------------------------------
// The failure paths the caller falls back from
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — failure paths (fallback triggers)', () => {
	test('an HTTP-level failure (non-2xx) rejects with code http', async () => {
		await expect(
			rabbitholeSearch({ q: 'ceramic mug' }, { fetchImpl: fetchReturning(new Response('boom', { status: 500 })) }),
		).rejects.toMatchObject({
			code: 'http',
		})
	})

	test('an unreachable fetch (network error) rejects with code http', async () => {
		const unreachable = (async () => {
			throw new TypeError('fetch failed')
		}) as unknown as typeof fetch
		await expect(rabbitholeSearch({ q: 'ceramic mug' }, { fetchImpl: unreachable })).rejects.toMatchObject({ code: 'http' })
	})

	test('a stream that ends without an outcome frame rejects with code truncated', async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				const encoder = new TextEncoder()
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') })}\n`))
				controller.close() // no outcome frame
			},
		})
		await expect(rabbitholeSearch({ q: 'ceramic mug' }, { fetchImpl: fetchReturning(new Response(body)) })).rejects.toMatchObject({
			code: 'truncated',
		})
	})

	test('a stalled body read that outlives the deadline rejects with code timeout', async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				const encoder = new TextEncoder()
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'search', candidateCount: 0, hits: [] })}\n`))
				// Never close: the next read hangs until the deadline cancels it.
			},
		})
		await expect(
			rabbitholeSearch({ q: 'ceramic mug' }, { fetchImpl: fetchReturning(new Response(body)), timeoutMs: 40 }),
		).rejects.toMatchObject({ code: 'timeout' })
	})
})

// ---------------------------------------------------------------------------
// Request limits — enforced before the first byte
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — request limits', () => {
	test('rejects an empty or over-limit query before any fetch', async () => {
		let called = false
		const fetchImpl = (async () => {
			called = true
			return ndjsonResponse([])
		}) as unknown as typeof fetch

		await expect(rabbitholeSearch({ q: '   ' }, { fetchImpl })).rejects.toMatchObject({ code: 'bad-request' })
		await expect(rabbitholeSearch({ q: 'x'.repeat(RABBITHOLE_LIMITS.maxQueryLength + 1) }, { fetchImpl })).rejects.toMatchObject({
			code: 'bad-request',
		})
		expect(called).toBe(false)
	})

	test('rejects more than 8 filters before any fetch', async () => {
		const fetchImpl = (async () => ndjsonResponse([])) as unknown as typeof fetch
		await expect(
			rabbitholeSearch({ q: 'mug', filters: Array.from({ length: RABBITHOLE_LIMITS.maxFilters + 1 }, (_, i) => `f${i}`) }, { fetchImpl }),
		).rejects.toMatchObject({ code: 'bad-request' })
	})

	test('clamps an out-of-range limit into 1–100 on the wire (never rejected)', async () => {
		const sent = (limit?: number): Promise<number> =>
			new Promise<number>((resolve) => {
				const fetchImpl = (async (_url: string, init?: RequestInit) => {
					resolve((JSON.parse((init as RequestInit).body as string) as { limit: number }).limit)
					return ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] })])
				}) as unknown as typeof fetch
				// indexOnly: a search-only stream (no outcome frame) is valid.
				void rabbitholeSearch({ q: 'mug', limit, indexOnly: true }, { fetchImpl })
			})

		expect(await sent(0)).toBe(1)
		expect(await sent(101)).toBe(100)
		expect(await sent(50)).toBe(50)
		expect(await sent(undefined)).toBe(100)
	})
})

// ---------------------------------------------------------------------------
// Request shaping
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — request shaping', () => {
	test('POSTs the query, clamped limit, and indexOnly to /search', async () => {
		const captured = { url: null as string | null, init: null as RequestInit | null }
		const fetchImpl = (async (url: string, init?: RequestInit) => {
			captured.url = url
			captured.init = init as RequestInit
			return ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] })])
		}) as unknown as typeof fetch

		await rabbitholeSearch({ q: 'ceramic mug', limit: 250, indexOnly: true }, { fetchImpl, baseUrl: 'http://127.0.0.1:7711' })

		expect(captured.url).toBe('http://127.0.0.1:7711/search')
		expect(captured.init?.method).toBe('POST')
		const body = JSON.parse(captured.init?.body as string) as { q: string; limit: number; indexOnly: boolean }
		expect(body.q).toBe('ceramic mug')
		expect(body.limit).toBe(100) // clamped from 250
		expect(body.indexOnly).toBe(true)
	})

	test('sends the tag as a category filter', async () => {
		let body: Record<string, unknown> | null = null
		const fetchImpl = (async (_url: string, init?: RequestInit) => {
			body = JSON.parse((init as RequestInit).body as string)
			return ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] })])
		}) as unknown as typeof fetch

		await rabbitholeSearch({ q: 'mug', filters: ['category_tags = "pottery"'], indexOnly: true }, { fetchImpl })
		expect(body).toMatchObject({ q: 'mug', filters: ['category_tags = "pottery"'] })
	})

	test('clamps a limit into the 1–100 range', () => {
		expect(clampRabbitHoleLimit(0)).toBe(1)
		expect(clampRabbitHoleLimit(1)).toBe(1)
		expect(clampRabbitHoleLimit(50)).toBe(50)
		expect(clampRabbitHoleLimit(100)).toBe(100)
		expect(clampRabbitHoleLimit(999)).toBe(100)
		expect(clampRabbitHoleLimit(undefined)).toBe(100)
	})

	test('a RabbitHoleError carries a machine-readable code', () => {
		expect(new RabbitHoleError('timeout', 'x').name).toBe('RabbitHoleError')
		expect(new RabbitHoleError('timeout', 'x').code).toBe('timeout')
	})
})

// ---------------------------------------------------------------------------
// The search frame's own statements: the page's rows, and per-listing relays
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — the search frame', () => {
	test('attaches the listing’s own relays from its index hit, by event id', async () => {
		const event = productEvent('e1', 'Ceramic Mug')
		const coordinate = `30402:${PUBKEY}:e1`

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({
							type: 'search',
							candidateCount: 1,
							hits: [{ coordinate, event_id: 'e1', relays_seen: ['wss://nos.lol', 'wss://relay.damus.io'] }],
						}),
						JSON.stringify({ type: 'event', event }),
						outcomeFrame('complete', ['wss://nos.lol', 'wss://relay.damus.io'], []),
					]),
				),
			},
		)

		// The listing's relays are the hit's, not the search-level fan-out set.
		expect(result.products[0]?.relays).toEqual(['wss://nos.lol', 'wss://relay.damus.io'])
	})

	test('falls back to the hit’s coordinate when it omits event_id', async () => {
		const event = productEvent('e1', 'Ceramic Mug')

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({
							type: 'search',
							candidateCount: 1,
							hits: [{ coordinate: `30402:${PUBKEY}:e1`, relays_seen: ['wss://nos.lol'] }],
						}),
						JSON.stringify({ type: 'event', event }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		expect(result.products[0]?.relays).toEqual(['wss://nos.lol'])
	})

	test('attaches the listing’s own relays when the hit’s coordinate is not the canonical address', async () => {
		// The live shape: the index’s `coordinate` is a title-derived slug — a
		// `-<title bits><pubkey fragment>` suffix on the addressable `d` — so it
		// can never equal the delivered event’s canonical `30402:<pubkey>:<d>`.
		// Only `event_id` correlates the two. A fixture whose coordinate is
		// already canonical is self-confirming and would hide this.
		const event: NostrEventLike = {
			id: '0c5733242fd6453099812aa7972cf4d9b1ee41e2acbd3fb922eca4edd156d8dc',
			pubkey: PUBKEY,
			kind: 30402,
			created_at: 1_700_000_000,
			content: 'sneakers body',
			tags: [
				['d', 'orange-flock-urban-camo-sneakers-pn52ch'],
				['title', 'Orange Flock Urban Camo Sneakers'],
				['price', '2500', 'SATS'],
			],
		}

		const result = await rabbitholeSearch(
			{ q: 'sneakers' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({
							type: 'search',
							candidateCount: 1,
							hits: [
								{
									coordinate: `30402:${PUBKEY}:orange-flock-urban-camo-sneakers-pn52ch-11-5-men-13-5-women-10dosx9`,
									event_id: event.id,
									relays_seen: ['wss://nos.lol', 'wss://relay.primal.net'],
								},
							],
						}),
						JSON.stringify({ type: 'event', event }),
						outcomeFrame('complete', ['wss://nos.lol', 'wss://relay.primal.net'], []),
					]),
				),
			},
		)

		expect(result.products[0]?.eventId).toBe(event.id)
		// The hit named its relays; the product must carry them despite the
		// coordinate mismatch.
		expect(result.products[0]?.relays).toEqual(['wss://nos.lol', 'wss://relay.primal.net'])
	})

	test('states no relays for a listing its index hit did not name', async () => {
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({
							type: 'search',
							candidateCount: 1,
							hits: [{ coordinate: `30402:${PUBKEY}:other`, relays_seen: ['wss://nos.lol'] }],
						}),
						JSON.stringify({ type: 'event', event: productEvent('e1', 'Ceramic Mug') }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		expect(result.products[0]?.relays).toBeUndefined()
	})

	test('states the frame’s rows on an indexOnly probe too (no outcome frame)', async () => {
		// A progressive caller is the one that paints the index alone; the row
		// then comes from the painted product, exactly as it does in the app.
		const result = await rabbitholeSearch(
			{ q: '', indexOnly: true, filters: ['category_tags = "bitcoin"'] },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({
							type: 'search',
							query: '',
							candidateCount: 160,
							hits: [indexHit('e1', 'Ceramic Mug')],
						}),
					]),
				),
				onProducts: () => {},
			},
		)

		// An `indexOnly` stream never reaches an `outcome` frame; its rows are
		// still the page, so they are stated exactly as a settled read states them.
		expect(result.rows?.map((row) => row.kind)).toEqual(['product'])
		expect(result.rows?.[0]).toMatchObject({ kind: 'product', product: { eventId: 'e1', title: 'Ceramic Mug' } })
	})

	test('accepts a filter-only request (empty query, an index filter)', async () => {
		let body: Record<string, unknown> | null = null
		const fetchImpl = (async (_url: string, init?: RequestInit) => {
			body = JSON.parse((init as RequestInit).body as string)
			return ndjsonResponse([JSON.stringify({ type: 'search', query: '', hits: [] }), outcomeFrame('complete', [], [])])
		}) as unknown as typeof fetch

		const result = await rabbitholeSearch({ q: '', filters: ['category_tags = "bitcoin"'], limit: 5 }, { fetchImpl })
		expect(body).toMatchObject({ q: '', filters: ['category_tags = "bitcoin"'] })
		expect(result.products).toEqual([])
	})

	test('still rejects an empty query with nothing to narrow it', async () => {
		await expect(rabbitholeSearch({ q: '   ' }, { fetchImpl: fetchReturning(ndjsonResponse([])) })).rejects.toMatchObject({
			code: 'bad-request',
		})
	})

	test('returns products in the INDEX order, not the order the relays delivered them', async () => {
		// The live defect: the `search` frame is relevance-ordered, but products
		// were pushed as `event` frames arrived, so the rendered list was the
		// relays' race. Measured on a live query: the index's first hit came back
		// eighth because its relay answered last.
		const hitOrder = ['e3', 'e1', 'e2'] // the index's ranking, best first
		const arrivalOrder = ['e2', 'e3', 'e1'] // what the relays happened to send

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({
							type: 'search',
							candidateCount: 3,
							hits: hitOrder.map((event_id) => ({
								coordinate: `30402:${PUBKEY}:${event_id}`,
								event_id,
								relays_seen: ['wss://nos.lol'],
							})),
						}),
						...arrivalOrder.map((id) => JSON.stringify({ type: 'event', event: productEvent(id, `Item ${id}`) })),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		expect(result.products.map((p) => p.eventId)).toEqual(hitOrder)
		// and the relay correlation still rides along on the reordered list
		expect(result.products.map((p) => p.relays)).toEqual([['wss://nos.lol'], ['wss://nos.lol'], ['wss://nos.lol']])
	})

	test('keeps a streamed listing the index did not rank, after the ranked ones', async () => {
		// A relay can deliver an event no hit named. It is real data, so it is
		// kept — but unranked, so it must not jump ahead of the service's ranking.
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({
							type: 'search',
							candidateCount: 2,
							hits: [{ coordinate: `30402:${PUBKEY}:e1`, event_id: 'e1', relays_seen: ['wss://nos.lol'] }],
						}),
						JSON.stringify({ type: 'event', event: productEvent('stray', 'Unranked Item') }),
						JSON.stringify({ type: 'event', event: productEvent('e1', 'Ranked Item') }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		expect(result.products.map((p) => p.eventId)).toEqual(['e1', 'stray'])
	})
})

// ---------------------------------------------------------------------------
// Progressive delivery — products handed over as they arrive
// ---------------------------------------------------------------------------

/** A stream whose later frames wait for the test: each enqueue is one read(). */
function gatedResponse(before: string[], after: string[]): { response: Response; open: () => void } {
	const encoder = new TextEncoder()
	let openGate: () => void = () => {}
	const gate = new Promise<void>((resolve) => {
		openGate = resolve
	})
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			for (const line of before) controller.enqueue(encoder.encode(`${line}\n`))
			await gate
			for (const line of after) controller.enqueue(encoder.encode(`${line}\n`))
			controller.close()
		},
	})
	return { response: new Response(body), open: () => openGate() }
}

describe('rabbitholeSearch — progressive delivery', () => {
	test('hands each arrival to onProducts before the outcome frame is read', async () => {
		// The outcome frame does not exist on the wire until the callback has
		// fired: a client that collected everything and mapped it after the read
		// would deadlock here instead of passing.
		const stream = gatedResponse(
			[
				JSON.stringify({ type: 'search', candidateCount: 2, hits: [] }),
				JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'querying' }),
				JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug One') }),
				JSON.stringify({ type: 'event', event: productEvent('e2', 'Mug Two') }),
			],
			[JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'answered' }), outcomeFrame('complete', ['wss://a'], [])],
		)

		const snapshots: Array<{ ids: string[]; eventsDelivered: number; complete: boolean }> = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(stream.response),
				onProducts: (products, stats) => {
					snapshots.push({ ids: products.map((product) => product.id), eventsDelivered: stats.eventsDelivered, complete: stats.complete })
					if (products.length === 2) stream.open()
				},
			},
		)

		expect(snapshots.length).toBeGreaterThan(0)
		// A snapshot is never a verdict, by type and by value.
		expect(snapshots.every((snapshot) => snapshot.complete === false)).toBe(true)
		// The first snapshot could state only what had arrived; the last one
		// states both products, before the read resolved.
		expect(snapshots[snapshots.length - 1]!.ids).toEqual(['e1', 'e2'])
		// And the settled result is the same two products.
		expect(result.products.map((product) => product.id)).toEqual(['e1', 'e2'])
	})

	test('a streamed product is the settled product — same mapper, same relays', async () => {
		const event = productEvent('e1', 'Ceramic Mug')
		const streamed: Array<unknown> = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({
							type: 'search',
							candidateCount: 1,
							hits: [{ coordinate: `30402:${PUBKEY}:e1`, event_id: 'e1', relays_seen: ['wss://nos.lol'] }],
						}),
						JSON.stringify({ type: 'event', event }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
				onProducts: (products) => {
					if (products.length > 0) streamed.push(products[0])
				},
			},
		)

		expect(streamed.length).toBeGreaterThan(0)
		// Deep equality, not "looks the same": one mapping function feeds both.
		expect(streamed[streamed.length - 1]).toEqual(result.products[0])
		expect(result.products[0]?.relays).toEqual(['wss://nos.lol'])
	})

	test('withholds family rows from snapshots — a family is stated once, when settled', async () => {
		const address = `30402:${PUBKEY}:trail-runner`
		const parent: NostrEventLike = {
			id: 'family-parent',
			pubkey: PUBKEY,
			kind: 30402,
			created_at: 1_700_000_000,
			content: '',
			tags: [
				['d', 'trail-runner'],
				['type', 'variable'],
				['title', 'Trail Runner'],
				['price', '100', 'SATS'],
			],
		}
		const child = (size: number): NostrEventLike => ({
			id: `family-child-${size}`,
			pubkey: PUBKEY,
			kind: 30402,
			created_at: 1_700_000_000,
			content: '',
			tags: [
				['d', `trail-runner-${size}`],
				['type', 'variation'],
				['a', address],
				['spec', 'size', String(size)],
				['title', `Trail Runner ${size}`],
				['price', '100', 'SATS'],
			],
		})

		const snapshots: string[][] = []
		const result = await rabbitholeSearch(
			{ q: 'trail runner' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({ type: 'search', candidateCount: 4, hits: [] }),
						JSON.stringify({ type: 'event', event: child(42) }),
						JSON.stringify({ type: 'event', event: child(43) }),
						JSON.stringify({ type: 'event', event: parent }),
						JSON.stringify({ type: 'event', event: productEvent('plain-mug', 'Plain Mug') }),
						outcomeFrame('complete', ['wss://a'], []),
					]),
				),
				onProducts: (products) => snapshots.push(products.map((product) => product.id)),
			},
		)

		// No snapshot ever states a family row: not the first child (which would
		// later be replaced by the parent), not two children, not a half family.
		expect(snapshots.length).toBeGreaterThan(0)
		for (const ids of snapshots) expect(ids).toEqual(ids.filter((id) => id === 'plain-mug'))
		// The non-family listing streams as it lands.
		expect(snapshots.some((ids) => ids.includes('plain-mug'))).toBe(true)
		// The family is stated exactly once, in the settled result.
		expect(result.products.map((product) => product.id).sort()).toEqual(['plain-mug', 'trail-runner'])
		expect(result.products.find((product) => product.id === 'trail-runner')?.variantCount).toBe(2)
	})

	test('the settled result is identical whether or not a callback is passed', async () => {
		const lines = [
			JSON.stringify({ type: 'search', candidateCount: 1, hits: [] }),
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') }),
			JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'answered' }),
			outcomeFrame('partial', ['wss://a'], ['wss://b']),
		]
		const withCallback = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })
		const withoutCallback = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)) })

		expect(withCallback).toEqual(withoutCallback)
		expect(withCallback.pending).toEqual(['wss://b'])
		expect(withCallback.incomplete).toBeUndefined()
	})

	test('a truncated read keeps what arrived on the error, for the caller to report as incomplete', async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				const encoder = new TextEncoder()
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'search', candidateCount: 1, hits: [] })}\n`))
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') })}\n`))
				controller.close() // no outcome frame
			},
		})

		const error = (await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(new Response(body)) }).catch(
			(caught: unknown) => caught,
		)) as RabbitHoleError

		expect(error).toBeInstanceOf(RabbitHoleError)
		expect(error.code).toBe('truncated')
		// The products are real and must survive the cut.
		expect(error.partial?.products.map((product) => product.id)).toEqual(['e1'])
		expect(error.partial?.eventsDelivered).toBe(1)
		// The raw payload rides along too — the caller seeds the product cache
		// from it, so a card painted from a cut read still has a resolvable link.
		expect(error.partial?.events.map((event) => event.id)).toEqual(['e1'])
	})

	test('a read that outlives its deadline keeps what arrived too', async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				const encoder = new TextEncoder()
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'search', candidateCount: 1, hits: [] })}\n`))
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') })}\n`))
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'relay', relay: 'wss://a', state: 'answered' })}\n`))
				// Never closes: the next read hangs until the deadline cancels it.
			},
		})

		const error = (await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(new Response(body)), timeoutMs: 40 }).catch(
			(caught: unknown) => caught,
		)) as RabbitHoleError

		expect(error.code).toBe('timeout')
		expect(error.partial?.products.map((product) => product.id)).toEqual(['e1'])
		expect(error.partial?.relaysAnswered).toEqual(['wss://a'])
	})

	test('the client deadline outlasts the service’s own total deadline', () => {
		// The defect this pins: the client gave up at 8 s on a service whose
		// config allows 12 s (total_deadline_ms), so every search with one slow
		// relay was cut off mid-stream by construction. The two numbers live in
		// two repositories; this is the only place they meet.
		expect(RABBITHOLE_SERVICE_TOTAL_DEADLINE_MS).toBe(12_000)
		expect(RABBITHOLE_TIMEOUT_HEADROOM_MS).toBeGreaterThan(0)
		expect(RABBITHOLE_DEFAULT_TIMEOUT_MS).toBe(RABBITHOLE_SERVICE_TOTAL_DEADLINE_MS + RABBITHOLE_TIMEOUT_HEADROOM_MS)
		expect(RABBITHOLE_DEFAULT_TIMEOUT_MS).toBeGreaterThan(RABBITHOLE_SERVICE_TOTAL_DEADLINE_MS)
		expect(RABBITHOLE_DEFAULT_TIMEOUT_MS).toBe(15_000)
	})
})

// ---------------------------------------------------------------------------
// The index frame paints the grid — before any relay event arrives
// ---------------------------------------------------------------------------

/** A `search`-frame LISTING hit as the service states it: the slim index document plus its type marker. */
function indexHit(id: string, title: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: 'listing',
		coordinate: `30402:${PUBKEY}:${id}`,
		event_id: id,
		title,
		pubkey: PUBKEY,
		price_amount: 2500,
		currency: 'SATS',
		category_tags: ['pottery'],
		relays_seen: ['wss://nos.lol'],
		has_image: true,
		created_at: 1_700_000_000,
		...overrides,
	}
}

describe('rabbitholeSearch — the index frame paints the grid', () => {
	test('hands the search frame’s products over BEFORE an event frame is read', async () => {
		// The gate is the assertion: the outcome frame does not exist on the wire
		// until the callback has already received the three index rows, so a
		// client that waited for the relay events (or for the verdict) cannot
		// pass this — it hangs and then trips its own deadline.
		const stream = gatedResponse(
			[
				JSON.stringify({
					type: 'search',
					candidateCount: 3,
					hits: [indexHit('e1', 'Index Mug'), indexHit('e2', 'Index Bowl'), indexHit('e3', 'Index Plate')],
				}),
			],
			[
				JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
				JSON.stringify({ type: 'event', event: productEvent('e2', 'Index Bowl') }),
				JSON.stringify({ type: 'event', event: productEvent('e3', 'Index Plate') }),
				outcomeFrame('complete', ['wss://nos.lol'], []),
			],
		)

		const snapshots: Array<{ ids: string[]; eventsDelivered: number; relaysSeen: number; complete: boolean }> = []
		const paintedBeforeAnyEvent: string[] = []

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(stream.response),
				onProducts: (products, stats) => {
					snapshots.push({
						ids: products.map((product) => product.id),
						eventsDelivered: stats.eventsDelivered,
						relaysSeen: stats.relaysSeen.length,
						complete: stats.complete,
					})
					if (products.length === 3 && paintedBeforeAnyEvent.length === 0) {
						paintedBeforeAnyEvent.push(...products.map((product) => product.id))
						stream.open()
					}
				},
			},
		)

		// Three cards, painted from the index alone: no event had been read yet.
		expect(paintedBeforeAnyEvent).toEqual(['e1', 'e2', 'e3'])
		const first = snapshots[0]!
		expect(first.eventsDelivered).toBe(0)
		expect(first.relaysSeen).toBe(0)
		// A snapshot is still never a verdict, by type and by value.
		expect(snapshots.every((snapshot) => snapshot.complete === false)).toBe(true)
		expect(snapshots.every((snapshot) => snapshot.ids.length === 3)).toBe(true)

		// The relay events ENRICH those same rows rather than replacing the set:
		// one card each, in the index's own order.
		expect(result.products.map((product) => product.id)).toEqual(['e1', 'e2', 'e3'])
	})

	test('a frame-painted card and the settled card agree on everything the index states', async () => {
		// The hard requirement, stated as an assertion: one mapper, so the two
		// paintings of the same listing cannot disagree on the fields the index
		// carries. Only what the slim hit cannot know may differ — and it may
		// only FILL IN, never retract.
		const stream = gatedResponse(
			[JSON.stringify({ type: 'search', candidateCount: 1, hits: [indexHit('e1', 'Ceramic Mug')] })],
			[JSON.stringify({ type: 'event', event: productEvent('e1', 'Ceramic Mug') }), outcomeFrame('complete', ['wss://nos.lol'], [])],
		)

		const painted: BrowseProduct[] = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(stream.response),
				onProducts: (products) => {
					if (products.length > 0 && painted.length === 0) {
						painted.push({ ...products[0]! })
						stream.open()
					}
				},
			},
		)

		const firstPaint = painted[0]!
		const settled = result.products[0]!
		// Every field the hit states, identical on both cards.
		expect(firstPaint).toMatchObject({
			id: settled.id,
			eventId: settled.eventId,
			pubkey: settled.pubkey,
			title: settled.title,
			price: settled.price,
			currency: settled.currency,
			categories: settled.categories,
			relays: settled.relays,
		})
		expect(firstPaint).toMatchObject({
			id: 'e1',
			eventId: 'e1',
			title: 'Ceramic Mug',
			price: 2500,
			currency: 'SATS',
			categories: ['pottery'],
		})
		// What the index does not carry is ABSENT, not invented — the settled
		// card adds it when the event lands.
		expect(firstPaint?.stock).toBeUndefined()
		expect(firstPaint?.location).toBeUndefined()
		expect(settled.stock).toBe('3')
	})

	test('a caller that does not opt in sees the settled result unchanged — hits alone are not products', async () => {
		// Requirement: the resolved shape stays what it was for a caller that
		// never asked to paint early. `ghost` is an index hit whose event never
		// arrives; it may be PAINTED, but it is not a product of a settled read.
		const lines = [
			JSON.stringify({ type: 'search', candidateCount: 2, hits: [indexHit('e1', 'Index Mug'), indexHit('ghost', 'Ghost Mug')] }),
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const optedOut = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)) })
		expect(optedOut.products.map((product) => product.id)).toEqual(['e1'])

		// …and the caller that DID opt in sees the SAME set at settle: a row no
		// relay ever delivered is demoted out of the grid (it was an honest
		// placeholder while the read ran, never a result) and reported instead.
		const optedIn = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })
		expect(optedIn.products.map((product) => product.id)).toEqual(['e1'])
		// The verdict itself is untouched by the opt-in.
		expect(optedIn.eose).toEqual(optedOut.eose)
		expect(optedIn.unavailable).toEqual(optedOut.unavailable)
	})

	/**
	 * The photo the index now states, restated as the `image` tag the shared
	 * mapper reads.
	 *
	 * WHY: a card paints from the index hit, and the hit used to state only
	 * `has_image`. A listing whose relays never answered therefore kept the art
	 * tile for good — measured ~18% of hits on the live page. `image_url` closes
	 * that gap at first paint, and the mapper needs no change: the restated hit
	 * carries the same tag the real event carries.
	 */
	test('restates the hit’s image URL as the image tag, so the painted card shows the photo', async () => {
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [indexHit('e1', 'Photo Mug', { image_url: 'https://example.test/mug.png' })],
			}),
			// No `event` frame at all: this is the dead-relay case.
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const painted: BrowseProduct[] = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(ndjsonResponse(lines)),
				onProducts: (products) => {
					if (products.length > 0 && painted.length === 0) painted.push({ ...products[0]! })
				},
			},
		)

		// First paint, from the index alone: the photo the index states.
		expect(painted[0]?.image).toBe('https://example.test/mug.png')
		// At settle the dead-relay row is not a card at all — it is reported as
		// unavailable instead, with the title the index restated.
		expect(result.products).toEqual([])
		expect(result.unavailable?.map((listing) => listing.title)).toEqual(['Photo Mug'])
	})

	test('states no image when the hit carries none — `has_image` is never read as a URL', async () => {
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 2,
				hits: [indexHit('no-url', 'Bare Mug', { has_image: true }), indexHit('not-a-url', 'Odd Mug', { image_url: 'assets/mug.png' })],
			}),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const painted: BrowseProduct[] = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(ndjsonResponse(lines)),
				onProducts: (products) => {
					if (products.length === 2 && painted.length === 0) painted.push(...products.map((product) => ({ ...product })))
				},
			},
		)

		// The painted rows are the index's own, and no image is invented on them
		// (`has_image: true` says a photo exists, never which; a relative path is
		// no source at all).
		expect(painted.map((product) => product.id)).toEqual(['no-url', 'not-a-url'])
		expect(painted.every((product) => product.image === undefined)).toBe(true)
		// Neither was delivered, so neither is a settled card.
		expect(result.products).toEqual([])
	})

	test('a snapshot states the frame’s rows — scope rows included — before any relay event', async () => {
		// The gate is the assertion: the rest of the stream does not exist on the
		// wire until the FIRST snapshot has been handed over, so a client that
		// composed the page only at settle time cannot pass this.
		const sellerPubkey = 'b'.repeat(64)
		const stream = gatedResponse(
			[
				JSON.stringify({
					type: 'search',
					candidateCount: 3,
					hits: [
						indexHit('e1', 'Index Mug'),
						sellerHit(sellerPubkey, { sample: [indexHit('s1', 'Sample Bowl')] }),
						indexHit('e2', 'Index Bowl'),
					],
				}),
			],
			[JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }), outcomeFrame('complete', ['wss://nos.lol'], [])],
		)

		const snapshots: Array<{ kinds: string[]; ids: string[]; eventsDelivered: number; relaysSeen: number }> = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(stream.response),
				onProducts: (products, stats) => {
					snapshots.push({
						kinds: (stats.rows ?? []).map((row) => row.kind),
						ids: products.map((product) => product.id),
						eventsDelivered: stats.eventsDelivered,
						relaysSeen: stats.relaysSeen.length,
					})
					if (snapshots.length === 1) stream.open()
				},
			},
		)

		// The FIRST snapshot is the index frame alone: the bucket row is already
		// on the page, and no relay has been heard from.
		const first = snapshots[0]!
		expect(first.eventsDelivered).toBe(0)
		expect(first.relaysSeen).toBe(0)
		expect(first.ids).toEqual(['e1', 'e2'])
		expect(first.kinds).toEqual(['product', 'scope', 'product'])
		// The settled page states the DELIVERED listing only: `e2` was never
		// delivered, so it is not a row (it is reported as unavailable instead).
		expect(result.rows?.map((row) => row.kind)).toEqual(['product', 'scope'])
		expect(result.unavailable?.map((listing) => listing.coordinate)).toEqual([`30402:${PUBKEY}:e2`])
	})

	test('a frame of SCOPE hits alone still states a snapshot — its samples are page content', async () => {
		// No listing hit at all: `products` is empty (a sample listing is drawn by
		// its bucket row, not as a product of its own), yet the page has a row to
		// paint. A snapshot rule keyed on products alone would hide it.
		const sellerPubkey = 'b'.repeat(64)
		const stream = gatedResponse(
			[JSON.stringify({ type: 'search', candidateCount: 0, hits: [sellerHit(sellerPubkey, { sample: [indexHit('s1', 'Sample Bowl')] })] })],
			[outcomeFrame('complete', ['wss://nos.lol'], [])],
		)

		const snapshots: Array<{ kinds: string[]; ids: string[] }> = []
		await rabbitholeSearch(
			{ q: 'kiln' },
			{
				fetchImpl: fetchReturning(stream.response),
				onProducts: (products, stats) => {
					snapshots.push({ kinds: (stats.rows ?? []).map((row) => row.kind), ids: products.map((product) => product.id) })
					if (snapshots.length === 1) stream.open()
				},
			},
		)

		expect(snapshots[0]).toEqual({ kinds: ['scope'], ids: [] })
	})

	/**
	 * The index's `event_id` is the revision IT saw; the relays queried may only
	 * return an older one. The slim row must still yield to a payload for the
	 * same address, or `dedupeByCoordinate` keeps the slim row on its newer
	 * `created_at` and the card loses every field the hit omits.
	 */
	test('a delivered payload for the hit’s ADDRESS replaces a slim row for a different revision', async () => {
		// Measured live: the index named 10f4726c… for `barattolo-374`, the
		// relays only returned 7163e58c… (same `d`), and the card painted with
		// no image while the detail page showed one.
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [
					indexHit('index-rev', 'Mug', {
						coordinate: `30402:${PUBKEY}:mug`,
						created_at: 1_700_000_100,
					}),
				],
			}),
			JSON.stringify({
				type: 'event',
				event: {
					id: 'relay-rev',
					pubkey: PUBKEY,
					kind: 30402,
					created_at: 1_700_000_000,
					content: 'mug body',
					tags: [
						['d', 'mug'],
						['title', 'Mug'],
						['image', 'https://cdn.example/mug.png'],
					],
				},
			}),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		expect(result.products).toHaveLength(1)
		expect(result.products[0]?.id).toBe('mug')
		expect(result.products[0]?.eventId).toBe('relay-rev')
		expect(result.products[0]?.image).toBe('https://cdn.example/mug.png')
	})

	test('the address fallback is exact: a slug coordinate does not adopt another listing', async () => {
		// A provider that slugs the coordinate must match nothing: the hit and
		// the delivered event are different addresses, so both keep their own id
		// and image.
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [
					indexHit('index-rev', 'Slugged Mug', {
						coordinate: `30402:${PUBKEY}:mug-some-blog-slug`,
						created_at: 1_700_000_100,
						image_url: 'https://cdn.example/index.png',
					}),
				],
			}),
			JSON.stringify({
				type: 'event',
				event: {
					id: 'relay-rev',
					pubkey: PUBKEY,
					kind: 30402,
					created_at: 1_700_000_000,
					content: 'mug body',
					tags: [
						['d', 'mug'],
						['title', 'Mug'],
						['image', 'https://cdn.example/mug.png'],
					],
				},
			}),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		// The slug hit never correlates with the delivered payload, so at settle it
		// is not a second card: it is demoted and reported as unverified.
		expect(result.products.map((product) => [product.id, product.eventId, product.image])).toEqual([
			['mug', 'relay-rev', 'https://cdn.example/mug.png'],
		])
		expect(result.unavailable?.map((listing) => listing.coordinate)).toEqual([`30402:${PUBKEY}:mug-some-blog-slug`])
	})

	test('a scope sample the read also delivered paints that listing’s image; an undelivered sample invents none', async () => {
		// Measured live on `q=hat`: a seller's samples carried no `image_url`, yet
		// some of those listings had their full payload delivered — the previews
		// still fell back to generated art. The settled product IS the same
		// listing, already enriched, so a matching sample must use it; a sample
		// with no delivery still states nothing the slim hit cannot.
		const sellerPubkey = 'b'.repeat(64)
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [
					sellerHit(sellerPubkey, {
						sample: [
							indexHit('s1', 'Sample Bowl', { pubkey: sellerPubkey, coordinate: `30402:${sellerPubkey}:s1` }),
							indexHit('s2', 'Sample Plate', { pubkey: sellerPubkey, coordinate: `30402:${sellerPubkey}:s2` }),
						],
					}),
				],
			}),
			JSON.stringify({
				type: 'event',
				// A DIFFERENT revision id, same `d` and pubkey: the coordinate is
				// what correlates the index's sample with the delivered payload.
				event: {
					id: 'delivered-s1',
					pubkey: sellerPubkey,
					kind: 30402,
					created_at: 1_700_000_000,
					content: 'sample bowl body',
					tags: [
						['d', 's1'],
						['title', 'Sample Bowl'],
						['image', 'https://cdn.example/sample.png'],
					],
				},
			}),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const result = await rabbitholeSearch({ q: 'hat' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		const scopeRow = (result.rows ?? []).find((row) => row.kind === 'scope')
		if (scopeRow?.kind !== 'scope') throw new Error('expected a seller scope row')
		expect(scopeRow.products.map((product) => [product.id, product.image])).toEqual([
			['s1', 'https://cdn.example/sample.png'],
			['s2', undefined],
		])
	})
})

// ---------------------------------------------------------------------------
// The raw relay payloads the read accepted
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — delivered payloads ride along', () => {
	test('exposes the accepted relay events, and never an index hit no relay delivered', async () => {
		// Two hits, one of which no relay ever answers for (`ghost`). The
		// settled result is exactly what the relay said: the real payload, not
		// the slim restatement.
		const lines = [
			JSON.stringify({ type: 'search', candidateCount: 2, hits: [indexHit('e1', 'Index Mug'), indexHit('ghost', 'Ghost Mug')] }),
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		// The settled card set is the relay's own answer: the ghost row left the
		// grid at settle and is reported as unavailable instead.
		expect(result.products.map((product) => product.id)).toEqual(['e1'])
		expect(result.unavailable?.map((listing) => [listing.coordinate, listing.source.verdict])).toEqual([[`30402:${PUBKEY}:ghost`, 'absent']])
		// …but the payload set is the WIRE's: a restated hit has no content or
		// tags, so caching it as a product would seed a listing no reader accepts.
		expect(result.events.map((event) => event.id)).toEqual(['e1'])
		expect(result.events).toEqual([productEvent('e1', 'Index Mug')])
	})

	test('one payload per id, even when a relay re-sends it', async () => {
		const lines = [
			JSON.stringify({ type: 'search', candidateCount: 0, hits: [] }),
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') }),
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Mug') }),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)) })
		expect(result.events.map((event) => event.id)).toEqual(['e1'])
	})

	test('an indexOnly probe accepted no payload at all', async () => {
		const lines = [JSON.stringify({ type: 'search', candidateCount: 1, hits: [indexHit('e1', 'Index Mug')] })]

		const result = await rabbitholeSearch({ q: 'mug', indexOnly: true }, { fetchImpl: fetchReturning(ndjsonResponse(lines)) })
		expect(result.events).toEqual([])
	})
})

// ---------------------------------------------------------------------------
// The settle-time truth: what could not be verified, who said so, and how much
// ---------------------------------------------------------------------------

/** One `outcome` frame with an explicit `outcome` object — the new fields included. */
function outcomeWith(outcome: Record<string, unknown>, status: 'complete' | 'partial' = 'complete'): string {
	return JSON.stringify({ type: 'outcome', status, outcome })
}

describe('rabbitholeSearch — settle-time truth', () => {
	test('a wire `unresolved` gives the footnote its reason and relay list, and a delivered hit stays a card', async () => {
		const lines = [
			JSON.stringify({ type: 'search', candidateCount: 2, hits: [indexHit('e1', 'Index Mug'), indexHit('gone', 'Ghost Mug')] }),
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
			outcomeWith({
				relaysQueried: ['wss://a', 'wss://b'],
				relaysAnswered: ['wss://a'],
				relaysFailed: [{ relay: 'wss://b', reason: 'socket error' }],
				// The service says exactly which coordinate failed, why, and where it was hinted.
				unresolved: [{ coordinate: `30402:${PUBKEY}:gone`, reason: 'unknown', relays: ['wss://b'] }],
			}),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		// The delivered hit is a card; the never-delivered one is NOT.
		expect(result.products.map((product) => product.id)).toEqual(['e1'])
		// …and the wire's own record is what the footnote states, verbatim.
		expect(result.unavailable).toEqual([
			{
				coordinate: `30402:${PUBKEY}:gone`,
				title: 'Ghost Mug',
				href: '/products/gone',
				relays: ['wss://b'],
				source: { verdict: 'unknown' },
			},
		])
	})

	test('the reason is derived client-side when an older service sends no `unresolved`', async () => {
		// Three undelivered hits, one per reason the vocabulary allows:
		//   - `absent` — a hint from a relay that ANSWERED and held nothing;
		//   - `unknown` — a hint from a relay that was ASKED but did not answer;
		//   - `no_reachable_relay` — a hint from a relay never dialed.
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 3,
				hits: [
					indexHit('h-absent', 'Absent Mug', { relays_seen: ['wss://a'] }),
					indexHit('h-unknown', 'Unknown Mug', { relays_seen: ['wss://b'] }),
					indexHit('h-noreach', 'No Reach Mug', { relays_seen: ['wss://c'] }),
				],
			}),
			outcomeFrame('partial', ['wss://a'], ['wss://b']),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		expect(result.unavailable?.map((listing) => [listing.title, listing.source.verdict])).toEqual([
			['Absent Mug', 'absent'],
			['Unknown Mug', 'unknown'],
			['No Reach Mug', 'no_reachable_relay'],
		])
		// The relay list, with no wire record to read, is the hit's own hint.
		expect(result.unavailable?.map((listing) => listing.relays)).toEqual([['wss://a'], ['wss://b'], ['wss://c']])
	})

	test('an older service’s `relays` is synthesised from answered and failed, and the wire’s own is read when present', async () => {
		const older = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([JSON.stringify({ type: 'search', candidateCount: 0, hits: [] }), outcomeFrame('partial', ['wss://a'], ['wss://b'])]),
				),
			},
		)
		expect(older.relays).toEqual([
			{ relay: 'wss://a', state: 'answered' },
			{ relay: 'wss://b', state: 'failed', reason: 'socket error' },
		])

		// The new shape is read verbatim — state, asked and products included —
		// and a malformed entry is DROPPED, not handed to a renderer.
		const newer = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify({ type: 'search', candidateCount: 0, hits: [] }),
						outcomeWith({
							relaysQueried: ['wss://a', 'wss://b', 'wss://c'],
							relaysAnswered: ['wss://a'],
							relaysFailed: [],
							relays: [
								{ relay: 'wss://a', state: 'answered', asked: 4, products: 3 },
								{ relay: 'wss://b', state: 'failed', reason: 'timeout', asked: 2 },
								{ relay: 'wss://c', state: 'skipped', reason: 'over the relay budget' },
								{ relay: 'wss://bad' },
								{ state: 'answered' },
							],
						}),
					]),
				),
			},
		)
		expect(newer.relays).toEqual([
			{ relay: 'wss://a', state: 'answered', asked: 4, products: 3 },
			{ relay: 'wss://b', state: 'failed', reason: 'timeout', asked: 2 },
			{ relay: 'wss://c', state: 'skipped', reason: 'over the relay budget' },
		])
	})

	test('an `unresolved` entry with an unknown reason word is dropped — a fourth reason is never invented', async () => {
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 2,
				hits: [indexHit('gone', 'Ghost Mug', { relays_seen: ['wss://a'] }), indexHit('odd', 'Odd Mug', { relays_seen: ['wss://a'] })],
			}),
			outcomeWith({
				relaysQueried: ['wss://a'],
				relaysAnswered: ['wss://a'],
				relaysFailed: [],
				unresolved: [
					{ coordinate: `30402:${PUBKEY}:odd`, reason: 'on_a_break', relays: ['wss://a'] },
				],
			}),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		// Both rows are unavailable (neither was delivered); the bogus reason is
		// not adopted — each falls back to the client-side derivation.
		expect(result.unavailable?.map((listing) => [listing.coordinate, listing.source.verdict])).toEqual([
			[`30402:${PUBKEY}:gone`, 'absent'],
			[`30402:${PUBKEY}:odd`, 'absent'],
		])
	})

	test('the page and completeness facts come off the search frame, and absent keys stay absent', async () => {
		const withFacts = [
			JSON.stringify({
				type: 'search',
				candidateCount: 40,
				pageRows: 3,
				overflow: [{ type: 'listing' }, { type: 'seller' }],
				truncated: true,
				scanned: 30,
				hits: [indexHit('e1', 'Mug')],
			}),
			outcomeFrame('complete', ['wss://a'], []),
		]
		const stated = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(withFacts)) })
		expect(stated.candidateCount).toBe(40)
		expect(stated.pageRows).toBe(3)
		expect(stated.overflowCount).toBe(2)
		expect(stated.truncated).toBe(true)
		expect(stated.scanned).toBe(30)

		// An older frame states neither `overflow` nor the page's own count; the
		// length is the one fact it does imply, and nothing else is invented.
		const bare = [
			JSON.stringify({ type: 'search', candidateCount: 1, hits: [indexHit('e1', 'Mug')] }),
			outcomeFrame('complete', ['wss://a'], []),
		]
		const unstated = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(bare)) })
		expect(unstated.candidateCount).toBe(1)
		expect(unstated.pageRows).toBe(1)
		expect(unstated.overflowCount).toBeUndefined()
		expect(unstated.truncated).toBeUndefined()
		expect(unstated.scanned).toBeUndefined()
	})

	test('the streaming paint keeps its index rows — the demotion happens only at settle', async () => {
		// The grid must not lose a card under the cursor while the read runs: the
		// snapshot still carries the never-delivered row, and only the verdict
		// demotes it.
		const lines = [
			JSON.stringify({ type: 'search', candidateCount: 1, hits: [indexHit('ghost', 'Ghost Mug')] }),
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Different Mug') }),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const snapshots: string[][] = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{ fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: (products) => snapshots.push(products.map((product) => product.id)) },
		)

		// While streaming, the index row is on screen…
		expect(snapshots[0]).toEqual(['ghost'])
		// …at settle it is not a card.
		expect(result.products.map((product) => product.id)).toEqual(['e1'])
		expect(result.unavailable?.map((listing) => listing.title)).toEqual(['Ghost Mug'])
	})

	test('a read CUT before its verdict demotes nothing — the cards it painted stay', async () => {
		// A cut read has no verdict and no footnote: dropping its index rows at the
		// cut would make cards vanish with nowhere to name them, which is exactly
		// what "reported as incomplete" is for.
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				const encoder = new TextEncoder()
				controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'search', candidateCount: 1, hits: [indexHit('ghost', 'Ghost Mug')] })}\n`))
				controller.close() // no outcome frame: the stream was cut
			},
		})

		const error = (await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(new Response(body)), onProducts: () => {} }).catch(
			(caught: unknown) => caught,
		)) as RabbitHoleError

		expect(error.code).toBe('truncated')
		expect(error.partial?.products.map((product) => product.id)).toEqual(['ghost'])
	})
})

// ---------------------------------------------------------------------------
// The index's own mark — a listing confirmed gone from the FIRST frame
// ---------------------------------------------------------------------------

/**
 * `reachability: 'missing'` travels with every search hit: the index walked the
 * listing's OWN relays and every one that answered has dropped the revision. The
 * app must not paint such a row as findable — not while the read runs, and not at
 * settle — while a relay that DELIVERS a revision for the same address still wins
 * (the mark is a claim with a timestamp, not a veto). `unknown` and `reachable`
 * change nothing.
 */
describe('rabbitholeSearch — the index’s reachability mark', () => {
	const CHECKED_AT = 1_700_000_000_000

	test('a marked hit never paints, and is footnoted with the mark and its check time', async () => {
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 2,
				hits: [indexHit('e1', 'Index Mug'), indexHit('gone', 'Gone Mug', { reachability: 'missing', reachability_checked_at: CHECKED_AT })],
			}),
			// A relay answers for the OTHER listing only: `gone` is never delivered.
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const snapshots: string[][] = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{ fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: (products) => snapshots.push(products.map((product) => product.id)) },
		)

		// Not painted for even ONE frame — the mark is in the first frame the read
		// sees, so the card never appears only to vanish a second later.
		expect(snapshots.length).toBeGreaterThan(0)
		expect(snapshots.every((ids) => !ids.includes('gone'))).toBe(true)
		// Absent from the settled grid too…
		expect(result.products.map((product) => product.id)).toEqual(['e1'])
		// …and stated in the footnote as the INDEX's own claim, with its time —
		// not as one of the read's three reasons.
		expect(result.unavailable).toEqual([
			{
				coordinate: `30402:${PUBKEY}:gone`,
				title: 'Gone Mug',
				href: '/products/gone',
				relays: ['wss://nos.lol'],
				source: { verdict: 'index', checkedAt: CHECKED_AT },
			},
		])
	})

	test('a marked hit is footnoted even when this read asked no relay for it', async () => {
		// No `relays_seen` on the mark-driven hit and no `relay` frame at all: the
		// read's own fan-out says NOTHING about this coordinate, so the entry can
		// only come from the mark.
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [indexHit('gone', 'Gone Mug', { relays_seen: [], reachability: 'missing', reachability_checked_at: CHECKED_AT })],
			}),
			outcomeFrame('complete', [], []),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		expect(result.products).toEqual([])
		expect(result.unavailable?.map((listing) => [listing.coordinate, listing.source])).toEqual([
			[`30402:${PUBKEY}:gone`, { verdict: 'index', checkedAt: CHECKED_AT }],
		])
	})

	test('an `indexOnly` probe still names the marked listing — the mark is the frame’s fact, not the fan-out’s', async () => {
		// An `indexOnly` probe dials no relay, so an UNMARKED row stays a card
		// (demoting it would empty the read). The index's own mark is different: it
		// is a claim the frame carried, and the probe must not hide it.
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 2,
				hits: [indexHit('e1', 'Index Mug'), indexHit('gone', 'Gone Mug', { reachability: 'missing', reachability_checked_at: CHECKED_AT })],
			}),
		]

		const result = await rabbitholeSearch({ q: 'mug', indexOnly: true }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		expect(result.products.map((product) => product.id)).toEqual(['e1'])
		expect(result.unavailable?.map((listing) => [listing.title, listing.source])).toEqual([
			['Gone Mug', { verdict: 'index', checkedAt: CHECKED_AT }],
		])
	})

	test('a delivered revision overrides the mark — a card, never a footnote', async () => {
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [indexHit('gone', 'Gone Mug', { reachability: 'missing', reachability_checked_at: CHECKED_AT })],
			}),
			JSON.stringify({ type: 'event', event: productEvent('gone', 'Gone Mug') }),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const snapshots: string[][] = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{ fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: (products) => snapshots.push(products.map((product) => product.id)) },
		)

		// The card appears the moment the relay delivers it — never before…
		expect(snapshots[0]).toEqual([])
		expect(snapshots[snapshots.length - 1]).toEqual(['gone'])
		// …and the delivery wins at settle: a card, and nothing to disclose.
		expect(result.products.map((product) => product.id)).toEqual(['gone'])
		expect(result.unavailable).toEqual([])
	})

	test('a delivered payload for the mark’s ADDRESS wins, even at a different revision id', async () => {
		// The index named one revision and marked it gone; a relay returned a newer
		// one for the same `d`. Matching by event id alone would keep the mark.
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [
					indexHit('index-rev', 'Mug', { coordinate: `30402:${PUBKEY}:mug`, reachability: 'missing', reachability_checked_at: CHECKED_AT }),
				],
			}),
			JSON.stringify({
				type: 'event',
				event: {
					id: 'relay-rev',
					pubkey: PUBKEY,
					kind: 30402,
					created_at: 1_700_000_000,
					content: 'mug body',
					tags: [
						['d', 'mug'],
						['title', 'Mug'],
					],
				},
			}),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const result = await rabbitholeSearch({ q: 'mug' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		expect(result.products.map((product) => [product.id, product.eventId])).toEqual([['mug', 'relay-rev']])
		expect(result.unavailable).toEqual([])
	})

	test('an `unknown` mark changes nothing: painted while streaming, footnoted at settle with a read reason', async () => {
		// The mark says a relay could not be asked — the listing may well be
		// findable, so today's behaviour stands: a card while the read runs, and a
		// footnote at settle carrying the READ's reason, never the mark.
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [indexHit('u1', 'Maybe Mug', { reachability: 'unknown', reachability_checked_at: CHECKED_AT })],
			}),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const snapshots: string[][] = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{ fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: (products) => snapshots.push(products.map((product) => product.id)) },
		)

		// Card while streaming…
		expect(snapshots[0]).toEqual(['u1'])
		// …footnote at settle, with the read's own reason (its hint relay ANSWERED
		// and held nothing) — not an index verdict.
		expect(result.products).toEqual([])
		expect(result.unavailable?.map((listing) => [listing.title, listing.source])).toEqual([
			['Maybe Mug', { verdict: 'absent' }],
		])
	})

	test('a frame with no `reachability` at all behaves exactly as it did — an older service', async () => {
		const lines = [
			JSON.stringify({ type: 'search', candidateCount: 2, hits: [indexHit('e1', 'Index Mug'), indexHit('ghost', 'Ghost Mug')] }),
			JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const snapshots: string[][] = []
		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{ fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: (products) => snapshots.push(products.map((product) => product.id)) },
		)

		// Unchanged: both index rows paint first (the mark is absent, so nothing is
		// excluded), then the undelivered one leaves the grid at settle.
		expect(snapshots[0]).toEqual(['e1', 'ghost'])
		expect(result.products.map((product) => product.id)).toEqual(['e1'])
		expect(result.unavailable?.map((listing) => [listing.title, listing.source])).toEqual([
			['Ghost Mug', { verdict: 'absent' }],
		])
	})

	test('a listing the index marked gone states no card inside a scope row’s sample either', async () => {
		// A preview tile is a findable claim too: an undelivered sample the index
		// confirmed gone is omitted, while a sample this read DID deliver (a
		// different revision at the same address) still paints.
		const sellerPubkey = 'b'.repeat(64)
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [
					sellerHit(sellerPubkey, {
						sample: [
							indexHit('s1', 'Gone Bowl', {
								pubkey: sellerPubkey,
								coordinate: `30402:${sellerPubkey}:s1`,
								reachability: 'missing',
								reachability_checked_at: CHECKED_AT,
							}),
							indexHit('s2', 'Delivered Bowl', {
								pubkey: sellerPubkey,
								coordinate: `30402:${sellerPubkey}:s2`,
								reachability: 'missing',
								reachability_checked_at: CHECKED_AT,
							}),
						],
					}),
				],
			}),
			JSON.stringify({
				type: 'event',
				event: {
					id: 'delivered-s2',
					pubkey: sellerPubkey,
					kind: 30402,
					created_at: 1_700_000_000,
					content: 'body',
					tags: [
						['d', 's2'],
						['title', 'Delivered Bowl'],
						['image', 'https://cdn.example/bowl.png'],
					],
				},
			}),
			outcomeFrame('complete', ['wss://nos.lol'], []),
		]

		const result = await rabbitholeSearch({ q: 'bowl' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)), onProducts: () => {} })

		const scopeRow = (result.rows ?? []).find((row) => row.kind === 'scope')
		if (scopeRow?.kind !== 'scope') throw new Error('expected a seller scope row')
		expect(scopeRow.products.map((product) => [product.id, product.image])).toEqual([['s2', 'https://cdn.example/bowl.png']])
	})
})

// ---------------------------------------------------------------------------
// The interleaved page — a scope row beside its listing rows
// ---------------------------------------------------------------------------

/** A SELLER scope hit as the service states it: a heading, its populations, and its own sample listings. */
function sellerHit(pubkey: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: 'seller',
		pubkey,
		name: 'kiln',
		display_name: 'Kiln & Co',
		listing_count: 12,
		product_count: 3,
		...overrides,
	}
}

describe('rabbitholeSearch — the interleaved page', () => {
	test('states the rows in the frame’s own order: a listing, a seller, a category', async () => {
		const sellerPubkey = 'b'.repeat(64)
		const frame = {
			type: 'search',
			candidateCount: 3,
			hits: [
				indexHit('e1', 'Index Mug'),
				sellerHit(sellerPubkey, { sample: [indexHit('s1', 'Sample Bowl'), indexHit('s2', 'Sample Plate')] }),
				{ type: 'category', title: 'pottery', category_top: 'home', count: 40, sample: [indexHit('c1', 'Category Bowl')] },
			],
		}

		const result = await rabbitholeSearch(
			{ q: 'pottery' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify(frame),
						// The listing's real payload lands, so the row must show the
						// ENRICHED product (`stock` is not on the slim hit at all).
						JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		const rows = result.rows ?? []
		expect(rows.map((row) => row.kind)).toEqual(['product', 'scope', 'scope'])

		const [listingRow, sellerRow, categoryRow] = rows
		if (listingRow?.kind !== 'product') throw new Error('expected a product row first')
		// The row IS the settled product — the same object, not a second mapping
		// of the same hit: the family collapse, the coordinate dedupe and the
		// payload's enrichment all survive into the page.
		expect(listingRow.product).toBe(result.products[0])
		expect(listingRow.product).toMatchObject({ eventId: 'e1', title: 'Index Mug', stock: '3' })

		if (sellerRow?.kind !== 'scope') throw new Error('expected a seller scope row')
		expect(sellerRow).toMatchObject({
			scope: 'seller',
			title: 'Kiln & Co',
			href: `/profile/${sellerPubkey}`,
			// The seller row carries the key its kind-0 identity is resolved from.
			pubkey: sellerPubkey,
			count: 12,
		})
		// The row's cards are its OWN sample, in the sample's own order.
		expect(sellerRow.products.map((product) => product.id)).toEqual(['s1', 's2'])

		if (categoryRow?.kind !== 'scope') throw new Error('expected a category scope row')
		expect(categoryRow).toMatchObject({ scope: 'category', title: 'pottery', count: 40 })
		// A category is not a key, so it carries no pubkey.
		expect(categoryRow.pubkey).toBeUndefined()
		expect(categoryRow.products.map((product) => product.id)).toEqual(['c1'])
	})

	test('a listing hit the settled read folded away (a family child) states no extra row', async () => {
		const address = `30402:${PUBKEY}:trail-runner`
		const parent: NostrEventLike = {
			id: 'family-parent',
			pubkey: PUBKEY,
			kind: 30402,
			created_at: 1_700_000_000,
			content: '',
			tags: [
				['d', 'trail-runner'],
				['type', 'variable'],
				['title', 'Trail Runner'],
				['price', '100', 'SATS'],
			],
		}
		const child: NostrEventLike = {
			id: 'family-child-42',
			pubkey: PUBKEY,
			kind: 30402,
			created_at: 1_700_000_000,
			content: '',
			tags: [
				['d', 'trail-runner-42'],
				['type', 'variation'],
				['a', address],
				['spec', 'size', '42'],
				['title', 'Trail Runner 42'],
				['price', '100', 'SATS'],
			],
		}
		const frame = {
			type: 'search',
			candidateCount: 2,
			hits: [
				indexHit('family-parent', 'Trail Runner', { coordinate: `30402:${PUBKEY}:trail-runner` }),
				indexHit('family-child-42', 'Trail Runner 42', { coordinate: `30402:${PUBKEY}:trail-runner-42` }),
			],
		}

		const result = await rabbitholeSearch(
			{ q: 'trail runner' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify(frame),
						JSON.stringify({ type: 'event', event: child }),
						JSON.stringify({ type: 'event', event: parent }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		// One family is ONE row, and its child's hit states no second card.
		expect(result.products).toHaveLength(1)
		expect(result.rows?.map((row) => row.kind)).toEqual(['product'])
		expect(result.rows?.[0]).toMatchObject({ kind: 'product', product: { id: 'trail-runner', familyRole: 'parent' } })
	})

	test('a scope’s sample cards are mapped from the sample — nothing can enrich a sample', async () => {
		const sellerPubkey = 'b'.repeat(64)
		const frame = {
			type: 'search',
			candidateCount: 1,
			// The seller's sample listings are never delivered as `event` frames:
			// there is no payload to enrich them with, so each is mapped from its
			// own hit, through the same restatement the mapper reads.
			hits: [sellerHit(sellerPubkey, { name: null, display_name: null, sample: [indexHit('s1', 'Sample Bowl')] })],
		}

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{ fetchImpl: fetchReturning(ndjsonResponse([JSON.stringify(frame), outcomeFrame('complete', ['wss://nos.lol'], [])])) },
		)

		const [sellerRow] = result.rows ?? []
		if (sellerRow?.kind !== 'scope') throw new Error('expected a seller scope row')

		expect(sellerRow.products[0]).toMatchObject({
			id: 's1',
			eventId: 's1',
			title: 'Sample Bowl',
			price: 2500,
			currency: 'SATS',
			categories: ['pottery'],
			relays: ['wss://nos.lol'],
		})
		// No name from the index: the heading falls back to the app's short-npub label.
		expect(sellerRow.title).toBe(formatPubkeyShort(sellerPubkey))
	})

	test('omits a scope row with no products, and keeps one that has a sample', async () => {
		const profileOnlySeller = 'b'.repeat(64)
		const stockedSeller = 'd'.repeat(64)
		const frame = {
			type: 'search',
			candidateCount: 3,
			hits: [
				indexHit('e1', 'Index Mug'),
				// The live shape of a profile-only match: the seller is in the
				// profile index, holds no listing there, and the frame states no
				// sample — rendering it would be a heading with nothing under it.
				sellerHit(profileOnlySeller, { name: 'profile-only', display_name: null, listing_count: 0, sample: [] }),
				sellerHit(stockedSeller, { name: 'stocked', display_name: null, sample: [indexHit('s1', 'Sample Bowl')] }),
			],
		}

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify(frame),
						JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		// The neighbouring listing row still renders; the sample-less seller is
		// not a row at all; the seller that HAS a sample keeps its row.
		expect(result.rows?.map((row) => row.kind)).toEqual(['product', 'scope'])
		expect(result.rows?.[0]).toMatchObject({ kind: 'product', product: { eventId: 'e1' } })
		expect(result.rows?.[1]).toMatchObject({
			kind: 'scope',
			scope: 'seller',
			title: 'stocked',
			href: `/profile/${stockedSeller}`,
		})
	})

	test('a seller row states the service’s product count, and no other scope does', async () => {
		// A seller's `listing_count` counts listing coordinates, so a shop that
		// publishes one listing per size states hundreds for a handful of products
		// (measured live: 344 listings, 25 products). The row carries both numbers;
		// a collection or a category has no such split and carries none.
		const sellerPubkey = 'b'.repeat(64)
		const frame = {
			type: 'search',
			candidateCount: 3,
			hits: [
				sellerHit(sellerPubkey, { listing_count: 344, product_count: 25, sample: [indexHit('s1', 'Sample Bowl')] }),
				{ type: 'collection', title: 'Kiln & Co', d_tag: 'kiln', count: 9, sample: [indexHit('c1', 'Collection Bowl')] },
				{ type: 'category', title: 'pottery', category_top: 'home', count: 40, sample: [indexHit('g1', 'Category Bowl')] },
			],
		}

		const result = await rabbitholeSearch(
			{ q: 'bowl' },
			{ fetchImpl: fetchReturning(ndjsonResponse([JSON.stringify(frame), outcomeFrame('complete', ['wss://nos.lol'], [])])) },
		)

		const scopes = result.rows?.filter((row) => row.kind === 'scope') ?? []
		expect(scopes[0]).toMatchObject({ scope: 'seller', count: 344, productCount: 25 })
		expect(scopes[1]).toMatchObject({ scope: 'collection' })
		expect(scopes[1]).not.toHaveProperty('productCount')
		expect(scopes[2]).not.toHaveProperty('productCount')
	})

	test('a scope row absorbs the listings it previews — no duplicate single slots', async () => {
		// The live defect: the service did not collapse this seller's listings
		// into its row, so the frame carried the row AND the same three listings.
		// The page opened with six cards for three products, three titles twice.
		const sellerPubkey = 'b'.repeat(64)
		const previewed = ['p1', 'p2', 'p3']
		const frame = {
			type: 'search',
			candidateCount: 4,
			hits: [
				sellerHit(sellerPubkey, {
					sample: previewed.map((id) => indexHit(id, `Previewed ${id}`)),
				}),
				...previewed.map((id) => indexHit(id, `Previewed ${id}`)),
			],
		}

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify(frame),
						...previewed.map((id) => JSON.stringify({ type: 'event', event: productEvent(id, `Previewed ${id}`) })),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		// All three settled as products…
		expect(result.products.map((product) => product.id)).toEqual(previewed)
		// …and the page draws them ONCE: inside the seller row, with no single
		// slot repeating them.
		expect(result.rows?.map((row) => row.kind)).toEqual(['scope'])
		const [sellerRow] = result.rows ?? []
		if (sellerRow?.kind !== 'scope') throw new Error('expected a seller scope row')
		expect(sellerRow.products.map((product) => product.id)).toEqual(previewed)
	})

	test('a listing hit no scope row previews still yields its product row', async () => {
		const sellerPubkey = 'b'.repeat(64)
		const frame = {
			type: 'search',
			candidateCount: 3,
			hits: [
				sellerHit(sellerPubkey, { sample: [indexHit('s1', 'Sample Bowl'), indexHit('s2', 'Sample Plate')] }),
				indexHit('s1', 'Sample Bowl'),
				indexHit('s2', 'Sample Plate'),
				indexHit('e9', 'Standalone Mug'),
			],
		}

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify(frame),
						JSON.stringify({ type: 'event', event: productEvent('s1', 'Sample Bowl') }),
						JSON.stringify({ type: 'event', event: productEvent('s2', 'Sample Plate') }),
						JSON.stringify({ type: 'event', event: productEvent('e9', 'Standalone Mug') }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		// The two previewed listings stay inside the row; the listing no row
		// previews keeps the single slot the service ranked it at.
		expect(result.rows?.map((row) => row.kind)).toEqual(['scope', 'product'])
		expect(result.rows?.[0]).toMatchObject({ kind: 'scope', scope: 'seller' })
		expect(result.rows?.[1]).toMatchObject({ kind: 'product', product: { eventId: 'e9' } })
	})

	test('one listing address stated by two hits yields ONE product row', async () => {
		// The index holds more than one document per listing address (an edit is a
		// new event id at the same coordinate). Measured on `q=art`: the page
		// showed the same product URL three times.
		const coordinate = `30402:${PUBKEY}:barattolo-419`
		const edition = (id: string, createdAt: number): NostrEventLike => ({
			id,
			pubkey: PUBKEY,
			kind: 30402,
			created_at: createdAt,
			content: '',
			tags: [
				['d', 'barattolo-419'],
				['title', 'Topinambur Sott’Olio'],
				['price', '2500', 'SATS'],
			],
		})
		const older = edition('v1', 1_700_000_000)
		const newer = edition('v2', 1_700_000_100)
		const frame = {
			type: 'search',
			candidateCount: 2,
			hits: [indexHit('v1', 'Topinambur Sott’Olio', { coordinate }), indexHit('v2', 'Topinambur Sott’Olio', { coordinate })],
		}

		const result = await rabbitholeSearch(
			{ q: 'art' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify(frame),
						JSON.stringify({ type: 'event', event: older }),
						JSON.stringify({ type: 'event', event: newer }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		// One settled product (the pipeline dedupes by coordinate)…
		expect(result.products.map((product) => product.eventId)).toEqual(['v2'])
		// …and one row for it, not one per index document.
		expect(result.rows?.map((row) => row.kind)).toEqual(['product'])
		expect(result.rows?.[0]).toMatchObject({ kind: 'product', product: { id: 'barattolo-419', eventId: 'v2' } })
	})

	test('a delivered payload the frame never named still yields a product row, after the frame’s own', async () => {
		// `products` is the union of the index's page and the relay payloads the
		// index did not name; the indicator counts that union, so the grid must
		// state it too.
		const frame = { type: 'search', candidateCount: 1, hits: [indexHit('e1', 'Index Mug')] }

		const result = await rabbitholeSearch(
			{ q: 'mug' },
			{
				fetchImpl: fetchReturning(
					ndjsonResponse([
						JSON.stringify(frame),
						JSON.stringify({ type: 'event', event: productEvent('e1', 'Index Mug') }),
						JSON.stringify({ type: 'event', event: productEvent('stray', 'Unnamed Mug') }),
						outcomeFrame('complete', ['wss://nos.lol'], []),
					]),
				),
			},
		)

		expect(result.products.map((product) => product.eventId)).toEqual(['e1', 'stray'])
		// The frame's own rows first; the listing the frame never named is stated
		// after them, where the settled read already put it.
		expect(result.rows?.map((row) => row.kind)).toEqual(['product', 'product'])
		expect(result.rows?.map((row) => (row.kind === 'product' ? row.product.eventId : null))).toEqual(['e1', 'stray'])
		// Nothing lost, nothing twice.
		expect(result.rows).toHaveLength(result.products.length)
	})
})

// ---------------------------------------------------------------------------
// The spacing rule — how far apart a scope card sits in the results grid
// ---------------------------------------------------------------------------

/** A product row for the spacing fixtures: a real mapped product, the shape the composer states. */
function productRow(id: string): BrowseSearchRow {
	return { kind: 'product', product: mapProduct(productEvent(id, `Product ${id}`))! }
}

/** `count` product rows, ids `<prefix>1..count` — the grid rows the spacing rule counts. */
function productRows(prefix: string, count: number): BrowseSearchRow[] {
	return Array.from({ length: count }, (_, index) => productRow(`${prefix}${index + 1}`))
}

/** A scope row for the spacing fixtures: a seller bucket with one sample card. */
function scopeRow(id: string): BrowseSearchRow {
	return {
		kind: 'scope',
		scope: 'seller',
		title: id,
		href: `/profile/${id}`,
		count: 1,
		products: [mapProduct(productEvent(`${id}-sample`, `Sample ${id}`))!],
	}
}

/** A row's identity in the spacing assertions: a product's id, or a scope's title. */
function rowKey(row: BrowseSearchRow): string {
	return row.kind === 'product' ? row.product.id : row.title
}

describe('spaceScopeRows — the grid spacing rule', () => {
	test('states the rule in GRID ROWS: 3 before the first scope card, 2 between any two', () => {
		expect(SCOPE_ROWS_BEFORE_FIRST).toBe(3)
		expect(SCOPE_ROWS_BETWEEN).toBe(2)
	})

	test('places the first scope card only after 3 grid rows of products — 9 cards at 3 columns, 3 at 1', () => {
		const oneColumn = [...productRows('p', 3), scopeRow('s1')]
		expect(spaceScopeRows(oneColumn, 1).map(rowKey)).toEqual(['p1', 'p2', 'p3', 's1'])
		// One grid row short at 1 column is pushed down to the end of the page:
		// there is no fourth product for it to wait behind.
		expect(spaceScopeRows([...productRows('p', 2), scopeRow('s1')], 1).map(rowKey)).toEqual(['p1', 'p2', 's1'])

		const threeColumns = [...productRows('p', 9), scopeRow('s1')]
		const spaced = spaceScopeRows(threeColumns, 3)
		expect(spaced.map(rowKey)).toEqual([...productRows('p', 9).map(rowKey), 's1'])
		// The very row object, in the very place: nothing re-created on the way.
		expect(spaced.at(-1)).toBe(threeColumns[9]!)
	})

	test('pushes an early scope card down to the first position its gap allows — the measured case', () => {
		// Live on `q=bitcoin` at 3 columns, every scope card of the frame arrived
		// before the products, and the page rendered all four consecutively after
		// 96 products (gaps [96, 0, 0, 0]). A card stated too early must take its
		// place where the grid can hold it instead of piling up at the bottom.
		const early = [scopeRow('s1'), ...productRows('p', 9)]
		const spaced = spaceScopeRows(early, 3)
		expect(spaced.map(rowKey)).toEqual([...productRows('p', 9).map(rowKey), 's1'])
		expect(spaced.findIndex((row) => rowKey(row) === 's1')).toBe(9)
		expect(spaced.at(-1)).toBe(early[0])

		// Two early cards: one after 9 products, the next after 6 more — the
		// counter resets on each placement, so the second card does not ride the
		// first one's surplus.
		const two = [scopeRow('s1'), ...productRows('p', 9), scopeRow('s2'), ...productRows('q', 6)]
		const pushed = spaceScopeRows(two, 3)
		expect(pushed.findIndex((row) => rowKey(row) === 's1')).toBe(9)
		// `s2` sits after the sixth product of the gap (index 15), so exactly 6
		// products separate the two cards — 2 grid rows at 3 columns.
		expect(pushed.findIndex((row) => rowKey(row) === 's2')).toBe(16)
		expect(pushed.slice(10, 16).map(rowKey)).toEqual(productRows('q', 6).map(rowKey))
		expect(pushed.map(rowKey)).toEqual([
			...productRows('p', 9).map(rowKey),
			's1',
			...productRows('q', 6).map(rowKey),
			's2',
		])
		// A page that RUNS OUT of products still states the card — after the last
		// product row, never dropped.
		const short = [scopeRow('s1'), ...productRows('p', 9), scopeRow('s2'), ...productRows('q', 3)]
		const trailing = spaceScopeRows(short, 3)
		expect(trailing.findIndex((row) => rowKey(row) === 's1')).toBe(9)
		expect(trailing.at(-1)).toBe(short[10])
		expect(trailing).toHaveLength(short.length)
	})

	test('keeps two scope cards 2 grid rows apart — 6 products at 3 columns, 2 at 1', () => {
		const threeColumns = [...productRows('a', 9), scopeRow('s1'), ...productRows('b', 6), scopeRow('s2')]
		expect(spaceScopeRows(threeColumns, 3).map(rowKey)).toEqual([
			...productRows('a', 9).map(rowKey),
			's1',
			...productRows('b', 6).map(rowKey),
			's2',
		])

		const oneColumn = [...productRows('a', 3), scopeRow('s1'), ...productRows('b', 2), scopeRow('s2')]
		expect(spaceScopeRows(oneColumn, 1).map(rowKey)).toEqual([...productRows('a', 3).map(rowKey), 's1', ...productRows('b', 2).map(rowKey), 's2'])
	})

	test('a second scope card one grid row short is pushed down past the product that fills its gap', () => {
		const page = [...productRows('a', 9), scopeRow('s1'), ...productRows('b', 5), scopeRow('s2'), productRow('c1'), productRow('c2')]
		// 5 products are 1 grid row short of 2 rows at 3 columns: `s2` waits for the
		// next product and takes its place right after it — not after the last one.
		expect(spaceScopeRows(page, 3).map(rowKey)).toEqual([
			...productRows('a', 9).map(rowKey),
			's1',
			...productRows('b', 5).map(rowKey),
			'c1',
			's2',
			'c2',
		])
		// The same page at 1 column holds in place: 5 products are 5 rows there.
		expect(spaceScopeRows(page, 1).map(rowKey)).toEqual([
			...productRows('a', 9).map(rowKey),
			's1',
			...productRows('b', 5).map(rowKey),
			's2',
			'c1',
			'c2',
		])
	})

	test('a scope card that opens the page is pushed down, never dropped', () => {
		const page = [scopeRow('s1'), productRow('p1'), productRow('p2'), productRow('p3')]
		// Nothing precedes it, so it cannot open the page: it waits and takes the
		// first place the gap allows — here, after the third product.
		const spaced = spaceScopeRows(page, 1)
		expect(spaced.map(rowKey)).toEqual(['p1', 'p2', 'p3', 's1'])
		expect(spaced).toHaveLength(page.length)
		expect(spaced.at(-1)).toBe(page[0])
	})

	test('a waiting scope card is never overtaken — the scope rows keep their frame order', () => {
		// Both cards arrive before any product, in frame order. `s2` must not jump
		// ahead of `s1`, and one placement at a time means the page runs out of
		// products before `s2`'s own 2 rows are there.
		const page = [scopeRow('s1'), scopeRow('s2'), ...productRows('p', 3)]
		const spaced = spaceScopeRows(page, 1)
		expect(spaced.map(rowKey)).toEqual(['p1', 'p2', 'p3', 's1', 's2'])
		expect(spaced.indexOf(page[0]!)).toBeLessThan(spaced.indexOf(page[1]!))
	})

	test('treats a column count below 1 as 1 — an unmeasured grid still spaces', () => {
		const page = [...productRows('p', 3), scopeRow('s1')]
		expect(spaceScopeRows(page, 0).map(rowKey)).toEqual(['p1', 'p2', 'p3', 's1'])
		expect(spaceScopeRows(page, -2).map(rowKey)).toEqual(spaceScopeRows(page, 1).map(rowKey))
	})

	test('never drops or duplicates a row — the page comes back permuted', () => {
		const page = [scopeRow('s1'), productRow('p1'), productRow('p2'), scopeRow('s2'), productRow('p3'), productRow('p4')]
		const spaced = spaceScopeRows(page, 2)
		expect(spaced).toHaveLength(page.length)
		// Identity, not equality: the same row objects, each exactly once.
		expect(new Set(spaced).size).toBe(page.length)
		// The composer never loses a product row: every card is here, in its own
		// order, whether or not a scope card could take its place.
		expect(spaced.filter((row) => row.kind === 'product')).toEqual(page.filter((row) => row.kind === 'product'))
		expect(spaced.filter((row) => row.kind === 'scope')).toEqual(page.filter((row) => row.kind === 'scope'))
	})
})

// ---------------------------------------------------------------------------
// The `search` frame's own summary: the buckets, and the index's restated rows
// ---------------------------------------------------------------------------

describe('rabbitholeSearch — the frame’s buckets and index rows', () => {
	test('states the frame’s buckets, validated entry by entry', async () => {
		// The wire is untrusted and the field is additive: a fourth dimension, a
		// missing count and a null entry are DROPPED — one bad entry never costs
		// the caller the rest of the list.
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 3,
				hits: [indexHit('e1', 'Index Mug')],
				buckets: [
					{ dimension: 'category_tags', value: 'bitcoin', count: 438, share: 0.0876 },
					{ dimension: 'seller', value: PUBKEY, count: 1661, share: 0.33, label: 'a…' },
					{ dimension: 'fourth_kind', value: 'nope', count: 1, share: 0.1 },
					{ dimension: 'category_tags', value: 'no-count' },
					null,
				],
			}),
		]

		const result = await rabbitholeSearch({ q: 'mug', indexOnly: true }, { fetchImpl: fetchReturning(ndjsonResponse(lines)) })

		expect(result.buckets).toEqual([
			{ dimension: 'category_tags', value: 'bitcoin', count: 438, share: 0.0876 },
			{ dimension: 'seller', value: PUBKEY, count: 1661, share: 0.33, label: 'a…' },
		])
	})

	test('a frame that states no buckets (an older service) leaves the list empty — never invented', async () => {
		const lines = [JSON.stringify({ type: 'search', candidateCount: 1, hits: [indexHit('e1', 'Index Mug')] })]

		const result = await rabbitholeSearch({ q: 'mug', indexOnly: true }, { fetchImpl: fetchReturning(ndjsonResponse(lines)) })

		expect(result.buckets).toEqual([])
	})

	test('an indexOnly probe states the index’s OWN rows as events, having dialed no relay', async () => {
		const lines = [
			JSON.stringify({
				type: 'search',
				candidateCount: 1,
				hits: [indexHit('e1', 'Index Mug', { image_url: 'https://example.test/mug.png' })],
			}),
		]

		// No `onProducts`: this is a caller that reads the INDEX's answer, not one
		// painting a live grid. A relay payload is still not invented for it.
		const result = await rabbitholeSearch({ q: 'mug', indexOnly: true }, { fetchImpl: fetchReturning(ndjsonResponse(lines)) })

		expect(result.events).toEqual([])
		expect(result.indexEvents.map((event) => event.id)).toEqual(['e1'])
		expect(result.indexEvents[0]?.tags).toContainEqual(['image', 'https://example.test/mug.png'])
	})
})
