/**
 * `v4vClaimDiscovery.ts` — the recipient's side of a kind-1452 settlement
 * carrier: which of the courier's carried proofs are **its own** to claim.
 *
 * A carrier is addressed to no one in particular. Its tags are exactly
 * `['bid', <bidId>]`, `['outcome', …]` and `['p', <courierPubkey>]` — there is
 * no per-recipient `p` tag and no `a` tag — so a V4V recipient holding a
 * post-settlement share has nothing the app's own-bids subscription
 * (`platform/web/wallet/useArenaSettlementCourier.ts`, which only reads
 * carriers for bids the signed-in user **authored**) would ever deliver it.
 * What the recipient *does* hold is its own P2PK lock key, and every carried
 * proof holds a NUT-10 P2PK secret whose `data` names the destination key
 * (contract §5). Matching that key is the whole discovery.
 *
 * The read order is the auction's bids (kind 1441, `#a <coordinate>`), then
 * those bids' carriers (kind 1452, `#bid` — the only address a 1452 has, since
 * it carries no `a`), then the proofs. Both reads are injected through
 * {@link V4vClaimReadPort}, so this module owns no relay, no transport and no
 * React: a caller supplies bounded reads (one REQ per filter, the
 * `useArenaSettlementCourier.ts` idiom) and gets back claimable proofs.
 *
 * **Nothing here throws for a state a sweep meets.** An auction with no bids, a
 * bid with no carrier yet, a carrier that holds nobody's leg, and a malformed
 * carrier are all reported as named {@link V4vClaimRefusal}s, so one bad carrier
 * cannot abort a sweep. A malformed carrier keeps the **carrier reader's own**
 * refusal name (`carrier.bad_*`, `arenaSettlementCarrierRead.ts`) instead of
 * growing a second vocabulary for the same case.
 *
 * Pure: no network, no relay, no React. The injected port is the only effect.
 */

import { ARENA_AUCTION_BID_KIND, ARENA_SETTLEMENT_CARRIER_KIND } from '@sdk/commerce/auctions/constants'
import {
	auctionP2pkPubkeysMatch,
	getAuctionP2pkLockPubkeyFromSecret,
	normalizeAuctionP2pkPubkey,
} from '@sdk/commerce/auctions/auctionP2pk'
import { arenaAuctionCoordinate } from './arenaCreate'
import {
	ArenaSettlementCarrierError,
	parseArenaSettlementCarrierEvent,
	type ArenaSettlementCarrierEventLike,
	type ArenaSettlementCarrierRefusalName,
	type ArenaSettlementProof,
	type ParsedArenaSettlementCarrier,
} from './arenaSettlementCarrierRead'

// =========================================================================
// The injected read port
// =========================================================================

/**
 * The two bounded reads discovery needs. A caller implements them over its own
 * relay seam — one REQ each, the `useArenaSettlementCourier.ts` idiom — so this
 * module holds no transport type:
 *
 * - `readBidIdsForAuction(coordinate)` → `{ kinds: [V4V_CLAIM_BID_KIND], '#a': [coordinate], limit }`
 * - `readCarriersForBids(bidIds)`      → `{ kinds: [V4V_CLAIM_CARRIER_KIND], '#bid': bidIds, limit }`
 *
 * `readCarriersForBids` is called **once** with every bid id: a relay accepts a
 * multi-id `#bid` filter but caps its own answer, so the port batches or slices
 * internally when it must. Both methods are reads only — nothing here publishes.
 */
export interface V4vClaimReadPort {
	/** The kind-1441 bid event ids that address this auction coordinate (`#a`). */
	readBidIdsForAuction(coordinate: string): Promise<readonly string[]>
	/** The kind-1452 carrier events whose `bid` tag names one of `bidIds` (`#bid`). */
	readCarriersForBids(bidIds: readonly string[]): Promise<readonly ArenaSettlementCarrierEventLike[]>
}

/** Kind 1441 — the bid kind a `#a` auction read addresses. Re-exported, never re-invented here. */
export const V4V_CLAIM_BID_KIND = ARENA_AUCTION_BID_KIND

/** Kind 1452 — the carrier kind a `#bid` read addresses. Re-exported, never re-invented here. */
export const V4V_CLAIM_CARRIER_KIND = ARENA_SETTLEMENT_CARRIER_KIND

// =========================================================================
// Named refusals
//
// Names, never message strings, so a caller (and a test) can tell one finding
// from another. Discovery **reports** these, it does not throw them: a sweep
// reads many auctions and must survive every single one.
// =========================================================================

/** The auction read delivered no bids — nothing can have settled yet. */
export const V4V_CLAIM_REFUSAL_NO_BIDS = 'v4vclaim.no_bids' as const

/**
 * A bid the auction read delivered has no carrier. This is the legitimate
 * **"not settled yet"** state, not a failure: the chain may not have executed
 * the committed swap, or the courier may not have published. It is reported so
 * the caller can tell "nothing to claim yet" from "read nothing at all".
 */
export const V4V_CLAIM_REFUSAL_NO_CARRIER = 'v4vclaim.no_carrier' as const

/** A carrier whose carried proofs all belong to other parties (no leg matches the recipient's key). */
export const V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS = 'v4vclaim.no_matching_proofs' as const

/**
 * The refusal names discovery can report. The last arm is the **carrier
 * reader's** vocabulary (`carrier.bad_kind`, `carrier.bad_schema`, …): a
 * malformed carrier is already named there, and this module adds no second name
 * for it.
 */
export type V4vClaimRefusalName =
	| typeof V4V_CLAIM_REFUSAL_NO_BIDS
	| typeof V4V_CLAIM_REFUSAL_NO_CARRIER
	| typeof V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS
	| ArenaSettlementCarrierRefusalName

/** One finding that yielded no leg, tagged with the bid / carrier it came from. */
export interface V4vClaimRefusal {
	/** The 1441 bid this finding belongs to; `null` for the auction-level `no_bids`. */
	bidId: string | null
	/** The move's outcome when the carrier read far enough to name it; else `null`. */
	outcome: 'settle' | 'refund' | null
	/** The carrier event this finding is about; `null` when there was no carrier at all. */
	carrierEventId: string | null
	/** The stable refusal name — ours, or the carrier reader's for a malformed carrier. */
	refusal: V4vClaimRefusalName
	/** Human-readable detail. Never keyed on. */
	detail: string
}

// =========================================================================
// The result shapes
// =========================================================================

/**
 * One proof the recipient may redeem: the carrier's unblinded proof filtered to
 * the recipient's key. `{ id, amount, secret, C }` is exactly the Cashu proof
 * (`cashu-ts` `Proof`), so a caller feeds it to `getEncodedToken` →
 * `receiveTokenWithPrivkey` without re-reading or re-parsing the carrier; the
 * extra fields are the move it settles and the lock the match proved.
 */
export interface V4vClaimLeg {
	/** The 1441 bid whose escrow funded this leg. */
	bidId: string
	/** The move this leg settles (`content.outcome` of the carrier). */
	outcome: 'settle' | 'refund'
	/** The mint's keyset id (`cashu-ts` `Proof.id`). */
	id: string
	/** The sat amount (`cashu-ts` `Proof.amount`). */
	amount: number
	/** The NUT-10 P2PK secret verbatim (`cashu-ts` `Proof.secret`). */
	secret: string
	/** The proof's signature point (`cashu-ts` `Proof.C`). */
	C: string
	/** The carried DLEQ, when the carrier had one; `null` otherwise. */
	dleq: { e: string; s: string; r: string } | null
	/** The recipient's lock key, normalised to **x-only** hex — the key the match proved. */
	lockPubkey: string
}

/** Every leg of one move, `(bidId, outcome)` — a move may be carried by several couriers. */
export interface V4vClaimMove {
	/** `${bidId}\0${outcome}` — the identity the receipt record and both readers key on. */
	moveKey: string
	bidId: string
	outcome: 'settle' | 'refund'
	/** The carrier event the first leg came from; a later courier's legs append to the same move. */
	carrierEventId: string
	/** The recipient's legs, deduped by proof secret (one carrier of a move is enough). */
	legs: V4vClaimLeg[]
	/** `Σ legs[].amount`. */
	total: number
}

/** The discovery, keyed by move and by named refusal. */
export interface V4vClaimDiscoveryResult {
	/** The auction coordinate read (`1440:<seller>:<d>`). */
	coordinate: string
	/** The recipient's lock key, normalised to x-only hex. */
	recipientLockPubkey: string
	/** The bid ids the auction read delivered, in read order. */
	bidIds: readonly string[]
	/** The moves holding at least one of the recipient's legs, unique by `moveKey`, sorted by it. */
	moves: V4vClaimMove[]
	/** Every bid / carrier that yielded no leg, by name. */
	refusals: V4vClaimRefusal[]
	/** `Σ moves[].total`. */
	total: number
}

/** The auction to discover against: the coordinate itself, or the pieces to build it. */
export type V4vAuctionRef = string | { sellerPubkey: string; d: string }

/** The discovery request. */
export interface V4vClaimDiscoveryInput {
	/** The auction, as `1440:<seller>:<d>` or as `{ sellerPubkey, d }`. */
	auction: V4vAuctionRef
	/** The recipient's own P2PK lock key — x-only (64 hex) or compressed (66 hex). */
	recipientLockPubkey: string
}

// =========================================================================
// Helpers
// =========================================================================

/** The bid a carrier names, from its `bid` tag. */
function taggedBid(event: ArenaSettlementCarrierEventLike): string | null {
	for (const tag of event.tags) {
		if (tag[0] === 'bid' && typeof tag[1] === 'string' && tag[1].length > 0) return tag[1].toLowerCase()
	}
	return null
}

/**
 * One carrier's proofs that are locked to the recipient — the whole match.
 * `auctionP2pkPubkeysMatch` normalises both sides to x-only, so a key the
 * carrier pinned as `02…` matches a recipient holding `03…` (NIP-61 pins the
 * P2PK lock prefix); a raw string comparison would miss it. A proof whose secret
 * is not a readable P2PK condition is skipped, never allowed to abort the read.
 */
function recipientLegsForCarrier(
	carrier: { bid: string; outcome: 'settle' | 'refund'; proofs: ArenaSettlementProof[] },
	recipientLockPubkey: string,
): V4vClaimLeg[] {
	const legs: V4vClaimLeg[] = []
	for (const proof of carrier.proofs) {
		try {
			const lockedTo = getAuctionP2pkLockPubkeyFromSecret(proof.secret)
			if (!auctionP2pkPubkeysMatch(lockedTo, recipientLockPubkey)) continue
			legs.push({
				bidId: carrier.bid,
				outcome: carrier.outcome,
				id: proof.id,
				amount: proof.amount,
				secret: proof.secret,
				C: proof.C,
				dleq: proof.dleq,
				lockPubkey: normalizeAuctionP2pkPubkey(lockedTo),
			})
		} catch {
			// Not a readable P2PK condition (or a non-hex lock): not this recipient's leg.
			continue
		}
	}
	return legs
}

// =========================================================================
// The discovery
// =========================================================================

/**
 * Discover the V4V legs a recipient may claim from the carriers of one auction.
 *
 * Reads the auction's bids, then those bids' carriers in one bounded batch,
 * then filters every carrier's proofs to the recipient's key. Never throws for
 * a discovery state: every finding that yields no leg lands in `refusals` by
 * name (see {@link V4vClaimRefusalName}), so a caller may sweep many auctions
 * without a try/catch. The only throw is an unreadable `recipientLockPubkey`,
 * which is a caller bug (`normalizeAuctionP2pkPubkey`).
 *
 * A move carried by several couriers is one {@link V4vClaimMove}; its legs are
 * unioned and deduped by proof secret, so a partially-carried or duplicated move
 * cannot double a leg.
 */
export async function discoverV4vClaimLegs(
	port: V4vClaimReadPort,
	input: V4vClaimDiscoveryInput,
): Promise<V4vClaimDiscoveryResult> {
	const coordinate =
		typeof input.auction === 'string' ? input.auction : arenaAuctionCoordinate(input.auction.sellerPubkey, input.auction.d)
	const recipientLockPubkey = normalizeAuctionP2pkPubkey(input.recipientLockPubkey)

	const bidIds = [...new Set(await port.readBidIdsForAuction(coordinate))]
	if (bidIds.length === 0) {
		return {
			coordinate,
			recipientLockPubkey,
			bidIds: [],
			moves: [],
			refusals: [
				{
					bidId: null,
					outcome: null,
					carrierEventId: null,
					refusal: V4V_CLAIM_REFUSAL_NO_BIDS,
					detail: `no ${V4V_CLAIM_BID_KIND} bids address auction ${coordinate}`,
				},
			],
			total: 0,
		}
	}

	const wanted = new Set(bidIds.map((id) => id.toLowerCase()))
	const carrierEvents = await port.readCarriersForBids(bidIds)

	const refusals: V4vClaimRefusal[] = []
	const movesByKey = new Map<string, V4vClaimMove>()
	const secretsByMove = new Map<string, Set<string>>()
	/** Bids a carrier was read for, whether or not it parsed — so `no_carrier` is never doubled. */
	const bidsWithACarrier = new Set<string>()

	for (const event of carrierEvents) {
		const tagBid = taggedBid(event)
		// The port is bounded to `bidIds`, but a defensive filter keeps a leaky read
		// from injecting a carrier for an auction this discovery was not asked about.
		if (tagBid === null || !wanted.has(tagBid)) continue
		bidsWithACarrier.add(tagBid)

		let parsed: ParsedArenaSettlementCarrier
		try {
			parsed = parseArenaSettlementCarrierEvent(event)
		} catch (error) {
			if (!(error instanceof ArenaSettlementCarrierError)) throw error
			refusals.push({
				bidId: tagBid,
				outcome: null,
				carrierEventId: event.id,
				refusal: error.refusal,
				detail: error.message,
			})
			continue
		}

		const legs = recipientLegsForCarrier(parsed, recipientLockPubkey)
		if (legs.length === 0) {
			refusals.push({
				bidId: parsed.bid,
				outcome: parsed.outcome,
				carrierEventId: parsed.eventId,
				refusal: V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS,
				detail: `carrier ${parsed.eventId} carries no proof locked to ${recipientLockPubkey}`,
			})
			continue
		}

		const moveKey = `${parsed.bid}\u0000${parsed.outcome}`
		let move = movesByKey.get(moveKey)
		if (move === undefined) {
			move = { moveKey, bidId: parsed.bid, outcome: parsed.outcome, carrierEventId: parsed.eventId, legs: [], total: 0 }
			movesByKey.set(moveKey, move)
			secretsByMove.set(moveKey, new Set())
		}
		const seen = secretsByMove.get(moveKey) as Set<string>
		for (const leg of legs) {
			if (seen.has(leg.secret)) continue
			seen.add(leg.secret)
			move.legs.push(leg)
			move.total += leg.amount
		}
	}

	for (const bidId of bidIds) {
		if (bidsWithACarrier.has(bidId.toLowerCase())) continue
		refusals.push({
			bidId,
			outcome: null,
			carrierEventId: null,
			refusal: V4V_CLAIM_REFUSAL_NO_CARRIER,
			detail: `bid ${bidId} has no ${V4V_CLAIM_CARRIER_KIND} carrier yet (not settled)`,
		})
	}

	const moves = [...movesByKey.values()].sort((left, right) => left.moveKey.localeCompare(right.moveKey))
	refusals.sort(
		(left, right) =>
			(left.bidId ?? '').localeCompare(right.bidId ?? '') ||
			(left.carrierEventId ?? '').localeCompare(right.carrierEventId ?? '') ||
			left.refusal.localeCompare(right.refusal),
	)

	return {
		coordinate,
		recipientLockPubkey,
		bidIds,
		moves,
		refusals,
		total: moves.reduce((sum, move) => sum + move.total, 0),
	}
}
