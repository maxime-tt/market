/**
 * platform/web/browse/rabbitholeAuctionsClient.ts — the RabbitHole auction-lots
 * client.
 *
 * The service answers `/auctions` with the same NDJSON contract as `/search`
 * (one summary frame, then one terminal `outcome` frame, with a failure that
 * arrives after the body has begun coming as an `error` frame), so this reader
 * is the same one `rabbitholeClient.ts` uses, and fails the same way: a frame
 * split mid-line across reads is reassembled by a carried `lineBuffer`, several
 * frames in one chunk are all dispatched, a malformed line is a `stream-error`,
 * a stream that ends without its terminal frame is `truncated`, and the whole
 * read is bounded by ONE deadline.
 *
 * What is NOT here is the relay phase. The lots index aggregates bids and
 * verdicts at ingest (`index/auctions.ts` in the service), so a read is one
 * frame of already-settled lots — there is nothing to stream from relays, no
 * `partial` verdict to carry, and therefore no progressive-delivery callback
 * and no fallback provider: a caller that cannot read the index reports the
 * failure rather than substituting another source's answer.
 *
 * Default-off at the app level: with no `AUCTION_INDEX_PROVIDER` the host mounts
 * no proxy and publishes no base (see `platform/server/http/auctionSearch.ts`),
 * so nothing here is reachable until the index is wired.
 */

// ---------------------------------------------------------------------------
// Wire types — the summary frame, the terminal outcome, and the in-stream error
// ---------------------------------------------------------------------------

/**
 * One lot in the summary frame, as the service states it: the index document,
 * already aggregated at ingest and normalised (`null`/`0`/`[]` rather than
 * `undefined`), so a reader never has to guess what an absent field means.
 */
export interface AuctionSummary {
	/** The lot's addressable coordinate, `1440:<seller>:<d>`. */
	coordinate: string
	rootEventId: string
	seller: string
	title: string
	imageUrl: string | null
	startingBid: number | null
	topBidTotal: number | null
	bidCount: number
	admittedCount: number
	/**
	 * The lot's discovery gate, folded at ingest: whether the chain admitted its **create**
	 * (kind-1449 `arena.createadmit.v1`). This is not `admittedCount` — that is *bid* admission
	 * and is `0` for a normal open lot. A surface drops a hit whose lot is not create-admitted.
	 */
	createAdmitted: boolean
	endsAt: number | null
	createDerivedEndsAt: number | null
	verdict: string | null
	verdictCount: number
	updatedAt: number
	version: number
	relaysSeen: string[]
}

/** The one summary frame: every lot the index holds for this read, in the index's own order. */
export interface AuctionSummaryFrame {
	type: 'auction'
	/** Which index configuration answered, so a client can tell a reindexed answer from a stale one. */
	configHash: string
	query: string
	/** How many lots match, when the engine reported it; the page's own length otherwise. */
	count: number
	hits: AuctionSummary[]
	searchTimeMs: number
}

/**
 * The terminal frame. Every read ends with one, so a client never infers
 * completion from the transport closing. A read that stopped early (deadline,
 * connection) has no terminal frame at all — that is the `truncated` case.
 */
export interface AuctionOutcomeFrame {
	type: 'outcome'
	/** `complete` for every read the current service answers; kept as the wire's own word. */
	status: string
	/** The service's own wall-clock for the read. */
	elapsedMs: number
}

/** An error that arrives AFTER the stream has started — it is a frame, not an HTTP status. */
export interface AuctionErrorFrame {
	type: 'error'
	message: string
	code: string
}

/** One decoded line of the NDJSON body. An unknown `type` is ignored, not fatal. */
export type AuctionStreamFrame = AuctionSummaryFrame | AuctionOutcomeFrame | AuctionErrorFrame

/** The frame types this client knows. Anything else is a newer frame it must not treat as a failure. */
const FRAME_TYPES: readonly string[] = ['auction', 'outcome', 'error']

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string {
	return typeof value === 'string' ? value : ''
}

function strOrNull(value: unknown): string | null {
	return typeof value === 'string' ? value : null
}

function num(value: unknown): number {
	return typeof value === 'number' ? value : 0
}

function numOrNull(value: unknown): number | null {
	return typeof value === 'number' ? value : null
}

/**
 * One wire hit → the lot a caller renders. Returns `undefined` for a hit with no
 * coordinate: the coordinate is the lot's identity, so a hit without one can
 * never be a card and is dropped rather than surfaced as a nameless row.
 *
 * `type` is accepted as either the service's own `"auction"` marker or absent —
 * the marker identifies the row, but a slimmer service that omits it still
 * states a real coordinate, and dropping those would lose real lots.
 */
export function mapAuctionSummary(hit: unknown): AuctionSummary | undefined {
	if (!isRecord(hit)) return undefined
	const marker = hit['type']
	if (marker !== undefined && marker !== 'auction') return undefined
	const coordinate = str(hit['coordinate'])
	if (coordinate.length === 0) return undefined
	const relaysSeen = hit['relaysSeen']
	return {
		coordinate,
		rootEventId: str(hit['rootEventId']),
		seller: str(hit['seller']),
		title: str(hit['title']),
		imageUrl: strOrNull(hit['imageUrl']),
		startingBid: numOrNull(hit['startingBid']),
		topBidTotal: numOrNull(hit['topBidTotal']),
		bidCount: num(hit['bidCount']),
		admittedCount: num(hit['admittedCount']),
		createAdmitted: hit['createAdmitted'] === true,
		endsAt: numOrNull(hit['endsAt']),
		createDerivedEndsAt: numOrNull(hit['createDerivedEndsAt']),
		verdict: strOrNull(hit['verdict']),
		verdictCount: num(hit['verdictCount']),
		updatedAt: num(hit['updatedAt']),
		version: num(hit['version']),
		relaysSeen: Array.isArray(relaysSeen) ? relaysSeen.filter((relay): relay is string => typeof relay === 'string') : [],
	}
}

/**
 * One decoded JSON value → a frame, or `undefined` when it is not one this
 * client knows (a newer frame type is ignored, exactly as the search reader
 * ignores one).
 *
 * The `auction` frame's hits are mapped here too, so a malformed hit leaves a
 * page rather than failing the whole read: the frame around it is still the
 * index's answer.
 */
export function parseAuctionStreamFrame(value: unknown): AuctionStreamFrame | undefined {
	if (!isRecord(value)) return undefined
	const type = value['type']
	if (typeof type !== 'string' || !FRAME_TYPES.includes(type)) return undefined

	if (type === 'auction') {
		const hits = Array.isArray(value['hits']) ? value['hits'] : []
		const auctions = hits.map(mapAuctionSummary).filter((auction): auction is AuctionSummary => auction !== undefined)
		return {
			type: 'auction',
			configHash: str(value['configHash']),
			query: str(value['query']),
			count: typeof value['count'] === 'number' ? value['count'] : auctions.length,
			hits: auctions,
			searchTimeMs: num(value['searchTimeMs']),
		}
	}

	if (type === 'outcome') {
		const outcome = value['outcome']
		const elapsedMs = isRecord(outcome) ? num(outcome['elapsedMs']) : 0
		return { type: 'outcome', status: str(value['status']) || 'complete', elapsedMs }
	}

	return { type: 'error', message: str(value['message']), code: str(value['code']) }
}

// ---------------------------------------------------------------------------
// Request / response
// ---------------------------------------------------------------------------

export interface AuctionSearchRequest {
	/** The free-text query. Empty is valid: a browse of the open lots is a real question. */
	q?: string
	/** Index filters (≤ 8), e.g. `verdict = null`. */
	filters?: string[]
	/** Page size, clamped to 1–100 on the wire. */
	limit?: number
	/** Index sorts, e.g. `['endsAt:asc']`. */
	sort?: string[]
}

/**
 * The limits the service enforces before the first byte; enforced here too so a
 * bad request never reaches the wire. `defaultLimit` mirrors the service's own
 * default page size (`req.limit ?? 20`) — stated explicitly on the wire so a
 * reader can see the page it asked for rather than inferring it from the
 * service's current code.
 */
export const RABBITHOLE_AUCTIONS_LIMITS = {
	maxQueryLength: 512,
	maxFilters: 8,
	minLimit: 1,
	maxLimit: 100,
	defaultLimit: 20,
} as const

/**
 * The client's whole-request deadline.
 *
 * The auction read has NO relay fan-out to wait for (`handleAuctions` runs one
 * index query), so this is not the search client's 12 s service budget plus
 * headroom — it is headroom alone, and generous headroom at that: the same
 * service, on the same box, answering one Meilisearch query. A read that still
 * misses it is reported as a failure, never as an empty page.
 */
export const RABBITHOLE_AUCTIONS_DEFAULT_TIMEOUT_MS = 15_000

/**
 * The base the browser posts to when the caller passes none: the same-origin
 * proxy path.
 *
 * The service binds loopback on the SERVER's box, so a page on a public origin
 * that dialed it would reach the visitor's own machine and trip Chrome's
 * local-network permission prompt. The proxy is the only base a browser may
 * use; a server-side caller passes its own base explicitly.
 */
export const RABBITHOLE_AUCTIONS_DEFAULT_BASE = '/api/auction-search'

/** The settled read: the index's own summary frame, plus the terminal frame's wall-clock. */
export interface AuctionSearchResult {
	/** The lots the index returned, in the index's own order. */
	auctions: AuctionSummary[]
	/** How many lots match, when the engine reported it; the page's own length otherwise. */
	count: number
	/** The query the index answered. */
	query: string
	/** The engine's own search time. */
	searchTimeMs: number
	/** Which index configuration answered. */
	configHash: string
	/** The service's own wall-clock for the whole read. */
	elapsedMs: number
}

export interface AuctionSearchOptions {
	/** The `fetch` to use (stubbed in tests). Defaults to the global fetch. */
	fetchImpl?: typeof fetch
	/** Per-request deadline in ms. Defaults to {@link RABBITHOLE_AUCTIONS_DEFAULT_TIMEOUT_MS}. */
	timeoutMs?: number
	/** The caller's abort signal (e.g. the react-query context signal). */
	signal?: AbortSignal
	/** API base, e.g. `/api/auction-search`. Defaults to {@link RABBITHOLE_AUCTIONS_DEFAULT_BASE}. */
	baseUrl?: string
}

/**
 * Thrown for a bad request, an HTTP-level failure, a mid-stream `error` frame, a
 * timeout, or a stream that ended without its terminal frame. The caller reports
 * it — there is no fallback source to hand it to.
 */
export class RabbitHoleAuctionsError extends Error {
	/** A machine-readable code: `bad-request`, `http`, `stream-error`, `timeout`, `truncated`. */
	readonly code: 'bad-request' | 'http' | 'stream-error' | 'timeout' | 'truncated'
	constructor(code: RabbitHoleAuctionsError['code'], message: string) {
		super(message)
		this.name = 'RabbitHoleAuctionsError'
		this.code = code
	}
}

/** Clamp a caller limit into the enforced 1–100 range, defaulting to the service's own page size. */
export function clampAuctionLimit(limit: number | undefined): number {
	const n = typeof limit === 'number' && Number.isFinite(limit) ? limit : RABBITHOLE_AUCTIONS_LIMITS.defaultLimit
	return Math.min(RABBITHOLE_AUCTIONS_LIMITS.maxLimit, Math.max(RABBITHOLE_AUCTIONS_LIMITS.minLimit, Math.trunc(n)))
}

/**
 * Reject a request the service would reject — before the first byte, so a bad
 * request never costs a round trip. Loud and specific for the same reason the
 * service is: a stream that fails halfway cannot be retried cleanly.
 */
function assertValidRequest(request: AuctionSearchRequest): void {
	const q = request.q ?? ''
	if (typeof q !== 'string') throw new RabbitHoleAuctionsError('bad-request', 'RabbitHole auctions: query must be a string')
	if (q.length > RABBITHOLE_AUCTIONS_LIMITS.maxQueryLength) {
		throw new RabbitHoleAuctionsError(
			'bad-request',
			`RabbitHole auctions: query exceeds ${RABBITHOLE_AUCTIONS_LIMITS.maxQueryLength} chars (got ${q.length})`,
		)
	}
	const filters = request.filters ?? []
	if (!Array.isArray(filters) || filters.some((filter) => typeof filter !== 'string')) {
		throw new RabbitHoleAuctionsError('bad-request', 'RabbitHole auctions: filters must be an array of strings')
	}
	if (filters.length > RABBITHOLE_AUCTIONS_LIMITS.maxFilters) {
		throw new RabbitHoleAuctionsError('bad-request', `RabbitHole auctions: at most ${RABBITHOLE_AUCTIONS_LIMITS.maxFilters} filters (got ${filters.length})`)
	}
	const sort = request.sort ?? []
	if (!Array.isArray(sort) || sort.some((entry) => typeof entry !== 'string')) {
		throw new RabbitHoleAuctionsError('bad-request', 'RabbitHole auctions: sort must be an array of strings')
	}
}

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

/**
 * Query the lots index and read the whole streamed NDJSON response.
 *
 * Resolves with {@link AuctionSearchResult} once the terminal `outcome` frame
 * has arrived. Rejects with {@link RabbitHoleAuctionsError} for a bad request,
 * an HTTP-level failure, a mid-stream `error` frame, a timeout, or a stream
 * that ended without its terminal frame. A caller abort (react-query cancel) is
 * re-thrown as-is, not reported as a read failure.
 */
export async function rabbitholeAuctionsSearch(
	request: AuctionSearchRequest,
	options: AuctionSearchOptions = {},
): Promise<AuctionSearchResult> {
	const fetchImpl = options.fetchImpl ?? fetch
	const timeoutMs = options.timeoutMs ?? RABBITHOLE_AUCTIONS_DEFAULT_TIMEOUT_MS
	// A trailing slash would double the separator before `/auctions`.
	const baseUrl = (options.baseUrl ?? RABBITHOLE_AUCTIONS_DEFAULT_BASE).replace(/\/+$/, '')
	const callerSignal = options.signal

	assertValidRequest(request)
	// The request as it goes on the wire: an empty query is stated explicitly
	// (the service defaults it too — a browse of the open lots is its question),
	// the limit is clamped, and no empty array rides along.
	const body: Record<string, unknown> = { q: request.q ?? '', limit: clampAuctionLimit(request.limit) }
	if (request.filters && request.filters.length > 0) body['filters'] = request.filters
	if (request.sort && request.sort.length > 0) body['sort'] = request.sort

	// One deadline for the whole request (headers + body), owned here so it is
	// always cleared. Bun does not reject a stalled body read on signal abort, so
	// each body read is also raced against `deadline` in `readAuctionStream`.
	const deadline = new AbortController()
	const timeoutId = setTimeout(() => deadline.abort(), timeoutMs)
	const onCallerAbort = (): void => deadline.abort()
	if (callerSignal) {
		if (callerSignal.aborted) deadline.abort()
		else callerSignal.addEventListener('abort', onCallerAbort, { once: true })
	}

	try {
		let response: Response
		try {
			response = await fetchImpl(`${baseUrl}/auctions`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
				signal: deadline.signal,
			})
		} catch (err) {
			if (callerSignal?.aborted) throw err // caller cancelled — propagate, not a read failure
			if (deadline.signal.aborted) {
				throw new RabbitHoleAuctionsError('timeout', `RabbitHole auctions: timed out after ${timeoutMs} ms before the response began`)
			}
			throw new RabbitHoleAuctionsError(
				'http',
				`RabbitHole auctions: request failed: ${err instanceof Error ? err.message : String(err)}`,
			)
		}

		if (!response.ok || !response.body) {
			const detail = await safeResponseText(response)
			throw new RabbitHoleAuctionsError('http', `RabbitHole auctions: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`)
		}

		return await readAuctionStream(response, { timeoutMs, callerSignal, deadline })
	} finally {
		clearTimeout(timeoutId)
		callerSignal?.removeEventListener('abort', onCallerAbort)
	}
}

async function safeResponseText(response: Response): Promise<string> {
	try {
		return (await response.text()).slice(0, 200)
	} catch {
		return ''
	}
}

interface StreamReadContext {
	timeoutMs: number
	callerSignal?: AbortSignal
	deadline: AbortController
}

/** One completed body read: a chunk, or the end of the stream. */
type ReadChunk = { done: boolean; value?: Uint8Array }

/**
 * Read the NDJSON body to its terminal `outcome` frame.
 *
 * The summary frame is required too: it IS the answer, so a stream that closed
 * without one states no page, and reporting an empty one would present a broken
 * read as a market with nothing in it.
 */
async function readAuctionStream(response: Response, ctx: StreamReadContext): Promise<AuctionSearchResult> {
	const { timeoutMs, callerSignal, deadline } = ctx
	const reader = response.body!.getReader()
	const decoder = new TextDecoder()

	let summary: AuctionSummaryFrame | null = null
	let outcome: AuctionOutcomeFrame | null = null
	let lineBuffer = ''

	const dispatchLine = (line: string): void => {
		let frame: AuctionStreamFrame
		try {
			const parsed: unknown = JSON.parse(line)
			const decoded = parseAuctionStreamFrame(parsed)
			if (!decoded) return // unknown frame type — ignore, not fatal
			frame = decoded
		} catch {
			throw new RabbitHoleAuctionsError('stream-error', `RabbitHole auctions: malformed NDJSON line: ${line.slice(0, 120)}`)
		}

		switch (frame.type) {
			case 'auction':
				summary = frame
				break
			case 'outcome':
				outcome = frame
				break
			case 'error':
				throw new RabbitHoleAuctionsError('stream-error', `RabbitHole auctions: ${frame.message || frame.code || 'error frame'}`)
		}
	}

	const readNext = async (): Promise<ReadChunk> => {
		const pending = reader.read()
		// Swallow the read's rejection so a cancelled (hung) read never becomes an
		// unhandled promise rejection once we race past it.
		pending.catch(() => {})
		const deadlineSignal = deadline.signal
		const deadlineHit = Promise.withResolvers<'timeout' | 'aborted'>()
		// `callerSignal` is read at settle time: a caller abort and a timeout both
		// trip `deadline`, and only the caller's own signal distinguishes them.
		const settle = (): void => deadlineHit.resolve(callerSignal?.aborted ? 'aborted' : 'timeout')
		if (deadlineSignal.aborted) settle()
		else deadlineSignal.addEventListener('abort', settle, { once: true })
		const winner = await Promise.race([pending, deadlineHit.promise])
		if (typeof winner === 'string') {
			// The deadline tripped before the read completed; cancel to unblock it.
			await reader.cancel().catch(() => {})
			if (winner === 'aborted' && callerSignal?.aborted) throw new DOMException('Aborted', 'AbortError')
			throw new RabbitHoleAuctionsError('timeout', `RabbitHole auctions: timed out after ${timeoutMs} ms mid-stream`)
		}
		return winner
	}

	try {
		for (;;) {
			const chunk = await readNext()
			if (chunk.done) {
				// Flush a final line that arrived without a trailing newline.
				const tail = lineBuffer.replace(/\r$/, '').trim()
				lineBuffer = ''
				if (tail.length > 0) dispatchLine(tail)
				break
			}
			lineBuffer += decoder.decode(chunk.value ?? new Uint8Array(0), { stream: true })
			const segments = lineBuffer.split('\n')
			// The last segment is a partial line (the chunk did not end in '\n');
			// carry it forward. Everything before it is complete.
			lineBuffer = segments.pop() ?? ''
			for (const segment of segments) {
				const line = segment.replace(/\r$/, '').trim()
				if (line.length > 0) dispatchLine(line)
			}
			// The `outcome` frame is always last; stop reading once it arrived.
			if (outcome) break
		}
	} finally {
		await reader.cancel().catch(() => {})
	}

	// The terminal frame is the contract's own proof the read finished — without
	// it the transport closed early and there is no verdict to report.
	if (!outcome) throw new RabbitHoleAuctionsError('truncated', 'RabbitHole auctions: stream ended without an outcome frame')
	// TypeScript cannot follow an assignment made inside `dispatchLine` (it reads
	// the variable as `never` here), so each frame is asserted once, at this
	// boundary, rather than re-read from the wire.
	const verdict = outcome as AuctionOutcomeFrame
	// The summary frame is the answer; a completed read that states none states
	// no page, and an empty one would be a lie about the market.
	if (!summary) throw new RabbitHoleAuctionsError('truncated', 'RabbitHole auctions: stream ended without an auction frame')
	const frame = summary as AuctionSummaryFrame

	return {
		auctions: frame.hits,
		count: frame.count,
		query: frame.query,
		searchTimeMs: frame.searchTimeMs,
		configHash: frame.configHash,
		elapsedMs: verdict.elapsedMs,
	}
}
