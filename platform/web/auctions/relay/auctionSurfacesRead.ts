/**
 * `auctionSurfacesRead.ts` — the platform-side **live read** for the 1440-series
 * auction surfaces: the collector that consumes one arena read and the React
 * seam the routes compose their surfaces from.
 *
 * ## Why this lives on the platform side
 *
 * The projections are pure and live in sdk
 * (`sdk/commerce/auctions/arena/surfaces.ts`) — they only decide what a view may
 * say. What stays here is the half that holds a subscription and a hook: it
 * opens the read through `arenaAuctionRead.ts`, follows it to its caught-up
 * marker, and hands the projected state to a route. `ui/AGENTS.md:120` forbids
 * data fetching in `ui/` and `ui/AGENTS.md:18-28` forbids `ui/` importing
 * `@platform/…`, so a component cannot do this itself.
 *
 * ## The live read, not `snapshot()`
 *
 * The read module records a measured trap (`arenaAuctionRead.ts:66-72`): on a
 * bounded read the web transport turns a connection failure into an empty array,
 * so a dead relay is indistinguishable from an empty one. "No auctions" and "no
 * relay answered" are different sentences, so the collector consumes `events()`
 * and keeps the live health.
 */

import { useEffect, useMemo, useState } from 'react'
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { getReadContext } from '@platform/web/readContext'
import { webRelayPolicy } from '@platform/web/sdkNostrIo'
import {
	arenaChainClock,
	decodeArenaEvent,
	summarizeHealth,
	arenaSellerFilters,
	arenaSellerFollowUpFilters,
	arenaSurfaceRelayCounts,
	arenaSurfaceStatus,
	projectArenaEvents,
	unadmittedCreateIds,
	type ArenaAuctionEvent,
	type ArenaAuctionSnapshot,
	type ArenaChainClockModel,
	type ArenaReadHealth,
	type ArenaRefusedEvent,
	type ArenaRelayCounts,
	type ArenaSurfaceStatus,
} from '@sdk/commerce/auctions/arena'
import { createWebArenaAuctionRead, type ArenaAuctionRead } from '@platform/web/auctions/relay/arenaAuctionRead'

// =========================================================================
// The read
// =========================================================================

/** The read state a route composes its surfaces from; projection happens at render, with a fresh `now`. */
export interface ArenaSurfacesReadState {
	snapshot: ArenaAuctionSnapshot | null
	status: ArenaSurfaceStatus
	relayHealth: ArenaRelayCounts
	/**
	 * The **chain clock** as of this read, projected from the 1447 commitments —
	 * "chain time as of height N, M s ago", or `null`/`unknown` when none arrived.
	 * Built with the wall clock the read finished at, so a host with a fresher
	 * `now` can rebuild it with {@link arenaChainClock} (same snapshot, new `now`)
	 * to keep the age live; the route's own ticking `now` stays the display clock.
	 */
	chainClock: ArenaChainClockModel | null
}

const EMPTY_STATE: ArenaSurfacesReadState = {
	snapshot: null,
	status: 'loading',
	relayHealth: { answered: 0, total: 0 },
	chainClock: null,
}

/**
 * Everything one read has collected, carried across a **reopen**.
 *
 * A page that reopens its read (a published bid, the bid panel's settle poll, an
 * identity transition, a manual retry) must not restart: a fresh read starts with
 * an empty projection, so the lot would blank to "Reading the auction from
 * relays…" for as long as the new REQ takes. This object is the read's own
 * accumulator — events by id, the refusals, what the page is currently showing —
 * and a collector given it starts from exactly that state.
 */
export interface ArenaSurfacesReadAccumulator {
	/** Decoded events by id — the read's own dedupe key — with each event's relay provenance merged. */
	readonly events: Map<string, ArenaAuctionEvent>
	readonly refusals: ArenaRefusedEvent[]
	/** The state the page is showing, or `null` before the first report. */
	state: ArenaSurfacesReadState | null
	/**
	 * Whether any cycle of this read has reached its **caught-up marker**. Before
	 * it the page is still reading (`loading`); after it the state is whatever
	 * the health says, and a reopen keeps saying it instead of falling back to
	 * `loading` for a boundary the page already crossed.
	 */
	boundaryReached: boolean
}

export function createArenaSurfacesReadAccumulator(): ArenaSurfacesReadAccumulator {
	return { events: new Map(), refusals: [], state: null, boundaryReached: false }
}

/**
 * Seed a fresh accumulator with the events the server read from `relayUrl`
 * moments ago (ADR-0069), as if a read of that one relay had reached its
 * boundary. Returns the state to show, or null when nothing in the seed decoded.
 *
 * The live read that follows merges into the same accumulator, so its own
 * events, health and refusals replace this picture as soon as it answers.
 */
export function seedArenaSurfacesAccumulator(
	accumulator: ArenaSurfacesReadAccumulator,
	raw: readonly Event[],
	relayUrl: string,
): ArenaSurfacesReadState | null {
	let decodedCount = 0
	for (const event of raw) {
		const result = decodeArenaEvent(event, relayUrl)
		if (!result.ok) {
			accumulator.refusals.push(result.refusal)
			continue
		}
		decodedCount++
		if (!accumulator.events.has(result.event.id)) accumulator.events.set(result.event.id, result.event)
	}
	if (decodedCount === 0) return null
	const health = summarizeHealth([{ url: relayUrl, status: 'ok', events: decodedCount, refusals: 0, eose: true, error: null }], false)
	const snapshot = projectArenaEvents([...accumulator.events.values()], health, accumulator.refusals)
	const state: ArenaSurfacesReadState = {
		snapshot,
		status: arenaSurfaceStatus(snapshot.health),
		relayHealth: arenaSurfaceRelayCounts(snapshot.health),
		chainClock: arenaChainClock({
			stateCommitments: snapshot.stateCommitments,
			commitmentForks: snapshot.commitmentForks,
			now: Math.floor(Date.now() / 1000),
			previous: null,
		}),
	}
	accumulator.state = state
	accumulator.boundaryReached = true
	return state
}

export interface CollectArenaSurfacesReadOptions {
	signal?: AbortSignal
	onProgress?: (state: ArenaSurfacesReadState) => void
	/**
	 * Keep the read **live** while the surface is open: consume it past its
	 * caught-up marker and reopen it when it ends (a read ends at its own
	 * deadline), so a lot page keeps learning of another bidder's bid, a chain
	 * anti-snipe extension (kind 1449, `arena.lot.v1`) or a later admission
	 * without a reload.
	 *
	 * The accumulator is what makes the reopen continuous: the events of every
	 * cycle are merged into the same projection, so the page never restarts and
	 * the status never falls back to `loading` after the first boundary.
	 */
	live?: boolean
	/** The accumulator to collect into. Omitted → a fresh one, i.e. a one-shot read. */
	accumulator?: ArenaSurfacesReadAccumulator
}

/**
 * How soon a **live** read may reopen after a cycle that ended early.
 *
 * A healthy cycle lasts the read's own deadline (the transport keeps every
 * socket open that long), so this floor never bites there. It exists for the
 * degenerate shapes — every relay refusing in milliseconds, so every cycle ends
 * at once — where reopening immediately would spin REQs at the relay.
 */
export const ARENA_SURFACES_LIVE_MIN_CYCLE_MS = 1000

/**
 * Consume one live read to its caught-up marker.
 *
 * By default it **ends** there: these are page surfaces, not a live feed, and the
 * live read is what keeps the dead-relay distinction that `snapshot()` loses.
 * With `live: true` it keeps consuming and reopens the read when it ends, which is
 * what a lot page needs while it is open. Never throws for network reasons — a
 * failed relay is health, not an error.
 */
export async function collectArenaSurfacesRead(
	read: ArenaAuctionRead,
	options: CollectArenaSurfacesReadOptions = {},
): Promise<ArenaSurfacesReadState> {
	const live = options.live === true
	const accumulator = options.accumulator ?? createArenaSurfacesReadAccumulator()
	const byId = accumulator.events
	const refusals = accumulator.refusals
	let snapshot: ArenaAuctionSnapshot = accumulator.state?.snapshot ?? projectArenaEvents([])
	// The clock is rebuilt on every projection, threaded with its own previous
	// reading so it can refuse to regress. Wall clock here is the age's reference
	// (never a substitute for a chain time); the route re-derives it each tick.
	let chainClock: ArenaChainClockModel | null = accumulator.state?.chainClock ?? null

	const merge = (events: readonly ArenaAuctionEvent[]): void => {
		for (const event of events) {
			const prior = byId.get(event.id)
			if (prior === undefined) byId.set(event.id, event)
			else for (const relay of event.relays) if (!prior.relays.includes(relay)) prior.relays.push(relay)
		}
	}

	const refresh = (health: ArenaReadHealth): void => {
		snapshot = projectArenaEvents([...byId.values()], health, refusals)
		chainClock = arenaChainClock({
			stateCommitments: snapshot.stateCommitments,
			commitmentForks: snapshot.commitmentForks,
			now: Math.floor(Date.now() / 1000),
			previous: chainClock,
		})
	}

	/** What the read has to report right now. Before the first boundary it is still `loading`. */
	const current = (): ArenaSurfacesReadState => ({
		snapshot,
		status: accumulator.boundaryReached ? arenaSurfaceStatus(snapshot.health) : 'loading',
		relayHealth: arenaSurfaceRelayCounts(snapshot.health),
		chainClock,
	})

	const report = (): void => {
		const state = current()
		accumulator.state = state
		options.onProgress?.(state)
	}

	/**
	 * The read's **boundary**: its caught-up marker. The health is taken here (it
	 * is the only item that carries one), and so is the one follow-up question —
	 * the create-admissions the read's own budget left behind. Kind 1449 carries
	 * three schemas the relay answers in bursts (so a `limit`-bounded window over
	 * the kind can hold no admission at all), and the relay answers the arena REQ
	 * filter by filter — the admissions arrive last, and a read that reaches its
	 * deadline drops the tail it had not consumed. Both were measured on the live
	 * relay, 2026-11-20. A discovery surface must not gate a lot the chain
	 * accepted on "no fact read", so this asks the read for exactly the
	 * acceptances it is missing — one bounded REQ, by the create's own id, opened
	 * only when something is missing.
	 */
	const reachBoundary = async (health: ArenaReadHealth): Promise<void> => {
		refresh(health)
		accumulator.boundaryReached = true

		const missing = unadmittedCreateIds([...byId.values()])
		if (missing.length > 0) {
			const fetched = await read.missingCreateAdmissions([...byId.values()], { signal: options.signal })
			merge(fetched.events)
			refusals.push(...fetched.refusals)
			if (fetched.events.length > 0 || fetched.refusals.length > 0) refresh(snapshot.health)
		}
	}

	/** An abortable pause, so a teardown never waits out the live cycle floor. */
	const pause = (ms: number): Promise<void> => {
		const { promise, resolve } = Promise.withResolvers<void>()
		const timer = setTimeout(resolve, ms)
		options.signal?.addEventListener(
			'abort',
			() => {
				clearTimeout(timer)
				resolve()
			},
			{ once: true },
		)
		return promise
	}

	try {
		while (true) {
			const cycleStartedAt = Date.now()
			for await (const item of read.events({ signal: options.signal })) {
				if (item.type === 'events') {
					merge(item.events)
					refresh(snapshot.health)
					// Before the boundary the page is reading; after it, a live read keeps
					// reporting the state health gives — never back to `loading`.
					if (live || !accumulator.boundaryReached) report()
					continue
				}
				if (item.type === 'refused') {
					refusals.push(...item.refusals)
					continue
				}
				await reachBoundary(item.health)
				if (!live) break
				report()
			}

			if (!live || options.signal?.aborted) break
			// A live read ends at its own deadline; reopen it so the surface stays
			// subscribed for as long as it is open.
			const elapsed = Date.now() - cycleStartedAt
			if (elapsed < ARENA_SURFACES_LIVE_MIN_CYCLE_MS) await pause(ARENA_SURFACES_LIVE_MIN_CYCLE_MS - elapsed)
			// `pause` also resolves on an abort, so ask again: a torn-down read must not reopen.
			if (options.signal?.aborted) break
		}
	} finally {
		read.close()
	}

	const state = current()
	accumulator.state = state
	return state
}

/**
 * The React seam for the routes.
 *
 * Relays are the app's own query relays (`webRelayPolicy('query')`), the store
 * is the shared read context's, and `now` is deliberately not a dependency: it
 * is projection input, not read input.
 *
 * `live: true` keeps the read **open** past its caught-up marker and reopens it
 * when it ends, so a surface keeps learning of a later bid, a chain anti-snipe
 * extension or a later admission without a reload. It is for the per-user /
 * per-chain surfaces the lots index cannot serve (`/bids`, `/purchases`, the
 * seller's own list); a discovery list stays one-shot, because its lots come
 * from a source that answers once.
 */
export interface ArenaSurfacesReadHookOptions {
	/** Keep the read live while the surface is open (see {@link collectArenaSurfacesRead}). */
	live?: boolean
	/**
	 * Whether to open the read at all. `false` skips the subscription and leaves
	 * the state at its empty (`loading`) value — for a surface whose source is the
	 * lots index when the provider is on, so no relay is dialled for a read whose
	 * answer nothing renders. Defaults to `true`: a caller that does not know
	 * about the index keeps the read, which is the default-off guarantee.
	 */
	enabled?: boolean
}

export function useArenaSurfacesRead(options: ArenaSurfacesReadHookOptions = {}): ArenaSurfacesReadState {
	const [state, setState] = useState<ArenaSurfacesReadState>(EMPTY_STATE)
	const live = options.live === true
	const enabled = options.enabled !== false

	const relays = useMemo(() => [...webRelayPolicy('query')], [])
	const relaysKey = relays.join('|')

	useEffect(() => {
		if (!enabled) return
		const controller = new AbortController()
		let cancelled = false

		const read = createWebArenaAuctionRead({
			relays,
			store: getReadContext().store as unknown as EventStorePort<Event>,
		})

		void collectArenaSurfacesRead(read, {
			signal: controller.signal,
			live,
			onProgress: (progress) => {
				if (!cancelled) setState(progress)
			},
		})
			.then((result) => {
				if (!cancelled) setState(result)
			})
			.catch(() => {
				if (!cancelled) setState((previous) => ({ ...previous, status: 'error' }))
			})

		return () => {
			cancelled = true
			controller.abort()
			read.close()
		}
	}, [relays, relaysKey, live, enabled])

	return state
}

/**
 * The React seam for a **seller-scoped** list: the seller dashboard's own-lots
 * page reads its seller's creates instead of the whole-arena firehose.
 *
 * A near-twin of {@link useArenaSurfacesRead} with one difference — the filters
 * are seller-scoped ({@link arenaSellerFilters}), so the app relay is asked for
 * a handful of events instead of the whole arena (which it answers slowly:
 * measured at ~8-13 s to leave the loading state in a browser for the
 * unconstrained REQ, against well under a second for `-a <seller>`). The read
 * logic is **not** duplicated: both hooks call the same
 * {@link collectArenaSurfacesRead} over the same `createWebArenaAuctionRead`.
 *
 * A bid carries no seller tag (its `p` is the bid admission's / validator's
 * tag), and a receipt / verdict / committed end names the lot only by its
 * 106-char coordinate — which the relay's event store refuses to index. So both
 * identities are only knowable **after** the create has arrived, and the
 * follow-up REQ is where they are asked for: a bid by the create's `#e`, the
 * coordinate-tagged kinds by the lot's `auction` ({@link arenaSellerFollowUpFilters}).
 * Without it the seller's own bid counts would never arrive.
 *
 * The browse index and its featured lot, the home page, `/bids`, `/purchases`
 * and the admin featured-items surface still use the whole arena
 * ({@link useArenaSurfacesRead}); only a seller's own list is scoped.
 */
export function useSellerArenaRead(seller: string, options: ArenaSurfacesReadHookOptions = {}): ArenaSurfacesReadState {
	const [state, setState] = useState<ArenaSurfacesReadState>(EMPTY_STATE)
	const live = options.live === true

	const relays = useMemo(() => [...webRelayPolicy('query')], [])
	const relaysKey = relays.join('|')

	useEffect(() => {
		const controller = new AbortController()
		let cancelled = false

		const read = createWebArenaAuctionRead({
			relays,
			store: getReadContext().store as unknown as EventStorePort<Event>,
			filters: arenaSellerFilters(seller),
			// A bid's `a` value is 106 chars (…:uuid), which the relay's index
			// refuses, so its bids are only findable by the bid's `e` = the create's
			// event id — knowable only after the create arrives. The same id is a
			// create's kind-1450 refusal's only address, and the coordinate-tagged
			// kinds are only addressable once the create names its seller. All of
			// them ride in this second REQ. The create-admissions the gate reads are
			// not a follow-up either: the read asks for the missing ones when it has
			// reported (`ArenaAuctionRead.missingCreateAdmissions`).
			followUpFilters: arenaSellerFollowUpFilters,
		})

		void collectArenaSurfacesRead(read, {
			signal: controller.signal,
			live,
			onProgress: (progress) => {
				if (!cancelled) setState(progress)
			},
		})
			.then((result) => {
				if (!cancelled) setState(result)
			})
			.catch(() => {
				if (!cancelled) setState((previous) => ({ ...previous, status: 'error' }))
			})

		return () => {
			cancelled = true
			controller.abort()
			read.close()
		}
		// `relays` is memoized (stable); `relaysKey` re-subscribes if the set
		// itself changes; the seller decides which filters are asked for.
	}, [relays, relaysKey, seller, live])

	return state
}
