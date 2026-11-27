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

/** The queue ports both checks share. */
type WinQueuePorts = Pick<AuctionWinWatchPorts, 'enqueueWin' | 'removeWinForAuction'>

/**
 * The decision for one lot's **already-read** view, shared by the full pass and
 * the watched-lot pass so both queue, drop and remember exactly alike:
 *  - a winner verdict for the user's own bid → queue the win (and remember the
 *    root as announced);
 *  - a delivered read whose **latest verdict** does not name the user the winner →
 *    drop any win queued (or persisted) for that root;
 *  - a read that delivered **no** verdict → do nothing. An open lot is not a loss,
 *    and must never dismiss a win that really was queued.
 */
function applyLotView(lot: WatchableLot, view: ArenaAuctionView, pubkey: string, ports: WinQueuePorts, announced: Set<string>): void {
	const fact = arenaWinFactFor(view, pubkey)
	if (fact === null) {
		// A delivered verdict that does not name this bidder the winner is
		// authoritative even on the first pass — including a persisted reminder
		// from an earlier session. No verdict at all is not a loss.
		if (view.verdicts.length > 0) {
			announced.delete(lot.rootEventId)
			ports.removeWinForAuction(lot.rootEventId)
		}
		return
	}

	announced.add(fact.rootEventId)
	ports.enqueueWin(auctionWinPayloadFor(fact, pubkey))
}

/**
 * One pass of the win check.
 *
 * For every lot the user bid on: read it, and apply {@link applyLotView}. A read
 * that delivered no lot at all (`null`) is not evidence of anything and is
 * skipped.
 *
 * `announced` is the caller's cross-poll memory of the roots a win was queued for.
 */
export async function checkAuctionWins(pubkey: string, ports: AuctionWinWatchPorts, announced: Set<string>): Promise<void> {
	const lots = await ports.discoverBidLots(pubkey)
	for (const lot of lots) {
		const view = await ports.readAuctionLot(lot)
		if (view === null) continue
		applyLotView(lot, view, pubkey, ports, announced)
	}
}

/**
 * The two reads a watched lot is resolved through: the app relay first, the
 * wider query set only on absence.
 */
export interface WatchedLotReads {
	/** The app relay's own answer — the cheapest read that can carry the verdict. */
	narrow(lot: WatchableLot): Promise<ArenaAuctionView | null>
	/** The wider query set, asked only when the narrow read delivered no verdict. */
	wide(lot: WatchableLot): Promise<ArenaAuctionView | null>
}

/**
 * Resolve one lot's view with the app relay on the critical path: ask the narrow
 * read first, and the wider query set **only when it delivered no verdict** (a
 * `null` read, or a view whose `verdicts` are empty). A win is therefore never
 * held for relays that never answer, while a deployment whose arena data lives
 * elsewhere still resolves through the wide read. The narrow view is kept when
 * the wide read adds nothing, so "no verdict" is answered honestly rather than
 * turned into "no lot".
 */
export async function readWatchedLotView(read: WatchedLotReads, lot: WatchableLot): Promise<ArenaAuctionView | null> {
	const narrow = await read.narrow(lot)
	if (narrow !== null && narrow.verdicts.length > 0) return narrow
	const wide = await read.wide(lot)
	return wide ?? narrow
}

/** The I/O the watched-lot check runs against, injected so the decision is testable without a relay. */
export interface WatchedLotWatchPorts {
	/** Read exactly the watched lot, app relay first (see {@link readWatchedLotView}). */
	readWatchedLot(lot: WatchableLot): Promise<ArenaAuctionView | null>
	/** Queue a win (the queue de-duplicates by notification id). */
	enqueueWin(payload: AuctionWonPayload): void
	/** Drop any queued win for this auction root. */
	removeWinForAuction(auctionRootEventId: string): void
}

/**
 * The **watched-lot** pass: evaluate the one lot the winner is looking at,
 * directly. It reads that lot (app relay first, wide only on absence) and applies
 * the same {@link applyLotView} decision the full pass applies per lot — so it
 * queues, drops and remembers exactly alike, but runs no `discoverBidLots` and
 * holds nothing else behind it. A view that is not the watched coordinate is
 * ignored: only this lot's verdict may surface from this lane.
 */
export async function checkWatchedLotWin(
	lot: WatchableLot,
	pubkey: string,
	ports: WatchedLotWatchPorts,
	announced: Set<string>,
): Promise<void> {
	const view = await ports.readWatchedLot(lot)
	if (view === null || view.coordinate !== lot.coordinate) return
	applyLotView(lot, view, pubkey, ports, announced)
}
