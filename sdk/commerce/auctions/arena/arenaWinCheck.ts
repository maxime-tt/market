/**
 * `arenaWinCheck.ts` — the arena win check's decision, lifted out of the monitor
 * hook so it is testable without a relay or React.
 *
 * The hook (`useAuctionWinMonitor.ts`) owns the transport: it discovers the
 * user's own bids, reads each watched lot with the arena read, and hands the
 * reads here. This module decides what to do with them — queue a win for a
 * proven verdict, drop a stale one, and never confuse a failed read with a loss.
 *
 * Pure: no React, no NDK, no relay. Every side effect is an injected port.
 */

import { arenaWinFactFor, type ArenaWinFact } from './arenaWinRead'
import type { ArenaAuctionView } from './arenaRead'
import type { AuctionWonPayload } from './win'

/** One lot the user bid on: enough to read it and to address its page. */
export interface WatchableLot {
	/** `1440:<seller>:<d>`. */
	coordinate: string
	/** The lot's seller pubkey. */
	seller: string
	/** The lot's `d` tag. */
	d: string
	/** The lot's root 1440 event id — the identity the queue de-duplicates on. */
	rootEventId: string
}

/** The I/O the win check runs against, injected so the decision is testable without a relay. */
export interface AuctionWinWatchPorts {
	/** Discover the lots `pubkey` has bid on. */
	discoverBidLots(pubkey: string): Promise<WatchableLot[]>
	/** Read one lot's canonical arena view, or `null` when the read delivered no lot. */
	readAuctionLot(lot: WatchableLot): Promise<ArenaAuctionView | null>
	/** Queue a win (the queue de-duplicates by notification id). */
	enqueueWin(payload: AuctionWonPayload): void
	/** Drop any queued win for this auction root. */
	removeWinForAuction(auctionRootEventId: string): void
}

/** The winning fact as the notification payload the modal renders. */
export function auctionWinPayloadFor(fact: ArenaWinFact, bidderPubkey: string): AuctionWonPayload {
	return {
		bidderPubkey,
		auctionRootEventId: fact.rootEventId,
		bidEventId: fact.bidEventId,
		verdictEventId: fact.verdictEventId,
		bidAmount: fact.bidAmount,
		lotD: fact.d,
		lotSeller: fact.seller,
	}
}

/**
 * One pass of the win check.
 *
 * For every lot the user bid on: read it, and
 *  - a winner verdict for the user's own bid → queue the win (and remember the
 *    root as announced);
 *  - a delivered read whose **latest verdict** does not name the user the winner →
 *    drop any win queued (or persisted) for that root;
 *  - a read that delivered **no** verdict, or no lot at all (`null`) → do nothing.
 *    An open lot and a failed read are not evidence of anything, and must never
 *    dismiss a win that really was queued.
 *
 * `announced` is the caller's cross-poll memory of the roots a win was queued for.
 */
export async function checkAuctionWins(pubkey: string, ports: AuctionWinWatchPorts, announced: Set<string>): Promise<void> {
	const lots = await ports.discoverBidLots(pubkey)
	for (const lot of lots) {
		const view = await ports.readAuctionLot(lot)
		if (view === null) continue

		const fact = arenaWinFactFor(view, pubkey)
		if (fact === null) {
			// A delivered verdict that does not name this bidder the winner is
			// authoritative even on the first pass — including a persisted reminder
			// from an earlier session. No verdict at all is not a loss.
			if (view.verdicts.length > 0) {
				announced.delete(lot.rootEventId)
				ports.removeWinForAuction(lot.rootEventId)
			}
			continue
		}

		announced.add(fact.rootEventId)
		ports.enqueueWin(auctionWinPayloadFor(fact, pubkey))
	}
}
