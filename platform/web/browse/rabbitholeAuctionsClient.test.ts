/**
 * platform/web/browse/rabbitholeAuctionsClient.test.ts — the auction-lots client.
 *
 * Tests against a stubbed `fetch` (no network): the NDJSON contract the service
 * states (a summary frame, then the terminal `outcome`), the frame parser's own
 * tolerance (an unknown frame type is ignored, a hit with no coordinate is
 * dropped, a non-string relay is filtered out), the chunk-boundary cases a real
 * stream exercises (a frame split mid-line across reads, several frames in one
 * chunk), and the failure paths (an HTTP-level failure, an unreachable fetch, a
 * mid-stream `error` frame, a stream that ended without its terminal frame, a
 * stalled read that outlives the deadline).
 */

import { describe, expect, test } from 'bun:test'
import {
	clampAuctionLimit,
	mapAuctionSummary,
	parseAuctionStreamFrame,
	rabbitholeAuctionsSearch,
	RabbitHoleAuctionsError,
	RABBITHOLE_AUCTIONS_LIMITS,
} from './rabbitholeAuctionsClient'

const SELLER = 'a'.repeat(64)
const COORDINATE = `1440:${SELLER}:lot-1`

/** One wire hit, exactly as the service states it (`toAuctionHit`). */
function wireHit(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: 'auction',
		coordinate: COORDINATE,
		rootEventId: 'r'.repeat(64),
		seller: SELLER,
		title: 'Sealed Charizard',
		imageUrl: 'https://cdn.test/lot-1.png',
		startingBid: 1000,
		topBidTotal: 2500,
		bidCount: 3,
		admittedCount: 2,
		createAdmitted: true,
		endsAt: 1_800_000_000,
		createDerivedEndsAt: null,
		verdict: null,
		verdictCount: 0,
		updatedAt: 1_700_000_000,
		version: 4,
		relaysSeen: ['wss://relay.test'],
		...overrides,
	}
}

function summaryLine(hits: unknown[], overrides: Record<string, unknown> = {}): string {
	return JSON.stringify({ type: 'auction', configHash: 'hash-1', query: 'card', count: hits.length, hits, searchTimeMs: 12, ...overrides })
}

function outcomeLine(): string {
	return JSON.stringify({
		type: 'outcome',
		status: 'complete',
		outcome: {
			relaysQueried: [],
			relaysAnswered: [],
			relaysFailed: [],
			deadlineHit: false,
			eventsDelivered: 1,
			eventsDeduped: 0,
			eventsExpired: 0,
			elapsedMs: 41,
		},
	})
}

/** A `fetch` stub returning a canned NDJSON `Response` body. */
function fetchReturning(response: Response): typeof fetch {
	return (async () => response) as unknown as typeof fetch
}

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

/** A stream that hands out the given strings as separate chunks, one per read. */
function chunkedResponse(chunks: string[]): Response {
	const encoder = new TextEncoder()
	let produced = 0
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (produced >= chunks.length) {
				controller.close()
				return
			}
			controller.enqueue(encoder.encode(chunks[produced]))
			produced++
		},
	})
	return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } })
}

// ---------------------------------------------------------------------------
// The frame parser
// ---------------------------------------------------------------------------

describe('parseAuctionStreamFrame — the frame parser', () => {
	test('a summary frame becomes a typed page, hit by hit', () => {
		const frame = parseAuctionStreamFrame(JSON.parse(summaryLine([wireHit()])))

		expect(frame).toEqual({
			type: 'auction',
			configHash: 'hash-1',
			query: 'card',
			count: 1,
			searchTimeMs: 12,
			hits: [
				{
					coordinate: COORDINATE,
					rootEventId: 'r'.repeat(64),
					seller: SELLER,
					title: 'Sealed Charizard',
					imageUrl: 'https://cdn.test/lot-1.png',
					startingBid: 1000,
					topBidTotal: 2500,
					bidCount: 3,
					admittedCount: 2,
					createAdmitted: true,
					endsAt: 1_800_000_000,
					createDerivedEndsAt: null,
					verdict: null,
					verdictCount: 0,
					updatedAt: 1_700_000_000,
					version: 4,
					relaysSeen: ['wss://relay.test'],
				},
			],
		})
	})

	test('a hit with no coordinate is dropped, never surfaced as a nameless lot', () => {
		const hit = wireHit({ coordinate: undefined })
		expect(mapAuctionSummary(hit)).toBeUndefined()

		const frame = parseAuctionStreamFrame(JSON.parse(summaryLine([wireHit(), hit], { count: 2 })))
		expect(frame?.type).toBe('auction')
		if (frame?.type !== 'auction') throw new Error('expected a summary frame')
		// The engine's own total is kept even though one hit could not be stated.
		expect(frame.count).toBe(2)
		expect(frame.hits.map((auction) => auction.coordinate)).toEqual([COORDINATE])
	})

	test('a hit marked as another kind of row is not an auction', () => {
		expect(mapAuctionSummary(wireHit({ type: 'seller' }))).toBeUndefined()
		// An absent marker is still a lot: the coordinate is the identity.
		expect(mapAuctionSummary(wireHit({ type: undefined }))?.coordinate).toBe(COORDINATE)
	})

	test('every field is normalised, and relaysSeen keeps only strings', () => {
		const auction = mapAuctionSummary({
			coordinate: COORDINATE,
			relaysSeen: ['wss://relay.test', 7, null],
		})

		expect(auction).toEqual({
			coordinate: COORDINATE,
			rootEventId: '',
			seller: '',
			title: '',
			imageUrl: null,
			startingBid: null,
			topBidTotal: null,
			bidCount: 0,
			admittedCount: 0,
			createAdmitted: false,
			endsAt: null,
			createDerivedEndsAt: null,
			verdict: null,
			verdictCount: 0,
			updatedAt: 0,
			version: 0,
			relaysSeen: ['wss://relay.test'],
		})
	})

	test('a count the engine did not state falls back to the page length', () => {
		const frame = parseAuctionStreamFrame(JSON.parse(summaryLine([wireHit()], { count: undefined })))
		expect(frame?.type).toBe('auction')
		if (frame?.type !== 'auction') throw new Error('expected a summary frame')
		expect(frame.count).toBe(1)
	})

	test('the terminal frame carries the service wall-clock', () => {
		expect(parseAuctionStreamFrame(JSON.parse(outcomeLine()))).toEqual({ type: 'outcome', status: 'complete', elapsedMs: 41 })
		expect(parseAuctionStreamFrame({ type: 'outcome' })).toEqual({ type: 'outcome', status: 'complete', elapsedMs: 0 })
	})

	test('an error frame is a frame, and an unknown type is ignored', () => {
		expect(parseAuctionStreamFrame({ type: 'error', message: 'boom', code: 'internal' })).toEqual({
			type: 'error',
			message: 'boom',
			code: 'internal',
		})
		expect(parseAuctionStreamFrame({ type: 'relay', relay: 'wss://relay.test' })).toBeUndefined()
		expect(parseAuctionStreamFrame({ hits: [] })).toBeUndefined()
		expect(parseAuctionStreamFrame('{"type":"auction"}')).toBeUndefined()
		expect(parseAuctionStreamFrame(null)).toBeUndefined()
	})
})

// ---------------------------------------------------------------------------
// The streamed read
// ---------------------------------------------------------------------------

describe('rabbitholeAuctionsSearch', () => {
	test('POSTs the request to <base>/auctions and maps both frames', async () => {
		let forwardedUrl = ''
		let forwardedBody: string | null = null
		let forwardedMethod = ''
		const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
			forwardedUrl = String(input)
			forwardedMethod = init?.method ?? 'GET'
			forwardedBody = typeof init?.body === 'string' ? init.body : null
			return ndjsonResponse([summaryLine([wireHit()]), outcomeLine()])
		}) as unknown as typeof fetch

		const result = await rabbitholeAuctionsSearch(
			{ q: 'card', filters: ['verdict = null'], sort: ['endsAt:asc'] },
			{ fetchImpl, baseUrl: '/api/auction-search/' },
		)

		// The trailing slash on the base is stripped, never doubled.
		expect(forwardedUrl).toBe('/api/auction-search/auctions')
		expect(forwardedMethod).toBe('POST')
		expect(JSON.parse(forwardedBody ?? '')).toEqual({
			q: 'card',
			limit: RABBITHOLE_AUCTIONS_LIMITS.defaultLimit,
			filters: ['verdict = null'],
			sort: ['endsAt:asc'],
		})
		const expected = mapAuctionSummary(wireHit())
		if (!expected) throw new Error('the fixture hit must map to a lot')
		expect(result).toEqual({
			auctions: [expected],
			count: 1,
			query: 'card',
			searchTimeMs: 12,
			configHash: 'hash-1',
			elapsedMs: 41,
		})
	})

	test('an empty query is a browse of the open lots, and states the default page', async () => {
		let forwardedBody = ''
		const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
			forwardedBody = String(init?.body)
			return ndjsonResponse([summaryLine([]), outcomeLine()])
		}) as unknown as typeof fetch

		const result = await rabbitholeAuctionsSearch({}, { fetchImpl })

		expect(JSON.parse(forwardedBody)).toEqual({ q: '', limit: RABBITHOLE_AUCTIONS_LIMITS.defaultLimit })
		expect(result.auctions).toEqual([])
	})

	test('a frame split mid-line across reads is reassembled', async () => {
		const lines = `${summaryLine([wireHit(), wireHit({ coordinate: `1440:${SELLER}:lot-2` })])}\n${outcomeLine()}\n`
		// Cut every line into three chunks that land on arbitrary boundaries.
		const cuts = [7, 31, 96, 140, 210].filter((at) => at < lines.length)
		const chunks: string[] = []
		let cursor = 0
		for (const at of cuts) {
			chunks.push(lines.slice(cursor, at))
			cursor = at
		}
		chunks.push(lines.slice(cursor))

		const result = await rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl: fetchReturning(chunkedResponse(chunks)) })

		expect(result.auctions.map((auction) => auction.coordinate)).toEqual([COORDINATE, `1440:${SELLER}:lot-2`])
		expect(result.elapsedMs).toBe(41)
	})

	test('several frames delivered in one chunk are all dispatched', async () => {
		const result = await rabbitholeAuctionsSearch(
			{ q: 'card' },
			{ fetchImpl: fetchReturning(chunkedResponse([`${summaryLine([wireHit()])}\n${outcomeLine()}\n`])) },
		)

		expect(result.count).toBe(1)
		expect(result.query).toBe('card')
	})

	test('a final line without its newline is still dispatched', async () => {
		const result = await rabbitholeAuctionsSearch(
			{ q: 'card' },
			{ fetchImpl: fetchReturning(chunkedResponse([`${summaryLine([wireHit()])}\n${outcomeLine()}`])) },
		)

		expect(result.elapsedMs).toBe(41)
	})

	test('a mid-stream error frame is a stream-error, not an HTTP status', async () => {
		const lines = [summaryLine([wireHit()]), JSON.stringify({ type: 'error', message: 'index unavailable', code: 'internal' })]

		await expect(rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl: fetchReturning(ndjsonResponse(lines)) })).rejects.toMatchObject({
			name: 'RabbitHoleAuctionsError',
			code: 'stream-error',
		})
	})

	test('a malformed NDJSON line is a stream-error', async () => {
		await expect(
			rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl: fetchReturning(ndjsonResponse(['not json'])) }),
		).rejects.toMatchObject({ code: 'stream-error' })
	})

	test('a stream that ended without its terminal frame is truncated', async () => {
		await expect(
			rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl: fetchReturning(chunkedResponse([`${summaryLine([wireHit()])}\n`])) }),
		).rejects.toMatchObject({ code: 'truncated' })
	})

	test('a completed stream with no summary frame is truncated — never an empty page', async () => {
		await expect(
			rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl: fetchReturning(ndjsonResponse([outcomeLine()])) }),
		).rejects.toMatchObject({ code: 'truncated' })
	})

	test('a stalled body read that outlives the deadline rejects with code timeout', async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(`${summaryLine([wireHit()])}\n`))
				// Never close: the next read hangs until the deadline cancels it.
			},
		})
		await expect(
			rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl: fetchReturning(new Response(body)), timeoutMs: 40 }),
		).rejects.toMatchObject({ code: 'timeout' })
	})

	test('a caller abort propagates as-is, not as a read failure', async () => {
		const controller = new AbortController()
		const abort = new DOMException('Aborted', 'AbortError')
		const fetchImpl = (async () => {
			throw abort
		}) as unknown as typeof fetch
		controller.abort()

		const error = await rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl, signal: controller.signal }).catch((err: unknown) => err)

		expect(error).toBe(abort)
		expect(error).not.toBeInstanceOf(RabbitHoleAuctionsError)
	})

	test('an HTTP-level failure is an http error carrying the status', async () => {
		const response = new Response(JSON.stringify({ error: 'bad body', code: 'bad_body' }), { status: 400 })

		const error = await rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl: fetchReturning(response) }).catch((err: unknown) => err)

		expect(error).toBeInstanceOf(RabbitHoleAuctionsError)
		expect((error as RabbitHoleAuctionsError).code).toBe('http')
		expect((error as RabbitHoleAuctionsError).message).toContain('400')
	})

	test('an unreachable upstream is an http error, not a thrown fetch', async () => {
		const fetchImpl = (async () => {
			throw new TypeError('fetch failed')
		}) as unknown as typeof fetch

		await expect(rabbitholeAuctionsSearch({ q: 'card' }, { fetchImpl })).rejects.toMatchObject({ code: 'http' })
	})

	test('a bad request never reaches the wire', async () => {
		let called = false
		const fetchImpl = (async () => {
			called = true
			return ndjsonResponse([])
		}) as unknown as typeof fetch

		await expect(
			rabbitholeAuctionsSearch({ q: 'x'.repeat(RABBITHOLE_AUCTIONS_LIMITS.maxQueryLength + 1) }, { fetchImpl }),
		).rejects.toMatchObject({ code: 'bad-request' })
		const tooManyFilters = Array.from({ length: RABBITHOLE_AUCTIONS_LIMITS.maxFilters + 1 }, () => 'verdict = null')
		await expect(rabbitholeAuctionsSearch({ filters: tooManyFilters }, { fetchImpl })).rejects.toMatchObject({ code: 'bad-request' })
		expect(called).toBe(false)
	})

	test('the error class names its code and itself', () => {
		expect(new RabbitHoleAuctionsError('timeout', 'x').name).toBe('RabbitHoleAuctionsError')
		expect(new RabbitHoleAuctionsError('truncated', 'x').code).toBe('truncated')
	})
})

// ---------------------------------------------------------------------------
// Request limits
// ---------------------------------------------------------------------------

describe('clampAuctionLimit', () => {
	test('clamps into the enforced range and defaults to the service page size', () => {
		expect(clampAuctionLimit(undefined)).toBe(RABBITHOLE_AUCTIONS_LIMITS.defaultLimit)
		expect(clampAuctionLimit(Number.NaN)).toBe(RABBITHOLE_AUCTIONS_LIMITS.defaultLimit)
		expect(clampAuctionLimit(0)).toBe(RABBITHOLE_AUCTIONS_LIMITS.minLimit)
		expect(clampAuctionLimit(1_000)).toBe(RABBITHOLE_AUCTIONS_LIMITS.maxLimit)
		expect(clampAuctionLimit(12.9)).toBe(12)
	})
})
