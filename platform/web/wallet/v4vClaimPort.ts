/**
 * `v4vClaimPort.ts` — the web host's bounded relay reads for a V4V recipient's claim.
 *
 * {@link discoverV4vClaimLegs} (`sdk/commerce/auctions/arena/v4vClaimDiscovery.ts`)
 * is pure: it asks a {@link V4vClaimReadPort} for one auction's bid ids and those
 * bids' settlement carriers, then matches every carried proof's P2PK lock to the
 * recipient's key. This module is that port over the app's **existing** bounded
 * read seam (`createWebRelayReadContext` over `getReadContext().store`, the
 * `useArenaSettlementCourier.ts` idiom) — no second relay client, no NDK.
 *
 * **Why `#e` and `#bid`, not `#a`.** A bid's `a` value is
 * `1440:<64 hex>:<36-char uuid>` = 106 chars, and a relay refuses to index a tag
 * value longer than 100 (`arenaRead.ts:195-215`), so a `#a` query is answered
 * with a *confident zero* by the relays that matter. A bid's `e` tag is the
 * create's 64-hex event id and every carrier's `bid` tag is a 64-hex bid event
 * id; both are indexed. The discovery's `readBidIdsForAuction(coordinate)` method
 * therefore reads by the auction's **create event id**, and
 * `readCarriersForBids(bidIds)` reads `#bid` in batches, exactly as
 * `useArenaSettlementCourier.ts:331-334` reads its own bids' carriers.
 *
 * **An unreadable relay is a named failure, not a throw.** The discovery port's
 * methods answer arrays, so a read that fails cannot be told apart from an empty
 * answer by shape. This port therefore never throws: it records the first failed
 * read on {@link WebV4vClaimReadPort.failure} (`v4vclaim.relay_unreadable`) and
 * answers with what it did read. The host checks that record after discovery and
 * reports `relay-unreadable` instead of misreading silence as "no bids".
 *
 * Reads only. Nothing here publishes, signs or spends.
 */

import type { EventStorePort, EventFilter } from '@sdk/core/event-store'
import type { Event } from '@sdk/core/nostr-io'
import { V4V_CLAIM_BID_KIND, V4V_CLAIM_CARRIER_KIND, type V4vClaimReadPort } from '@sdk/commerce/auctions/arena/v4vClaimDiscovery'
import type { ArenaSettlementCarrierEventLike } from '@sdk/commerce/auctions/arena/arenaSettlementCarrierRead'
import { webArenaRelays } from '@platform/web/auctions/relay/arenaRelays'
import { getReadContext } from '@platform/web/readContext'
import { createWebRelayReadContext } from '@platform/web/sdkNostrIo'

/** A read's own hard deadline (the seam's default is the same 8 s). */
export const V4V_CLAIM_READ_DEADLINE_MS = 8_000
/** The relay's per-filter answer budget the bid read asks for (its own per-filter cap). */
export const V4V_CLAIM_READ_LIMIT = 500
/**
 * Bid ids per `#bid` REQ. One REQ names many bids instead of one per bid; the
 * cap keeps a filter inside what a relay accepts, the same `BID_BATCH` the
 * courier uses.
 */
export const V4V_CLAIM_CARRIER_BATCH = 100
/**
 * Carriers a single bid may have: one per courier, and a move is carried by a
 * handful at most. Budgeting `bidIds × 4` keeps a multi-courier move in one
 * answer without spending the whole filter cap on one bid (the courier's own
 * `inspectBids` uses the same 4×).
 */
const CARRIERS_PER_BID = 4

/** The stable name of an unreadable relay. */
export const V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE = 'v4vclaim.relay_unreadable' as const

/** One failed read, named rather than thrown. */
export interface V4vClaimPortFailure {
	refusal: typeof V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE
	detail: string
}

/** The port plus the record of the last read that failed (`null` when every read settled). */
export interface WebV4vClaimReadPort extends V4vClaimReadPort {
	/**
	 * The failure of the **most recent** discovery read, or `null`. A caller that
	 * ran discovery must check this before treating an empty result as "nothing
	 * there": a relay that never answered is not an auction without bids.
	 */
	failure(): V4vClaimPortFailure | null
}

/** The one method this port needs from an `EventReadContext` (the seam's bounded `fetch`). */
export interface V4vClaimRelayRead {
	fetch(filters: readonly EventFilter[]): Promise<Event[]>
}

export interface V4vClaimPortOptions {
	/** The auction's kind-1440 create event id — the indexed `e` tag every bid carries. */
	createEventId: string
	/**
	 * An injected read (the `fetch` of an `EventReadContext`). Tests pass one over
	 * a fake store; the app leaves it out and gets the shared relay seam.
	 */
	read?: V4vClaimRelayRead
	/** The store the default seam is built over. Default `getReadContext().store`. */
	store?: EventStorePort<Event>
	/** The relays the default seam reads. Default `webArenaRelays()`. */
	relays?: readonly string[]
	/** Hard deadline for the default seam's reads. Default {@link V4V_CLAIM_READ_DEADLINE_MS}. */
	deadlineMs?: number
	/** Per-filter answer budget. Default {@link V4V_CLAIM_READ_LIMIT}. */
	limit?: number
	/** Bid ids per `#bid` REQ. Default {@link V4V_CLAIM_CARRIER_BATCH}. */
	carrierBatch?: number
}

/** `ids` in slices of at most `size`. */
function batchesOf(ids: readonly string[], size: number): string[][] {
	const out: string[][] = []
	const stride = Math.max(1, Math.floor(size))
	for (let i = 0; i < ids.length; i += stride) out.push(ids.slice(i, i + stride))
	return out
}

/** The bid a carrier names, from its `bid` tag. */
function taggedBid(event: ArenaSettlementCarrierEventLike): string | null {
	for (const tag of event.tags) {
		if (tag[0] === 'bid' && typeof tag[1] === 'string' && tag[1].length > 0) return tag[1].toLowerCase()
	}
	return null
}

/**
 * Build the recipient's read port for one auction.
 *
 * `readBidIdsForAuction` asks
 * `{ kinds: [1441], '#e': [createEventId], limit }` and answers the events' ids.
 * `readCarriersForBids` asks, per batch of {@link V4V_CLAIM_CARRIER_BATCH} ids,
 * `{ kinds: [1452], '#bid': <batch>, limit: min(limit, batch.length × 4) }`, and
 * answers the carriers (deduped by event id across batches, which may overlap
 * when two batches' answers race a relay).
 */
export function createV4vClaimPort(options: V4vClaimPortOptions): WebV4vClaimReadPort {
	const createEventId = options.createEventId.trim()
	const deadlineMs = options.deadlineMs ?? V4V_CLAIM_READ_DEADLINE_MS
	const limit = options.limit ?? V4V_CLAIM_READ_LIMIT
	const carrierBatch = options.carrierBatch ?? V4V_CLAIM_CARRIER_BATCH

	let read: V4vClaimRelayRead | null = options.read ?? null
	let failure: V4vClaimPortFailure | null = null

	const relayRead = (): V4vClaimRelayRead => {
		if (read === null) {
			const store = options.store ?? (getReadContext().store as unknown as EventStorePort<Event>)
			read = createWebRelayReadContext(store, options.relays ?? webArenaRelays(), { deadlineMs })
		}
		return read
	}

	const fail = (detail: string): void => {
		failure = { refusal: V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE, detail }
	}

	return {
		async readBidIdsForAuction(_coordinate: string): Promise<readonly string[]> {
			// The coordinate is discovery's identity for the auction; the relay is
			// addressed by the create's `e`, because the coordinate's 106-char `a`
			// is not indexed (see the module doc).
			failure = null
			let events: Event[]
			try {
				events = await relayRead().fetch([{ kinds: [V4V_CLAIM_BID_KIND], '#e': [createEventId], limit }])
			} catch (error) {
				fail(`the bid read for create ${createEventId} failed: ${error instanceof Error ? error.message : String(error)}`)
				return []
			}
			const ids = new Set<string>()
			for (const event of events) if (typeof event.id === 'string' && event.id !== '') ids.add(event.id)
			return [...ids]
		},

		async readCarriersForBids(bidIds: readonly string[]): Promise<readonly ArenaSettlementCarrierEventLike[]> {
			failure = null
			const unique = [...new Set(bidIds.filter((id) => typeof id === 'string' && id !== ''))]
			if (unique.length === 0) return []

			const reads = batchesOf(unique, carrierBatch).map(async (batch) => {
				try {
					return await relayRead().fetch([
						{
							kinds: [V4V_CLAIM_CARRIER_KIND],
							'#bid': batch,
							limit: Math.min(limit, batch.length * CARRIERS_PER_BID),
						},
					])
				} catch (error) {
					fail(`the carrier read for ${batch.length} bid(s) failed: ${error instanceof Error ? error.message : String(error)}`)
					return []
				}
			})

			const carried = new Map<string, ArenaSettlementCarrierEventLike>()
			for (const events of await Promise.all(reads)) {
				for (const event of events) {
					// The port is bounded to these bids; a leaky read must not inject a
					// carrier for another auction's bid (discovery filters again too).
					const bid = taggedBid(event)
					if (bid === null || !unique.includes(bid)) continue
					carried.set(event.id, event)
				}
			}
			return [...carried.values()]
		},

		failure(): V4vClaimPortFailure | null {
			return failure
		},
	}
}
