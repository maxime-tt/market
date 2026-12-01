/**
 * `/auctions/:auctionId` — the SPA shell with the lot's relay events already in
 * it (ADR-0069).
 *
 * A cold lot page used to show "Reading this auction from relays…" until the
 * browser had booted, opened its sockets to our relay one at a time and asked
 * for the lot: about 2 s on the live server (measured 2026-11-30). The server is
 * next to that relay, so it reads the same lot-scoped filters the page reads
 * (`arenaLotFilters`, then `arenaLotFollowUpFilters` once the create is in) and
 * writes the signed events into the shell as
 * `<script type="application/json" id="__AR_LOT__">`. The page seeds its read
 * from them (`platform/web/auctions/relay/arenaLotSeed.ts`) and its own live
 * read carries on from there, so nothing the relay says later is lost.
 *
 * The seed is an optimisation, never a dependency: a slow relay, an unknown lot
 * or a failed shell fetch serves the shell exactly as the catch-all would, and
 * the page reads the relay as before. Events are verified in the browser like
 * every relay event; the server adds no trust.
 */
import type { Filter } from 'nostr-tools'
import { arenaLotFilters, arenaLotFollowUpFilters, decodeArenaEvent, type ArenaAuctionEvent } from '@sdk/commerce/auctions/arena'
import { Relay } from 'nostr-tools'
import { requestEvents, type RelayEvent } from '../ogMeta'
import { RELAY_URL } from '../runtime'
import { serverOrigins } from '../seo/instance'
import { shellFetcher } from './og'
import type { BunRoutes } from './types'

/** How long the server waits for the relay before serving the plain shell. */
export const LOT_SEED_DEADLINE_MS = 450
/** How long the follow-up filters may add once the lot's create is in. */
export const LOT_SEED_FOLLOW_UP_WINDOW_MS = 150
/** How long it waits for its own shell. */
const SHELL_FETCH_TIMEOUT_MS = 2_500
/** Most events one seed carries; a lot past this is read by the page as before. */
export const LOT_SEED_MAX_EVENTS = 400

export const LOT_SEED_SCRIPT_ID = '__AR_LOT__'

export interface LotSeed {
	v: 1
	d: string
	seller: string | null
	/** Server wall clock, seconds: the page ignores a seed older than a minute (a cached page). */
	at: number
	events: RelayEvent[]
}

type ShellFetcher = (url: URL | string, init?: RequestInit) => Promise<{ ok: boolean; text(): Promise<string> }>
type LotReader = (d: string, seller: string | null) => Promise<RelayEvent[] | null>

const D_TAG = /^[A-Za-z0-9._:-]{1,128}$/
const HEX64 = /^[0-9a-f]{64}$/

/**
 * One socket to our relay, kept open between page loads. Opening one per
 * request cost about 0.3 s of TLS and WebSocket handshake on every lot page
 * (measured 2026-12-01); the read itself is a few REQs.
 */
let warm: { url: string; relay: Promise<Relay> } | null = null

function relayFor(url: string): Promise<Relay> {
	if (warm && warm.url === url) return warm.relay
	const relay = Relay.connect(url).then((connected) => {
		connected.onclose = () => {
			if (warm?.relay === relay) warm = null
		}
		return connected
	})
	relay.catch(() => {
		if (warm?.relay === relay) warm = null
	})
	warm = { url, relay }
	return relay
}

/** Read one lot's events from our relay, or null when it could not be read in time. */
export async function readLotEvents(d: string, seller: string | null, relayUrl = RELAY_URL): Promise<RelayEvent[] | null> {
	if (!relayUrl) return null
	const until = Date.now() + LOT_SEED_DEADLINE_MS
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), LOT_SEED_DEADLINE_MS)
	})
	const work = (async (): Promise<RelayEvent[] | null> => {
		const relay = await relayFor(relayUrl)
		if (!relay.connected) {
			if (warm?.url === relayUrl) warm = null
			return null
		}
		const byId = new Map<string, RelayEvent>()
		const keep = (batch: readonly RelayEvent[]) => {
			for (const event of batch) byId.set(event.id, event)
		}
		await Promise.all((arenaLotFilters(seller, d) as unknown as Filter[]).map((filter) => requestEvents(relay, filter, until).then(keep)))
		const decoded: ArenaAuctionEvent[] = []
		for (const event of byId.values()) {
			const result = decodeArenaEvent(event, relayUrl)
			if (result.ok) decoded.push(result.event)
		}
		// The follow-ups get a short window: some (the coordinate-tagged 1443/1444
		// and 1449 kinds) take 0.5–0.7 s on the relay (measured 2026-12-01), and
		// every millisecond here delays the whole page. Only a follow-up that
		// reached its EOSE inside the window is kept, so the seed never holds half
		// an answer; the page's own live read asks for the rest as it always has.
		const followUps = arenaLotFollowUpFilters(seller, d)(decoded) as unknown as Filter[]
		if (followUps.length > 0) {
			const windowEnds = Math.min(until - 20, Date.now() + LOT_SEED_FOLLOW_UP_WINDOW_MS)
			const done: RelayEvent[][] = []
			const all = Promise.all(followUps.map((filter) => requestEvents(relay, filter, until).then((batch) => void done.push(batch))))
			await Promise.race([all, new Promise((resolve) => setTimeout(resolve, Math.max(windowEnds - Date.now(), 0)))])
			for (const batch of done) keep(batch)
		}
		return [...byId.values()]
	})().catch(() => null)
	try {
		return await Promise.race([work, timeout])
	} finally {
		clearTimeout(timer)
	}
}

/** JSON that is safe inside a `<script>` element. */
function scriptJson(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, '\\u003c')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029')
}

export function injectLotSeed(html: string, seed: LotSeed): string {
	const tag = `<script type="application/json" id="${LOT_SEED_SCRIPT_ID}">${scriptJson(seed)}</script>`
	const at = html.indexOf('</head>')
	return at === -1 ? html.replace('</body>', `${tag}</body>`) : `${html.slice(0, at)}${tag}${html.slice(at)}`
}

function htmlResponse(html: string): Response {
	return new Response(html, { headers: { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-cache' } })
}

export async function serveAuctionLotPage(
	d: string,
	seller: string | null,
	indexShell: unknown,
	options: { fetchShell?: ShellFetcher; readLot?: LotReader } = {},
): Promise<Response> {
	const fetchShell = options.fetchShell ?? shellFetcher
	const readLot = options.readLot ?? readLotEvents
	if (!D_TAG.test(d) || (seller !== null && !HEX64.test(seller))) return indexShell as Response

	const { shellOrigin } = serverOrigins()
	// Both start at once: the relay read does not wait for the shell.
	const [shell, events] = await Promise.all([
		fetchShell(new URL('/', shellOrigin), { signal: AbortSignal.timeout(SHELL_FETCH_TIMEOUT_MS) })
			.then((res) => (res.ok ? res.text() : null))
			.catch(() => null),
		readLot(d, seller).catch(() => null),
	])
	if (shell === null) return indexShell as Response
	if (!events || events.length === 0 || events.length > LOT_SEED_MAX_EVENTS) return htmlResponse(shell)
	return htmlResponse(injectLotSeed(shell, { v: 1, d, seller, at: Math.floor(Date.now() / 1000), events }))
}

export function auctionLotSeedRoutes(indexShell: unknown): BunRoutes {
	return {
		'/auctions/:auctionId': {
			GET: (req) => {
				const raw = req.params?.auctionId ?? ''
				let d = raw
				try {
					d = decodeURIComponent(raw)
				} catch {
					// A malformed escape is not a d tag; the pattern check refuses it.
				}
				const seller = new URL(req.url).searchParams.get('seller')
				return serveAuctionLotPage(d, seller, indexShell)
			},
		},
	}
}
