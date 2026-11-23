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
import { createWebArenaAuctionRead } from '@platform/web/auctions/relay/arenaAuctionRead'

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
 * Consume one live read to its caught-up marker.
 *
 * Ends the subscription: these are page surfaces, not a live feed, and the live
 * read is what keeps the dead-relay distinction that `snapshot()` loses. Never
 * throws for network reasons — a failed relay is health, not an error.
 */
export async function collectArenaSurfacesRead(
	read: ReturnType<typeof createWebArenaAuctionRead>,
	options: { signal?: AbortSignal; onProgress?: (state: ArenaSurfacesReadState) => void } = {},
): Promise<ArenaSurfacesReadState> {
	const byId = new Map<string, ArenaAuctionEvent>()
	const refusals: ArenaRefusedEvent[] = []
	let snapshot = projectArenaEvents([])
	// The clock is rebuilt on every projection, threaded with its own previous
	// reading so it can refuse to regress. Wall clock here is the age's reference
	// (never a substitute for a chain time); the route re-derives it each tick.
	let chainClock: ArenaChainClockModel | null = null

	const refresh = (health: ArenaReadHealth): void => {
		snapshot = projectArenaEvents([...byId.values()], health, refusals)
		chainClock = arenaChainClock({
			stateCommitments: snapshot.stateCommitments,
			commitmentForks: snapshot.commitmentForks,
			now: Math.floor(Date.now() / 1000),
			previous: chainClock,
		})
	}

	try {
		for await (const item of read.events({ signal: options.signal })) {
			if (item.type === 'events') {
				for (const event of item.events) {
					const prior = byId.get(event.id)
					if (prior === undefined) byId.set(event.id, event)
					else for (const relay of event.relays) if (!prior.relays.includes(relay)) prior.relays.push(relay)
				}
				refresh(snapshot.health)
				options.onProgress?.({
					snapshot,
					status: 'loading',
					relayHealth: arenaSurfaceRelayCounts(snapshot.health),
					chainClock,
				})
				continue
			}
			if (item.type === 'refused') {
				refusals.push(...item.refusals)
				continue
			}
			refresh(item.health)
			break
		}

		// The read's own budget can leave an acceptance behind: kind 1449 carries
		// three schemas the relay answers in bursts (so a `limit`-bounded window
		// over the kind can hold no admission at all), and the relay answers the
		// arena REQ filter by filter — the admissions arrive last, and a read that
		// reaches its deadline drops the tail it had not consumed. Both were
		// measured on the live relay, 2026-11-20. A discovery surface must not gate
		// a lot the chain accepted on "no fact read", so this asks the read for
		// exactly the acceptances it is missing — one bounded REQ, by the create's
		// own id, opened only when something is missing — and projects once more.
		const missing = unadmittedCreateIds([...byId.values()])
		if (missing.length > 0) {
			const fetched = await read.missingCreateAdmissions([...byId.values()], { signal: options.signal })
			for (const event of fetched.events) {
				const prior = byId.get(event.id)
				if (prior === undefined) byId.set(event.id, event)
				else for (const relay of event.relays) if (!prior.relays.includes(relay)) prior.relays.push(relay)
			}
			refusals.push(...fetched.refusals)
			if (fetched.events.length > 0 || fetched.refusals.length > 0) refresh(snapshot.health)
		}
	} finally {
		read.close()
	}

	return {
		snapshot,
		status: arenaSurfaceStatus(snapshot.health),
		relayHealth: arenaSurfaceRelayCounts(snapshot.health),
		chainClock,
	}
}

/**
 * The React seam for the routes.
 *
 * Relays are the app's own query relays (`webRelayPolicy('query')`), the store
 * is the shared read context's, and `now` is deliberately not a dependency: it
 * is projection input, not read input.
 */
export function useArenaSurfacesRead(): ArenaSurfacesReadState {
	const [state, setState] = useState<ArenaSurfacesReadState>(EMPTY_STATE)

	const relays = useMemo(() => [...webRelayPolicy('query')], [])
	const relaysKey = relays.join('|')

	useEffect(() => {
		const controller = new AbortController()
		let cancelled = false

		const read = createWebArenaAuctionRead({
			relays,
			store: getReadContext().store as unknown as EventStorePort<Event>,
		})

		void collectArenaSurfacesRead(read, {
			signal: controller.signal,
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
	}, [relays, relaysKey])

	return state
}
