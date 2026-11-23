/**
 * `auctionSurfacesRead.ts` — the platform-side adapter that turns the verified
 * arena read into the plain read-models the 1440-series auction surfaces render
 * (`ui/auction/arena/`).
 *
 * ## Why this lives on the platform side
 *
 * `ui/AGENTS.md:18-28` forbids `ui/` importing `@platform/…`, `nostr-tools` or
 * `applesauce-*`, and `ui/AGENTS.md:120` forbids data fetching in `ui/`
 * outright. `ui/AGENTS.md:38-41` says a data adapter "is invoked by the
 * platform/assembler and passed down as props". This is that adapter, exactly as
 * `platform/web/storefront/auctionListRead.ts` is the block's.
 *
 * ## It adds no read logic
 *
 * Everything here is a **projection** of `ArenaAuctionView` — the shape
 * `arenaAuctionRead.ts` already produces, with relays, provenance, divergence
 * and health. This module does not open a subscription of its own, does not
 * re-parse an event, and does not re-derive a canonical version. It only decides
 * what a view may say.
 *
 * Two rules it enforces, both ported from the storefront adapter because they
 * are the same read:
 *
 * 1. **The live read, not `snapshot()`.** The read module records a measured
 *    trap (`arenaAuctionRead.ts:66-72`): on a bounded read the web transport
 *    turns a connection failure into an empty array, so a dead relay is
 *    indistinguishable from an empty one. "No auctions" and "no relay answered"
 *    are different sentences, so the collector consumes `events()` and keeps the
 *    live health.
 * 2. **`null` over `0`.** A create with no duration has no end; a bid with no
 *    readable amount contributes no position; a verdict nobody published is
 *    unknown. {@link toAuctionCardModel} carries those as `null` and the views
 *    say so.
 */

import { lotGallery } from '@sdk/commerce/auctions/lotMedia'
import { useEffect, useMemo, useState } from 'react'
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { getReadContext } from '@platform/web/readContext'
import { webRelayPolicy } from '@platform/web/sdkNostrIo'
import {
	isFollowedAuction,
	projectArenaEvents,
	unadmittedCreateIds,
	type ArenaAuctionEvent,
	type ArenaAuctionSnapshot,
	type ArenaAuctionView,
	type ArenaReadHealth,
	type ArenaRefusedEvent,
	type ArenaVerdictDivergence,
} from '@sdk/commerce/auctions/arena'
import { createWebArenaAuctionRead } from '@platform/web/auctions/relay/arenaAuctionRead'
import { receiptParamsVersionMismatch, type ParsedArenaReceipt } from '@sdk/commerce/auctions/arena'
import { auctionListStatus, relayCounts } from '@platform/web/storefront/auctionListRead'
import { arenaChainClock } from '@platform/web/auctions/relay/arenaClock'
import type {
	ArenaAuctionBidModel,
	ArenaAuctionCardModel,
	ArenaAuctionDetailModel,
	ArenaAuctionPhase,
	ArenaBidAdmissionModel,
	ArenaChainClockModel,
	ArenaCreateAcceptanceModel,
	ArenaCreateRefusalModel,
	ArenaEndSource,
	ArenaReceiptModel,
	ArenaRelayCounts,
	ArenaSurfaceStatus,
	ArenaVerdictPanelModel,
	ArenaVerdictRelayDivergence,
	ArenaVerdictRow,
} from '@sdk/commerce/auctions/arena'

// =========================================================================
// Read state
// =========================================================================

/**
 * The read's health as the one word the surfaces render.
 *
 * This is deliberately **the same function** the storefront block uses
 * (`auctionListStatus`), not a second copy of the rule: one read has one
 * honesty rule, and two implementations of it would eventually disagree.
 */
export function arenaSurfaceStatus(health: ArenaReadHealth): ArenaSurfaceStatus {
	return auctionListStatus(health)
}

/** Health → the two numbers a surface may state. */
export function arenaSurfaceRelayCounts(health: ArenaReadHealth): ArenaRelayCounts {
	return relayCounts(health)
}

// =========================================================================
// Projections
// =========================================================================

/**
 * The chain's acceptance of a lot's create, as the read-models state it.
 *
 * The **gate** itself — whether the lot is followed at all — is
 * `isFollowedAuction` in `arenaAuctionRead.ts`, the module that owns the view
 * and its `createAdmit` field; this projection only renders that answer for a
 * surface.
 */
export function createAcceptanceOf(view: ArenaAuctionView): ArenaCreateAcceptanceModel {
	const admit = view.createAdmit
	if (admit === null) return { accepted: false, acceptedHeight: null, admitEventId: null }
	return { accepted: true, acceptedHeight: admit.acceptedHeight, admitEventId: admit.eventId }
}

/**
 * The **create-derived** end: `root.created_at + duration_seconds`, or `null`
 * when the create stated no positive duration. This is the end the create
 * states, not the end the chain committed; a surface that shows it must label
 * it as create-derived (`ARENA_CREATE_DERIVED_END_LABEL`).
 */
export function auctionCreateDerivedEndsAt(view: ArenaAuctionView): number | null {
	const duration = view.content.durationSec
	// A create with no duration has no end to state. `0` is treated the same: an
	// auction that lasts zero seconds is not a fact this adapter will assert.
	if (duration === null || duration <= 0) return null
	// The **root** create's `created_at`, not the canonical version's: a seller
	// editing the title moves the canonical timestamp, and an end time that
	// moves when a title changes is not an end time.
	return view.rootCreatedAt + duration
}

/**
 * The end the lot view should show: the chain's **committed end** (kind 1449)
 * when one was read, otherwise the **create-derived** end. Together with
 * {@link endSourceOf} this keeps the two from ever being conflated.
 */
export function auctionEndsAt(view: ArenaAuctionView): number | null {
	if (view.committedEnd !== null) return view.committedEnd.endTime
	return auctionCreateDerivedEndsAt(view)
}

/** Where a lot's displayed end comes from — the honesty flag the countdown carries. */
export function endSourceOf(view: ArenaAuctionView): ArenaEndSource {
	if (view.committedEnd !== null) return 'committed'
	if (auctionCreateDerivedEndsAt(view) !== null) return 'create-derived'
	return 'unknown'
}

/**
 * The lot's phase — **the one place acceptance is decided for the surfaces**.
 *
 * A lot the chain has not accepted is `unaccepted` whatever its clock says: the
 * app does not follow it at all, so nothing may open it for bidding, no
 * countdown may run on it and no funding floor may be offered. That gate is
 * here rather than in each surface, so the countdown, the bid rules and the
 * funding-locktime floor all hang off one answer.
 *
 * Past the gate, the phase is the create/committed end as before: `unknown`
 * when no end can be read (never a guessed deadline), else open/ended at `now`.
 */
export function auctionPhase(view: ArenaAuctionView, now: number): ArenaAuctionPhase {
	if (!isFollowedAuction(view)) return 'unaccepted'
	const endsAt = auctionEndsAt(view)
	if (endsAt === null) return 'unknown'
	return now < endsAt ? 'open' : 'ended'
}

/**
 * The divergence record for one auction, if the read found one.
 *
 * `verdictDivergence[].auctionId` is the **raw** `auction_id` a verdict event
 * carried (the read groups by it before resolution), so it may be a full
 * `1440:<seller>:<d>` coordinate or a bare `d`. Both are matched; nothing else
 * is, because a fuzzy match is how a divergence gets attached to the wrong
 * auction.
 */
export function divergenceFor(view: ArenaAuctionView, divergences: readonly ArenaVerdictDivergence[]): ArenaVerdictRelayDivergence | null {
	const match = divergences.find((entry) => entry.auctionId === view.coordinate || entry.auctionId === view.d)
	if (match === undefined) return null
	const byRelay: Record<string, string[]> = {}
	for (const [relay, outcomes] of Object.entries(match.byRelay)) byRelay[relay] = [...outcomes].sort()
	return { auctionId: view.coordinate, byRelay }
}

/** Distinct validator keys among a set of verdicts; a verdict with no `p` tag counts as one key. */
function validatorKeys(verdicts: ArenaAuctionView['verdicts']): string[] {
	const keys = new Set<string>()
	for (const verdict of verdicts) keys.add(verdict.validatorPubkey ?? '')
	return [...keys]
}

/** The verdict outcomes a view carries, de-duplicated and sorted. */
function outcomesOf(verdicts: ArenaAuctionView['verdicts']): string[] {
	return [...new Set(verdicts.map((verdict) => verdict.outcome))].sort()
}

export interface ArenaSurfaceContext {
	/** Unix seconds, supplied by the caller so the projection stays pure. */
	now: number
	/** The read state, as `arenaSurfaceStatus` computed it. */
	status: ArenaSurfaceStatus
	/** The snapshot's divergence list — `snapshot.verdictDivergence`. */
	divergences?: readonly ArenaVerdictDivergence[]
	/**
	 * The params version the app currently holds (from a 1448 read), when it has
	 * one. A receipt whose `params_version` differs is **flagged**, never refused:
	 * the money moved, and the signature, the roster and the anchor are the gate.
	 * Absent → the mismatch can't be computed, and stays `null`.
	 */
	heldParamsVersion?: string | null
	/**
	 * The **effective** `min_increment_bps` (`Params.MinIncrementBps`) the app
	 * last read from the kind-1448 params event, when it has one. Carried into the
	 * detail model so the bid floor can apply the chain's own raise rule. Absent
	 * (or `null`) → the params have not been read, and the raise floor refuses
	 * rather than inventing a raise from the lot's create-time `min_increment`.
	 */
	minIncrementBps?: number | null
}

/** One canonical auction → the card model. */
export function toAuctionCardModel(view: ArenaAuctionView, context: ArenaSurfaceContext): ArenaAuctionCardModel {
	const endsAt = auctionEndsAt(view)
	const createDerivedEndsAt = auctionCreateDerivedEndsAt(view)
	// `verdicts` arrives sorted by height descending (`arenaAuctionRead.ts:901`),
	// so the first entry is the highest-anchored verdict the read saw. Picking
	// any other would state an older state over a newer one.
	const verdict = view.verdicts[0]?.outcome ?? null
	const divergence = context.divergences ? divergenceFor(view, context.divergences) : null

	return {
		coordinate: view.coordinate,
		seller: view.seller,
		d: view.d,
		title: view.content.title,
		imageUrl: view.content.image,
		startingBid: view.content.startPrice,
		topBidTotal: view.topBid?.total ?? null,
		bidCount: view.bids.length,
		bidsWithoutAmount: view.bidsWithoutAmount,
		endsAt,
		endSource: endSourceOf(view),
		createDerivedEndsAt,
		committedEndHeight: view.committedEnd?.height ?? null,
		committedEndOrdinal: view.committedEnd?.extensionOrdinal ?? null,
		phase: auctionPhase(view, context.now),
		verdict,
		verdictCount: view.verdicts.length,
		validatorCount: validatorKeys(view.verdicts).length,
		divergent: divergence !== null,
		relayCount: view.relays.length,
	}
}

/** One parsed receipt → the display model. The proof secrets are not carried here. */
export function toReceiptModel(receipt: ParsedArenaReceipt, heldParamsVersion: string | null | undefined): ArenaReceiptModel {
	return {
		eventId: receipt.eventId,
		bidId: receipt.bidId,
		outcome: receipt.outcome,
		height: receipt.height,
		blockHash: receipt.blockHash,
		settledAt: receipt.settledAt,
		paramsVersion: receipt.paramsVersion,
		paramsVersionMismatch: receiptParamsVersionMismatch(receipt, heldParamsVersion),
		outputs: receipt.outputs.map((output) => ({ recipient: output.recipient, amount: output.amount, id: output.id })),
		total: receipt.total,
		destinationCount: receipt.outputs.length,
		outputsWithoutAmount: receipt.outputsWithoutAmount,
	}
}

/** One canonical auction → the detail model. */
export function toAuctionDetailModel(view: ArenaAuctionView, context: ArenaSurfaceContext): ArenaAuctionDetailModel {
	const bids: ArenaAuctionBidModel[] = view.bids.map((bid) => ({
		eventId: bid.eventId,
		bidder: bid.bidder,
		createdAt: bid.createdAt,
		amount: bid.amount,
		relays: [...bid.relays],
	}))
	const positions = Object.entries(view.positions)
		.map(([bidder, total]) => ({ bidder, total }))
		// Known positions rank first, best first; a bidder whose position is not
		// known (`total === null`) sorts last — never as a `0`, which would place
		// them below everyone and read as a position the read never computed.
		.sort((a, b) => {
			if (a.total === null || b.total === null) {
				if (a.total === b.total) return a.bidder.localeCompare(b.bidder)
				return a.total === null ? 1 : -1
			}
			return b.total - a.total || a.bidder.localeCompare(b.bidder)
		})

	const receipts = view.receipts.map((receipt) => toReceiptModel(receipt, context.heldParamsVersion))

	// The chain's refusal of this create, verbatim. `null` when none was read —
	// which is not "accepted", it is "no refusal read".
	const createRefusal: ArenaCreateRefusalModel | null =
		view.createRefusal === null
			? null
			: {
					reason: view.createRefusal.reason,
					height: view.createRefusal.height,
					refusalEventId: view.createRefusal.refusalEventId,
				}

	// The chain's refusals of this lot's bids, keyed by the refused bid's event
	// id (a 1450 carries `event_id`, and the only bids it can name for this lot
	// are this lot's own). Verbatim reasons only.
	const bidRefusals: Record<string, ArenaCreateRefusalModel> = {}
	for (const refusal of view.bidRefusals) {
		bidRefusals[refusal.createEventId] = {
			reason: refusal.reason,
			height: refusal.height,
			refusalEventId: refusal.refusalEventId,
		}
	}

	// The chain's admissions of this lot's bids, keyed by the admitted bid's
	// event id — the map a submission consults. The read keeps them deduped by bid
	// id at the earliest anchored height, so a re-publication never shadows the
	// height the bid was admitted at.
	const admissions: Record<string, ArenaBidAdmissionModel> = {}
	for (const admit of view.admissions) {
		admissions[admit.bidId] = {
			bidId: admit.bidId,
			bidder: admit.bidder,
			amount: admit.amount,
			position: admit.position,
			highBid: admit.highBid,
			height: admit.height,
			blockHash: admit.blockHash,
			eventId: admit.eventId,
			validatorPubkey: admit.signerPubkey,
		}
	}

	// A refund receipt names a bid_id; a position is a bidder. Map each refund to
	// the bidder of the bid it names, keeping the earliest anchored height.
	const bidderByBidId = new Map<string, string>()
	for (const bid of view.bids) bidderByBidId.set(bid.eventId, bid.bidder)
	const refundsByBidder: Record<string, number> = {}
	for (const receipt of view.receipts) {
		if (receipt.outcome !== 'refund') continue
		const bidder = bidderByBidId.get(receipt.bidId)
		if (bidder === undefined) continue
		const prior = refundsByBidder[bidder]
		if (prior === undefined || receipt.height < prior) refundsByBidder[bidder] = receipt.height
	}

	return {
		...toAuctionCardModel(view, context),
		description: view.content.description,
		media: lotGallery(view.content.image, view.content.media),
		minIncrement: view.content.minIncrement,
		minIncrementBps: context.minIncrementBps ?? null,
		mode: view.content.mode,
		windowSec: view.content.windowSec,
		durationSec: view.content.durationSec,
		sellerWallet: view.content.sellerWallet,
		v4vSplit: view.content.v4vSplit,
		versions: view.versions,
		rootEventId: view.rootEventId,
		canonicalEventId: view.canonicalEventId,
		rootCreatedAt: view.rootCreatedAt,
		bids,
		positions,
		receipts,
		refundsByBidder,
		settleReceipt: view.settleReceipt === null ? null : toReceiptModel(view.settleReceipt, context.heldParamsVersion),
		createRefusal,
		acceptance: createAcceptanceOf(view),
		bidRefusals,
		admissions,
	}
}

/**
 * One canonical auction → the verdict-panel model.
 *
 * Rows are kept **one per published verdict event**, in the read's own order
 * (height descending, then validator key). Nothing is merged per validator and
 * nothing is counted into a quorum, because there is no quorum rule to apply.
 * The projection also carries the lot's {@link ArenaVerdictPanelModel.phase},
 * so an empty panel can say *why* it has no rows.
 */
export function toVerdictPanelModel(view: ArenaAuctionView, context: ArenaSurfaceContext): ArenaVerdictPanelModel {
	const rows: ArenaVerdictRow[] = view.verdicts.map((verdict) => ({
		validator: verdict.validatorPubkey,
		outcome: verdict.outcome,
		height: verdict.height,
		blockHash: verdict.blockHash,
		bidId: verdict.bidId,
		payoutTokenSha256: verdict.payoutTokenSha256,
		derivedFrom: verdict.derivedFrom,
	}))

	return {
		auctionId: view.coordinate,
		// The same end the countdown uses, judged at the same instant: the panel
		// states the lot's phase when it holds no rows, so an open lot says it has
		// not closed rather than implying a chain absence.
		phase: auctionPhase(view, context.now),
		rows,
		validatorCount: validatorKeys(view.verdicts).length,
		outcomes: outcomesOf(view.verdicts),
		divergence: context.divergences ? divergenceFor(view, context.divergences) : null,
	}
}

/** The auction a coordinate names, or `null` when the read did not deliver it. */
export function findAuction(snapshot: ArenaAuctionSnapshot, coordinate: string): ArenaAuctionView | null {
	return snapshot.auctions.find((auction) => auction.coordinate === coordinate) ?? null
}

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
