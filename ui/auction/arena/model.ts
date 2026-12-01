import type { StatusTone } from '../../shared/status-badge'
import type {
	ArenaAuctionCardModel,
	ArenaAuctionPhase,
	ArenaChainClockModel,
	ArenaCreateAcceptanceModel,
	ArenaCreateRefusalModel,
	ArenaReceiptModel,
	ArenaSurfaceStatus,
	ReadMessage,
} from '@sdk/commerce/auctions/arena'

/**
 * The **user-visible copy, display formatters and tones** the 1440-series
 * auction surfaces render.
 *
 * The **shapes** these render are the sdk's
 * (`sdk/commerce/auctions/arena/view.ts`): a shape is what the logic produces,
 * not what a screen shows, so the read-models live under `sdk/` while the
 * sentences, the text formatters and the state→tone mapping — everything that
 * shows up on a screen — stay here. This module imports the read-models from
 * `@sdk/commerce/auctions/arena` (ui → sdk is allowed; `ui/boundary.test.ts`
 * forbids only ui → platform).
 *
 * The honesty rules this copy encodes — why `null` is never a `0`, why a
 * create-derived end is labelled as such, why an absent receipt is "no receipt
 * read" and not "not paid" — are documented on the shapes in the sdk module.
 */

// =========================================================================
// Display copy and formatters
// =========================================================================

/** The one sentence a surface may say when no chain time has arrived. */
export const ARENA_CHAIN_CLOCK_UNKNOWN_LABEL = 'Chain time unknown'

/** The one word a surface appends when the anchored time is past the threshold. */
export const ARENA_CHAIN_CLOCK_STALE_LABEL = 'stale'

/** The one sentence a surface appends when a reading was refused for moving the clock backwards. */
export const ARENA_CHAIN_CLOCK_REGRESSION_LABEL = 'a later reading was older and was refused'

/**
 * The one sentence a surface may render for the chain clock. It states the
 * anchored time **as of its height** with its age — never as "now" — says
 * `unknown` when there is none, marks a stale reading, and names any forked
 * height it refused and any regressive reading it refused. `M s ago` is the
 * model's own `ageSec`: the age when the reading was taken.
 */
export function chainClockLabel(clock: ArenaChainClockModel): string {
	const parts: string[] = []
	if (clock.time === null || clock.height === null || clock.ageSec === null) {
		parts.push(ARENA_CHAIN_CLOCK_UNKNOWN_LABEL)
	} else {
		parts.push(`Chain time as of height ${clock.height}, ${clock.ageSec} s ago`)
		if (clock.freshness === 'stale') parts.push(ARENA_CHAIN_CLOCK_STALE_LABEL)
	}
	if (clock.refusedHeights.length > 0) {
		const noun = clock.refusedHeights.length === 1 ? 'height' : 'heights'
		parts.push(`refused forked ${noun} ${clock.refusedHeights.join(', ')}`)
	}
	if (clock.regressionRefused) parts.push(ARENA_CHAIN_CLOCK_REGRESSION_LABEL)
	return parts.join(' — ')
}

/** The one sentence a surface may say about an auction with no stated end. */
export const ARENA_UNKNOWN_END_LABEL = 'End time unknown'

/** The one phrase a surface appends to a create-derived end, so it is never read as the committed end. */
export const ARENA_CREATE_DERIVED_END_LABEL = 'create-derived end'

/** The one phrase a surface appends when no committed end (kind 1449) was read for this lot. */
export const ARENA_NO_COMMITTED_END_LABEL = 'no committed end read'

/**
 * The line a surface states for a lot whose end the chain committed (kind 1449):
 * the end, the height of the bid that moved it, and — when the event named one —
 * the **per-bid ordinal** of the extension. The ordinal is never rendered as
 * "extended N times": it is the ordinal that belongs to *this* end.
 *
 * `committedEndsAt` and `height` are what the read delivered; `ordinal` is
 * `null` when the event stated none, in which case the ordinal clause is
 * omitted rather than guessed.
 */
export function committedEndLabel(committedEndsAt: number, height: number, ordinal: number | null): string {
	const end = new Date(committedEndsAt * 1000).toISOString()
	if (ordinal === null) return `end moved to ${end} by a bid at height ${height}`
	return `end moved to ${end} by a bid at height ${height} — extension ${ordinal} of this lot`
}

/**
 * The one sentence a surface says when the chain **refused a create**. The
 * reason is the chain's own words, verbatim: `the chain refused this listing:
 * <reason>`. Never "not found", never a re-worded reason — the app diagnoses
 * from committed state and never invents a reason.
 */
export function createRefusalLabel(reason: string): string {
	return `the chain refused this listing: ${reason}`
}

/**
 * The one sentence a lot's surface states about the chain's **acceptance** of
 * its create.
 *
 * Three outcomes, never conflated:
 *
 * - **accepted** — the chain's create-admission fact was read, and the sentence
 *   names the height it states;
 * - **refused** — the chain published a kind-1450 refusal, stated in the
 *   chain's own words via {@link createRefusalLabel};
 * - **no acceptance read** — neither fact: the sentence says *still reading*
 *   while the read has not settled, and *no create-admission fact names this
 *   listing* once it has. It never says "accepted" and never says "refused".
 */
export function createAcceptanceNotice(
	acceptance: ArenaCreateAcceptanceModel,
	refusal: ArenaCreateRefusalModel | null,
	status: ArenaSurfaceStatus,
): string {
	if (acceptance.accepted) {
		return acceptance.acceptedHeight === null
			? 'The chain accepted this listing. The height it accepted at was not read.'
			: `The chain accepted this listing at height ${acceptance.acceptedHeight.toLocaleString()}.`
	}
	if (refusal !== null) return createRefusalLabel(refusal.reason)
	if (status !== 'settled') {
		return 'The chain has not accepted this listing yet: no create-admission fact (arena.createadmit.v1) has been read for it — the read has not settled, so this may still arrive.'
	}
	return 'The chain has not accepted this listing: no relay carried a create-admission fact (arena.createadmit.v1) for it. Nothing is followed on a create the chain has not taken.'
}

/**
 * The one sentence a surface may say about anti-snipe, or `null` when the
 * create did not state an `antisnipe` mode with a positive window. Anti-snipe
 * is behaviour, not a knob: an accepted bid inside the window pushes the end to
 * `now + windowSec`, and there is no cap and no hard end (`MERGED-PROTOCOL-SPEC.md`
 * §3 — `MaxTotalExtension` is removed by the protocol).
 */
export function antisnipeBehaviourLabel(mode: string | null, windowSec: number | null): string | null {
	if (mode !== 'antisnipe' || windowSec === null || windowSec <= 0) return null
	return `extends by ${windowSec.toLocaleString()}s while bids keep arriving, no hard end`
}

/** A basis-point share, as a surface states it. `null` is the words, never `0`. */
export function bpsLabel(value: number | null): string {
	return value === null ? 'not stated' : `${value.toLocaleString()} bps`
}

/**
 * The one escrow sentence a surface may show. Abstract on purpose: it names the
 * two destinations and the refund, and never a wallet key or a proof.
 */
export const ARENA_ESCROW_COPY =
	'Sats are locked in escrow. If you are outbid they come straight back to you; if you win they go to the seller when the lot closes. If the lot never resolves they are refundable after its close. No wallet keys or proofs are shown here.'

export function phaseLabel(phase: ArenaAuctionPhase): string {
	if (phase === 'open') return 'Open'
	if (phase === 'ended') return 'Ended'
	if (phase === 'unaccepted') return 'Not accepted'
	return ARENA_UNKNOWN_END_LABEL
}

/**
 * The **seller-scoped** label for a lot's phase. It differs from
 * {@link phaseLabel} in exactly one case: a create the chain has not admitted
 * is *this seller's* unfinished listing. The public word for it ("Not
 * accepted") is the reader's fact about someone else's lot; the seller's own
 * list says the plainer truth — the create is published but the chain has not
 * taken it yet ("Unconfirmed / Not On Chain"). Every other phase delegates, so
 * the two labels cannot drift.
 *
 * The shared {@link phaseLabel} copy must not change: public surfaces keep it.
 */
export function sellerPhaseLabel(phase: ArenaAuctionPhase): string {
	return phase === 'unaccepted' ? 'Unconfirmed / Not On Chain' : phaseLabel(phase)
}

export function phaseTone(phase: ArenaAuctionPhase): StatusTone {
	if (phase === 'open') return 'success'
	if (phase === 'ended') return 'neutral'
	// Both a lot with no readable end and a lot the chain has not accepted are
	// flagged, not fatal: the second one is a state the chain can still leave.
	return 'warning'
}

/** Verdict outcomes are four frozen words; anything else renders neutral rather than guessed. */
export function verdictTone(outcome: string): StatusTone {
	if (outcome === 'winner') return 'success'
	if (outcome === 'reserve_not_met') return 'warning'
	if (outcome === 'cancelled' || outcome === 'aborted') return 'error'
	return 'neutral'
}

/**
 * A pubkey is unreadable in full at card size; keep the ends and drop the
 * middle. Returns a visible placeholder rather than an empty span when the
 * event stated no key at all.
 */
export function shortKey(key: string | null): string {
	if (key === null || key.length === 0) return 'key not stated'
	return key.length <= 14 ? key : `${key.slice(0, 6)}…${key.slice(-4)}`
}

/** `null` → the words, never `0`. */
export function satsLabel(value: number | null): string {
	return value === null ? 'not stated' : `${value.toLocaleString()} sats`
}

// =========================================================================
// Money receipts
// =========================================================================

/**
 * The one sentence a surface may say when a receipt it might have shown was
 * **not delivered**. It is emphatically not "not paid": the read has no receipt,
 * which is a fact about the read, not about the money.
 */
export const ARENA_NO_RECEIPT_LABEL = 'no receipt read'

/**
 * The line a position earns when it could not be determined: a leg whose
 * liveness the read could not establish (a refund receipt may exist that the
 * read did not see). Never a number, and never `0`.
 */
export const ARENA_POSITION_UNKNOWN_LABEL = 'position not known'

/** The per-position line a refund receipt earns, e.g. `refunded at height 400`. */
export function refundReceiptLabel(height: number): string {
	return `refunded at height ${height}`
}

/**
 * The lot-level line a settle receipt earns. One destination is the seller;
 * several is a V4V settle, and the words say how many destinations were paid —
 * a settle that paid three recipients is not "paid to the seller".
 */
export function settleReceiptLabel(receipt: ArenaReceiptModel): string {
	const amount = receipt.total === null ? 'an unstated amount of sats' : `${receipt.total.toLocaleString()} sats`
	if (receipt.destinationCount <= 1) return `paid ${amount} to the seller at height ${receipt.height}`
	return `paid ${amount} to ${receipt.destinationCount} destinations at height ${receipt.height}`
}

/**
 * The one sentence a surface says about an unresolved params session: a
 * receipt's `params_version` disagrees with the params reading the app holds.
 * It is a **flag**, never a refusal — the money moved, and the signature, the
 * roster and the anchor are the gate.
 */
export const ARENA_RECEIPT_PARAMS_MISMATCH_LABEL = 'the receipt names a different params version than the one this app holds'

/**
 * The one place the panel is allowed to say what it is not doing. It is
 * rendered **with the verdict rows** — it explains the list on screen. It is
 * never the empty state: "quorum is not implemented" over zero rows reads as a
 * product admission rather than a property of the list.
 */
export const ARENA_QUORUM_DISCLAIMER =
	'Quorum is not implemented. This panel lists the verdicts validators published to the relay — it does not tally them, does not choose a winner, and does not confirm that any money moved.'

/**
 * The empty-state sentence for a lot that has **not closed**. A verdict does not
 * exist yet because the chain has not closed the lot — never phrased as an
 * absence in the read, which would imply the absence is informative.
 */
export const ARENA_VERDICT_NOT_CLOSED_LABEL =
	'This lot is still open. Validators publish a verdict when the chain closes a lot, so there is no verdict to read yet.'

/**
 * The empty-state sentence for a lot that **has closed** and still carried no
 * verdict. Reserved for that case: on an open lot it would imply the absence
 * says something about the outcome.
 */
export const ARENA_VERDICT_ABSENT_LABEL =
	'No validator published a verdict for this auction that these relays carried. That is an absence, not a verdict of "no outcome".'

/**
 * The empty-state sentence when the read cannot say whether the lot closed: no
 * end was stated, so neither "still open" nor "closed" is supportable.
 */
export const ARENA_VERDICT_PHASE_UNKNOWN_LABEL =
	'This lot states no end that could be read, so whether the chain has closed it is unknown. These relays carried no verdict for it.'

/**
 * The empty-state sentence for a lot the chain has **not accepted**: the app
 * does not follow it at all, so no verdict could be read for it and its absence
 * says nothing about an outcome.
 */
export const ARENA_VERDICT_UNACCEPTED_LABEL =
	'The chain has not accepted this listing, so this app does not follow it — no verdict can be read for a lot the chain has not taken.'

/**
 * The empty-state sentence while the read is unfinished — never a no-data notice. */
export const ARENA_VERDICT_READING_LABEL = 'No verdict has been read yet — the read has not finished, so this is not "no verdict".'

/**
 * The sentence the verdict panel states when it holds no rows. The read state
 * wins over the phase: a read that has not settled has not delivered the whole
 * picture, so it may not render a no-data notice. Once it has settled, the lot's
 * phase decides — an open lot has no verdict yet, a closed lot's silence is an
 * absence, and an unknown end states that it is unknown.
 */
export function verdictEmptyLabel(phase: ArenaAuctionPhase, status: ArenaSurfaceStatus): string {
	if (status !== 'settled') return ARENA_VERDICT_READING_LABEL
	if (phase === 'open') return ARENA_VERDICT_NOT_CLOSED_LABEL
	if (phase === 'ended') return ARENA_VERDICT_ABSENT_LABEL
	if (phase === 'unaccepted') return ARENA_VERDICT_UNACCEPTED_LABEL
	return ARENA_VERDICT_PHASE_UNKNOWN_LABEL
}

// =========================================================================
// The honesty sentences a list/card surface may state
// =========================================================================

/**
 * What a surface says when the read delivered no model. Each state gets its own
 * sentence: they are not interchangeable, and collapsing them into one
 * "nothing here" is the bug this exists to prevent.
 *
 * Lives here (not in a view) because it is a property of the read, not of any
 * one presentation: the retired arena card, the ported Layout A detail and the
 * verdict panel all state the same read the same way, and a second copy would
 * eventually disagree with the first.
 */
export function readStateMessage(status: ArenaSurfaceStatus, subject = 'this auction'): ReadMessage | null {
	switch (status) {
		case 'loading':
			return {
				title: `Reading ${subject} from relays…`,
				detail: 'Nothing has arrived yet. An empty card here means the read has not finished, not that the auction is missing.',
			}
		case 'no-relays':
			return {
				title: `No relay answered, so ${subject} could not be read.`,
				detail: 'This is not the same as the auction not existing.',
			}
		case 'incomplete':
			return {
				title: `The read stopped before every relay answered.`,
				detail: `Anything shown for ${subject} is what arrived, not the whole picture.`,
			}
		case 'error':
			return {
				title: `${subject[0].toUpperCase()}${subject.slice(1)} could not be read right now.`,
				detail: 'The read failed rather than answering. Retrying is the only honest next step.',
			}
		case 'settled':
			return {
				title: `No such auction was read.`,
				detail: 'Every relay answered and none of them carried it.',
			}
	}
}

/** `N bids` once the read is finished; `N bids so far` while it is not. */
export function bidCountLabel(count: number, status: ArenaSurfaceStatus): string {
	const noun = count === 1 ? 'bid' : 'bids'
	if (status === 'settled') return `${count} ${noun}`
	return `${count} ${noun} so far`
}

/** The price line, which must never assert a total it cannot support. */
export function priceLine(model: ArenaAuctionCardModel): string {
	if (model.topBidTotal !== null) return `${model.topBidTotal.toLocaleString()} sats`
	if (model.bidsWithoutAmount > 0) {
		const n = model.bidsWithoutAmount
		return `${n} ${n === 1 ? 'bid carries' : 'bids carry'} no readable amount — total unknown`
	}
	// Bids were read, every amount parsed, and there is still no top: a bidder's
	// position could not be determined, so the rank is unknown. Never fall through
	// to "No bids", which would state there were none.
	if (model.bidCount > 0) return 'Bids were read, but no top position is known'
	if (model.startingBid !== null) return `No bids · starting ${model.startingBid.toLocaleString()} sats`
	return 'No bid amount stated'
}
