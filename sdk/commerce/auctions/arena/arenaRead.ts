/**
 * `arenaRead.ts` — the arena 1440-series **pure read half**: the gate
 * (`decodeArenaEvent`) and the projection (`projectArenaEvents`), lifted out of
 * the platform read adapter (`platform/web/auctions/relay/arenaAuctionRead.ts`)
 * so the web read and — in future — the ContextVM live-activity worker share one
 * parse instead of each re-implementing it (`sdk/AGENTS.md`, "Place a module by
 * what it _is_"). The **relay pump** (`createArenaAuctionRead`) and the **web
 * factory** (`createWebArenaAuctionRead`) stay in the host, because only they
 * open relay I/O over the platform read context; the seam between the halves is
 * the `ArenaRelayOpenFactory` port and the `AsyncIterable` of
 * `EventStreamItem`. The refusal names and the version resolution are the
 * sibling modules' (`arenaCreate.ts`, `arenaAnchor.ts`, `arenaLotState.ts`, …).
 *
 * **Pure: no network, no React, no relay.**
 */

import type { EventFilter, NostrEventLike } from '@sdk/core'
import {
	ARENA_AUCTION_BID_KIND,
	ARENA_AUCTION_CREATE_KIND,
	ARENA_AUCTION_REFUND_KIND,
	ARENA_AUCTION_SETTLE_KIND,
	ARENA_LOT_STATE_KIND,
	ARENA_REFUSED_KIND,
	ARENA_STATE_COMMITMENT_KIND,
	ARENA_VERDICT_KIND,
} from '../constants'
import {
	ArenaContractError,
	parseArenaStateCommitment,
	parseArenaVerdict,
	type ParsedArenaStateCommitment,
	type ParsedArenaVerdict,
} from './arenaAnchor'
import {
	ARENA_REFUSAL_BAD_CONTENT,
	ARENA_REFUSAL_BAD_IDENTITY,
	ARENA_REFUSAL_IMMUTABLE_CHANGED,
	ARENA_REFUSAL_NOT_SUPERSEDING_ROOT,
	arenaAuctionCoordinate,
	canonicalArenaCreate,
	parseArenaCreateEvent,
	resolveArenaCreateVersions,
	type ArenaCreateContent,
} from './arenaCreate'
import {
	ArenaLotStateError,
	dedupeArenaRefusals,
	dedupeArenaLotStates,
	parseArenaRefusalEvent,
	parseArenaLotStateEvent,
	type ArenaLotStateEventLike,
	type ParsedArenaRefusal,
	type ParsedArenaLotState,
} from './arenaLotState'
import { ArenaReceiptError, dedupeArenaReceipts, parseArenaReceiptEvent, type ParsedArenaReceipt } from './arenaReceiptsRead'
import {
	ArenaCreateAdmitError,
	dedupeArenaCreateAdmits,
	isArenaCreateAdmitSchema,
	parseArenaCreateAdmitEvent,
	type ArenaCreateAdmitEventLike,
	type ParsedArenaCreateAdmit,
} from './arenaCreateAdmitRead'
import {
	ArenaBidAdmitError,
	dedupeArenaBidAdmits,
	isArenaBidAdmitSchema,
	parseArenaBidAdmitEvent,
	type ArenaBidAdmitEventLike,
	type ParsedArenaBidAdmit,
} from './arenaBidAdmitRead'

// =========================================================================
// Refusals
//
// Names, never message strings, so a caller (and a test) can tell one failure
// mode from another on the wire — the discipline stage 1 set at
// `arenaAnchor.ts:39-58`. `arena.bad_content`, `arena.bad_identity`,
// `arena.not_superseding_root` and `arena.immutable_field_changed` are the SDK
// create parse's own names (`arenaCreate.ts`), imported above and re-used here;
// only the two below are the read's own.
// =========================================================================

/** A 1441 that names no auction this read knows: no `a`, no root `e`, no unambiguous `auction_id`. */
export const ARENA_REFUSAL_UNBOUND_BID = 'arena.unbound_bid' as const
/** A kind the read never subscribes to, delivered anyway (a relay answering a filter it was not given). */
export const ARENA_REFUSAL_UNEXPECTED_KIND = 'arena.unexpected_kind' as const

export type ArenaReadRefusalName =
	| typeof ARENA_REFUSAL_BAD_IDENTITY
	| typeof ARENA_REFUSAL_NOT_SUPERSEDING_ROOT
	| typeof ARENA_REFUSAL_IMMUTABLE_CHANGED
	| typeof ARENA_REFUSAL_UNBOUND_BID
	| typeof ARENA_REFUSAL_UNEXPECTED_KIND
	| typeof ARENA_REFUSAL_BAD_CONTENT
	| 'arena.unanchored'
	| 'arena.bad_schema'
	| 'arena.bad_height'
	| 'arena.bad_hash'
	| 'arena.bad_kind'
	| 'arena.bad_outcome'
	| 'arena.receipt.bad_kind'
	| 'arena.receipt.bad_signature'
	| 'arena.receipt.bad_schema'
	| 'arena.receipt.bad_content'
	| 'arena.receipt.unanchored'
	| 'arena.receipt.bad_anchor'
	| 'arena.receipt.anchor_mismatch'
	| 'arena.receipt.signer_not_in_roster'
	| 'arena.lot_state.bad_kind'
	| 'arena.lot_state.bad_signature'
	| 'arena.lot_state.bad_schema'
	| 'arena.lot_state.bad_content'
	| 'arena.lot_state.unanchored'
	| 'arena.lot_state.bad_anchor'
	| 'arena.lot_state.anchor_mismatch'
	| 'arena.lot_state.signer_not_in_roster'
	| 'arena.bid_admit.bad_kind'
	| 'arena.bid_admit.bad_signature'
	| 'arena.bid_admit.bad_schema'
	| 'arena.bid_admit.bad_content'
	| 'arena.bid_admit.unanchored'
	| 'arena.bid_admit.bad_anchor'
	| 'arena.bid_admit.anchor_mismatch'
	| 'arena.bid_admit.p_tag_mismatch'
	| 'arena.bid_admit.signer_not_in_roster'

// =========================================================================
// The immutable allow-list for a 1440 lives in the SDK parse
// (`sdk/commerce/auctions/arena/arenaCreate.ts`), so this read and the
// live-activity worker compare the same frozen fields.
// =========================================================================

// =========================================================================
// Raw event → decoded event
// =========================================================================

/** The kinds this read subscribes to, in the one place it writes them. */
export const ARENA_READ_KINDS = [
	ARENA_AUCTION_CREATE_KIND,
	ARENA_AUCTION_BID_KIND,
	ARENA_AUCTION_REFUND_KIND,
	ARENA_AUCTION_SETTLE_KIND,
	ARENA_VERDICT_KIND,
	ARENA_STATE_COMMITMENT_KIND,
	ARENA_LOT_STATE_KIND,
	ARENA_REFUSED_KIND,
] as readonly number[]

/** The subscription filters: eight kinds, one budget each. Nothing else is ever requested. */
export function arenaAuctionFilters(): EventFilter[] {
	// One filter per kind group, each with an explicit limit. A relay caps a
	// filter's response (khatru answers at most 500 events), so a SINGLE combined
	// filter over all the kinds is answered with the newest 500 events ACROSS
	// them — and once the chain publishes a commitment every 10 s, those 500 are
	// all commitments and no lot ever arrives. Measured on the live relay
	// 2026-11-18: 36 creates alongside ~500 commitments, while the app's list
	// rendered a single lot. Splitting the filter gives each kind its own budget.
	//
	// A budget is still a **window**, and kind 1449 carries three schemas the
	// chain publishes in bursts: a create-admission can be pushed out of the
	// newest 200 by committed ends and bid admissions alone. That is why a
	// surface whose gate reads the acceptances asks the read for the ones it is
	// missing — see `unadmittedCreateIds` and
	// `ArenaAuctionRead.missingCreateAdmissions`.
	//
	// Order matters on a slow link (ADR-0034). The relay answers filter by
	// filter, and the whole answer is about 600 KB. What a list needs to show a
	// lot comes first: the creates, then the chain's acceptances and refusals.
	// Bids, verdicts and the clock follow.
	return [
		{ kinds: [ARENA_AUCTION_CREATE_KIND], limit: 500 },
		// The state half: a lot's committed end and a create's refusal, one per
		// validator. A 1449 is published only while a lot is open, so a modest
		// budget carries the open lots' ends; a 1450 is rare. Kind 1449 carries
		// **three** schemas — a committed end (`arena.lot.v1`), a bid's admission
		// (`arena.bidadmit.v1`) and a create's acceptance (`arena.createadmit.v1`) —
		// and no filter can separate them (all three are `auction`-tagged), so one
		// budget serves all three: it is asked for at the relay's own per-filter cap
		// (500) rather than the 200 sized for two of them, because a burst of bid
		// admissions otherwise pushes a still-open lot's committed end out of the
		// newest slice. The acceptance schema is additionally read by `#e` when a
		// create has none ({@link unadmittedCreateIds}), so it is not the gate's only
		// path.
		{ kinds: [ARENA_LOT_STATE_KIND], limit: 500 },
		{ kinds: [ARENA_REFUSED_KIND], limit: 200 },
		{ kinds: [ARENA_AUCTION_BID_KIND], limit: 500 },
		{ kinds: [ARENA_AUCTION_REFUND_KIND, ARENA_AUCTION_SETTLE_KIND], limit: 200 },
		// The clock needs the newest few readings, not the history: this kind is
		// published every ~10 s by every validator.
		{ kinds: [ARENA_STATE_COMMITMENT_KIND], limit: 60 },
		{ kinds: [ARENA_VERDICT_KIND], limit: 200 },
	]
}

/**
 * The bid filters for **one lot**: the `#a` coordinate, and — when the lot's
 * create event id is known — the `#e` variant as well.
 *
 * `#e` is not an optimisation. A bid's `a` value is
 * `1440:<64 hex>:<36-char uuid>` = 106 characters, and the relay's event store
 * refuses to index a tag value longer than 100
 * (`fiatjaf.com/nostr@…/eventstore/boltdb/helpers.go:243`), so a `#a` query is
 * answered from the index with a confident zero. A bid's `e` is the create's
 * 64-hex event id, which the same store does index (`indexTag32`). Two filters
 * in one REQ are ORed, so a relay that indexes either tag answers — and `#a`
 * stays for the relays that do index it.
 */
export function arenaLotBidFilters(seller: string | null, d: string, eventId: string | null = null): EventFilter[] {
	const filters: EventFilter[] = []
	if (seller !== null && seller !== '') {
		filters.push({ kinds: [ARENA_AUCTION_BID_KIND], '#a': [arenaAuctionCoordinate(seller, d)] })
	}
	if (eventId !== null && eventId !== '') {
		filters.push({ kinds: [ARENA_AUCTION_BID_KIND], '#e': [eventId] })
	}
	return filters
}

/**
 * The two `#e` filters a lot's **create event id** addresses, for one whose id
 * is known: the bids bound to the create, and **the chain's refusal of it**
 * (kind 1450). Empty when no id is, never an empty `'#e': []` — some relays read
 * that as "match nothing", others as "match everything".
 *
 * The refusal is here, and nowhere in {@link arenaLotFilters}, because a create
 * event id is the **only** address a 1450 has:
 *
 * - A refund, a verdict and a committed end (and a bid's `a`) carry the
 *   `auction` coordinate, which is what the base REQ filters on. A 1450 carries
 *   none — its `e` tag holds the refused event's id (and its content repeats it
 *   as `event_id`) — so no coordinate filter can ever match it.
 * - A bid's `a` value is 106 chars, which the relay's event store refuses to
 *   index (see {@link arenaLotBidFilters}); the `e` tag, 64-hex, is indexed.
 *
 * So a lot read's base subscription cannot deliver its own create's refusal, and
 * a bounded REQ addressed by the create's id is the one way to read it. Bounded
 * to the ids in hand — the creates **this** read read — so the request asks for
 * this lot's refusal, never the arena's.
 */
export function arenaLotCreateEventFilters(eventIds: readonly string[]): EventFilter[] {
	const ids = eventIds.filter((id) => id !== '')
	if (ids.length === 0) return []
	return [
		{ kinds: [ARENA_AUCTION_BID_KIND], '#e': [...ids] },
		{ kinds: [ARENA_REFUSED_KIND], '#e': [...ids] },
	]
}

/**
 * The coordinate-tagged kinds for a lot read, **one budget per kind group**.
 *
 * A lot's receipts (1443/1444), its verdicts (1445) and its committed ends /
 * bid admissions (1449) all name the lot's `auction` coordinate, and a relay
 * caps **each filter's** answer. One filter carrying every coordinate-tagged
 * kind therefore spends a single budget on whichever kind the chain published
 * in bursts — the chain publishes a bid admission and a committed end per
 * validator, so kind 1449 alone arrives in bursts an order of magnitude larger
 * than the lot's receipts and verdicts — and the oldest of the rest, a committed
 * end the page states the lot's end from, falls outside the newest slice. Split,
 * each group has its own budget and a burst of one cannot starve another's
 * answers.
 *
 * Every group is asked for at the relay's own per-filter cap (500), the widest
 * window one filter can ask for. A missing committed end is at least stated
 * ("no committed end read"); a missing refund receipt is **not** visible to the
 * page — it silently inflates the position it should have excluded — and a
 * verdict is a winner's record.
 *
 * An empty coordinate list is no filter, never an empty `'#auction': []` (some
 * relays read that as "match everything").
 */
export function arenaLotCoordinateFilters(coordinates: readonly string[]): EventFilter[] {
	if (coordinates.length === 0) return []
	const list = [...coordinates]
	return [
		{ kinds: [ARENA_AUCTION_REFUND_KIND, ARENA_AUCTION_SETTLE_KIND], '#auction': list, limit: 500 },
		{ kinds: [ARENA_VERDICT_KIND], '#auction': list, limit: 500 },
		{ kinds: [ARENA_LOT_STATE_KIND], '#auction': list, limit: 500 },
	]
}

/**
 * The filters a **reopen** of a subscription asks for: the set it asked for the
 * first time, narrowed to the events that could be new.
 *
 * A live page reopens its read every cycle (a read ends at its own deadline), so
 * the same filters are asked again, and everything at or before `since` — the
 * newest `created_at` the caller already holds, minus the slack it names — is
 * already in the caller's accumulator. Re-asking for it spends each filter's
 * budget and the read's own deadline on events the page already has, and a cycle
 * that ends at its deadline drops the tail of the answer it had not consumed: a
 * smaller answer is what keeps a late bid or a committed end off that tail.
 *
 * A filter that carries a **create kind** is never narrowed. A create is how a
 * read learns the identity every follow-up filter needs — a bid's `#e` (the
 * create's own event id) and the lot's `#auction` coordinate — and the follow-up
 * is opened from the creates a cycle actually delivered. Narrow the create away
 * and the reopen strands itself: no create, no follow-up, and the lot's later
 * bids, receipts and committed ends are not asked for at all.
 *
 * `since` is a **lower bound on `created_at`**: an event published later but
 * carrying an older `created_at` (a republish, a skewed publisher clock) falls
 * outside the window. The caller owns that trade-off, which is why it names the
 * slack rather than this function inventing one. A `null` window — the first
 * cycle of a read, or a bounded one — asks for the set unchanged.
 */
export function arenaReopenFilters(filters: readonly EventFilter[], since: number | null): readonly EventFilter[] {
	if (since === null) return filters
	return filters.map((filter) => ((filter.kinds ?? []).includes(ARENA_AUCTION_CREATE_KIND) ? filter : { ...filter, since }))
}

/**
 * The subscription filters for **one lot**, so a detail page resolves the lot
 * instead of the whole-arena firehose. The identity is `(seller, d)`: a 1440 is
 * matched by its `d` tag, and the coordinate-tagged kinds (a bid's `a`, a
 * receipt's / verdict's / committed end's `auction`) by
 * `1440:<seller>:<d>`. With no seller the coordinate is not knowable yet, so
 * this first REQ asks for the create alone: the create carries its seller, and
 * the coordinate REQ is the follow-up ({@link arenaLotFollowUpFilters}). A bare
 * `d` therefore reads its verdicts, receipts and committed end too — the
 * `?seller=` disambiguator only spares the read that second REQ.
 *
 * `eventId` is the lot's create event id when the caller already knows it; it
 * adds the `#e` bid filter ({@link arenaLotBidFilters}). A read that starts
 * before the create is known leaves it out and subscribes the `#e` variant as a
 * follow-up ({@link arenaLotFollowUpFilters}).
 */
export function arenaLotFilters(seller: string | null, d: string, eventId: string | null = null): EventFilter[] {
	const bids = arenaLotBidFilters(seller, d, eventId)
	if (seller === null || seller === '') return [{ kinds: [ARENA_AUCTION_CREATE_KIND], '#d': [d] }, ...bids]
	const coordinate = arenaAuctionCoordinate(seller, d)
	return [
		{ kinds: [ARENA_AUCTION_CREATE_KIND], '#d': [d] },
		...bids,
		...arenaLotCoordinateFilters([coordinate]),
		// The chain clock is not lot-scoped (a 1447 names only its height and
		// hash), and the detail shows it: keep the same small window the
		// whole-arena read uses rather than dropping the clock from the page.
		{ kinds: [ARENA_STATE_COMMITMENT_KIND], limit: 60 },
	]
}

/**
 * The second subscription a lot read needs: both identities a create carries are
 * only knowable **after** the create has been read.
 *
 * - A bid's `#e` tag names the create's **event id** (its `a` coordinate is 106
 *   chars, which the relay's index refuses — see {@link arenaLotBidFilters}).
 * - The **same id is the only address a kind-1450 refusal has**: a refusal names
 *   the refused event's id and carries no `auction` tag, so a lot read's
 *   coordinate filters can never match it, and without this REQ a refusal for the
 *   very lot the page is watching would never arrive ({@link
 *   arenaLotCreateEventFilters}).
 * - Every coordinate-tagged kind (a receipt's / verdict's / committed end's
 *   `auction`) names the create's **`(seller, d)` coordinate**, and a bare-`d`
 *   address does not carry the seller. With a seller known that coordinate is in
 *   the base REQ already; without one, `#d` matches the create and nothing else,
 *   so the verdicts and receipts of a seller-less lot URL would never be asked
 *   for at all. The create's own signer IS the seller, so the coordinate becomes
 *   addressable the moment the create arrives.
 *
 * The read opens the base subscription first ({@link arenaLotFilters}); once a
 * create for this `d` arrives, the returned set is subscribed as a second REQ.
 * With a known seller it is the `#e` filters alone (the coordinate filters are
 * never sent twice); with no seller it carries the `#e` filters **and** the
 * coordinate-tagged kinds, so receipts (1443/1444), verdicts (1445) and the
 * committed end (1449) are read together as they are on a seller-known lot. No
 * create yet → no extra filter, never an empty one.
 */
export function arenaLotFollowUpFilters(
	seller: string | null,
	d: string,
): (events: readonly ArenaAuctionEvent[]) => readonly EventFilter[] {
	const sellerKnown = seller !== null && seller !== ''
	return (events) => {
		const ids: string[] = []
		const coordinates: string[] = []
		for (const event of events) {
			if (event.type !== 'create' || event.d !== d) continue
			if (sellerKnown && event.pubkey !== seller) continue
			if (!ids.includes(event.id)) ids.push(event.id)
			if (!sellerKnown) {
				// `event.pubkey` is the seller the create was signed by: the same value
				// `projectArenaEvents` groups the lot under (`entry.root.pubkey`).
				const coordinate = arenaAuctionCoordinate(event.pubkey, event.d)
				if (!coordinates.includes(coordinate)) coordinates.push(coordinate)
			}
		}
		const filters = arenaLotCreateEventFilters(ids)
		if (coordinates.length === 0) return filters
		return [...filters, ...arenaLotCoordinateFilters(coordinates)]
	}
}

/**
 * The subscription filters for **one seller's lots** — the seller dashboard's
 * own-lots list — so it reads that seller's creates instead of subscribing to
 * the whole-arena firehose, which is the subscription the app relay is slow to
 * answer (measured: the unconstrained 1440/1441/1445/1447 REQ answers in
 * ~8-13 s in a browser; the same REQ with `-a <seller>` is a handful of events
 * in well under a second).
 *
 * A 1440 is signed by its seller, so `authors` is the one indexed selector that
 * names "this seller's lots" without also naming every other seller's. The lot
 * detail's `#d` is not available here: the dashboard lists *all* of one
 * seller's lots, and a `#d` filter needs the single `d` in hand.
 *
 * What this REQ can **not** carry is everything whose identity a create is the
 * first event to make addressable — a bid and a create's refusal by the create's
 * `#e`, and every coordinate-tagged kind by the lot's `auction` coordinate. Those
 * are the follow-up ({@link arenaSellerFollowUpFilters}), and a seller-scoped
 * read that stopped here would lose them (a bid carries no seller tag).
 *
 * The chain clock is not seller-scoped (a 1447 names only its height and hash),
 * and the dashboard's surfaces still show it, so the same small window the lot
 * read keeps is kept here. An empty seller is treated the way the lot helpers
 * treat one: the selector that can no longer be scoped is dropped, never emitted
 * empty (`authors: ['']` is not a key a relay indexes). The clock stays, because
 * a REQ with **no** filter at all would be the whole-arena firehose this exists
 * to avoid.
 */
export function arenaSellerFilters(seller: string): EventFilter[] {
	const filters: EventFilter[] = []
	if (seller !== '') filters.push({ kinds: [ARENA_AUCTION_CREATE_KIND], authors: [seller] })
	filters.push({ kinds: [ARENA_STATE_COMMITMENT_KIND], limit: 60 })
	return filters
}

/**
 * The second subscription a **seller-scoped** read needs: every address that
 * reaches one of the seller's lots' activity, once the creates have been read.
 *
 * - A bid's `#e` tag names the create's **event id**, and a kind-1450 refusal of
 *   that same create carries the same id and no coordinate at all — so both are
 *   asked for by the creates read so far, through the same helper the lot read
 *   uses ({@link arenaLotCreateEventFilters}).
 * - Every coordinate-tagged kind (a receipt's / verdict's / committed end's
 *   `auction`) names the create's **`(seller, d)` coordinate**, which the create
 *   itself is the first event to make addressable. One budget per kind group
 *   carries every distinct coordinate read so far
 *   ({@link arenaLotCoordinateFilters}).
 *
 * ## Why these are the only addresses that reach a seller's lots
 *
 * A bid carries **no seller tag**: its `p` is the bid admission's / validator's
 * tag, not the seller's, so `authors` cannot find a seller's lots' bids — a
 * seller-scoped read that stopped at the base REQ would lose every bid count on
 * its own lots. The create's `#e` (its bids, its refusal) and the lot's
 * `#auction` (its receipts, verdicts and committed end) are therefore the only
 * two addresses that reach a seller's own lots' activity, and both are retired
 * in this REQ.
 *
 * Ids and coordinates are deduped and **sorted**, so repeated calls with the
 * same creates return a byte-identical array (the read subscribes a follow-up
 * once per distinct filter set — a stable order is a stable subscription key).
 * No create yet → no extra filter, never an empty one, and never an empty
 * `'#e'`/`'#auction'`.
 */
export function arenaSellerFollowUpFilters(events: readonly ArenaAuctionEvent[]): EventFilter[] {
	const ids: string[] = []
	const coordinates: string[] = []
	for (const event of events) {
		if (event.type !== 'create') continue
		if (!ids.includes(event.id)) ids.push(event.id)
		// `event.pubkey` is the seller the create was signed by: the same value
		// `projectArenaEvents` groups the lot under (`entry.root.pubkey`).
		const coordinate = arenaAuctionCoordinate(event.pubkey, event.d)
		if (!coordinates.includes(coordinate)) coordinates.push(coordinate)
	}
	ids.sort()
	coordinates.sort()
	const filters = arenaLotCreateEventFilters(ids)
	if (coordinates.length === 0) return filters
	return [...filters, ...arenaLotCoordinateFilters(coordinates)]
}

/**
 * The creates this read read that carry **no create-admission** yet — the
 * positive fact {@link isFollowedAuction} gates every discovery surface on.
 *
 * ## Why a read can be missing the fact its own gate needs
 *
 * `arena.createadmit.v1` shares kind 1449 with `arena.lot.v1` (a committed end)
 * and `arena.bidadmit.v1` (a bid's admission), and the chain publishes all three
 * in bursts. A `limit`-bounded subscription over the kind therefore returns
 * whichever of the three the relay's newest slice happens to hold — measured on
 * the live relay 2026-11-20: the newest 200 kind-1449 events were 200
 * create-admissions just after the 09:47:41 burst, and **28 bid admissions + 172
 * committed ends** in the window before it, which carried **no acceptance for
 * any of the 77 lots**. Every lot's `createAdmit` was `null`, and the list
 * rendered empty with all seven relays healthy while the lot page still resolved
 * its lot. A second, measured way the same fact goes missing: the relay answers
 * the arena REQ **filter by filter**, so the admissions arrive after the creates,
 * the bids, the receipts, the verdicts and the commitments — and a read that
 * ends at its deadline with that tail still in the transport's hands loses it.
 * Same relay, same minute, 2026-11-20: 30 of the 56 accepted lots were followed
 * at the read's 8 s deadline, and 56 of 56 with the same code at a 30 s deadline.
 * The read now drains what each transport has already delivered before it ends
 * (`pump`), so a delivered tail is read; this gate stays for the tail that was
 * still on the wire when the drain's quiet window closed, and it is what makes a
 * page complete rather than merely lucky.
 *
 * ## The fact is asked for by the one tag that addresses it
 *
 * A create-admission names the create it accepted in its `e` tag and in its
 * content's `root_event_id`, and a 64-hex value is a tag the relay's index
 * actually carries (`#e` — the same key the bid follow-up uses, unlike a 106-char
 * coordinate). Asking for the ids of the creates this read read therefore finds
 * every acceptance, however old the lot and whatever arrived since. It cannot
 * invent one: each event still goes through `parseArenaCreateAdmitEvent` —
 * signature, schema, the mandatory agreeing anchor, the `e`/`auction` tags
 * against the content — and an acceptance that names a create this read did not
 * read is dropped as an orphan.
 *
 * The ids are in the order the creates were read, deduped: this is the read's own
 * answer to "which of the creates I read has the chain not accepted *as far as I
 * have read*".
 */
export function unadmittedCreateIds(events: readonly ArenaAuctionEvent[]): string[] {
	const admitted = new Set<string>()
	for (const event of events) if (event.type === 'create-admit') admitted.add(event.admit.rootEventId)

	const seen = new Set<string>()
	const ids: string[] = []
	for (const event of events) {
		if (event.type !== 'create' || seen.has(event.id)) continue
		seen.add(event.id)
		if (!admitted.has(event.id)) ids.push(event.id)
	}
	return ids
}

/** The one filter that asks for the create-admissions of `ids`: by the create's own event id. */
export function arenaCreateAdmitFilter(ids: readonly string[]): EventFilter {
	return { kinds: [ARENA_LOT_STATE_KIND], '#e': [...ids] }
}

/** The fields a decoded event always has, whatever its kind. */
export interface ArenaAuctionEventBase {
	id: string
	/** The signer: seller on a 1440, bidder on a 1441, validator on a 1445/1447. */
	pubkey: string
	kind: number
	createdAt: number
	tags: string[][]
	content: string
	/**
	 * Every relay that delivered this event id. Filled as the read runs; the
	 * snapshot's copy is complete for the relays that answered. This is the
	 * provenance that makes the equivocation diff possible.
	 */
	relays: string[]
}

export interface ArenaCreateEvent extends ArenaAuctionEventBase {
	type: 'create'
	/** The `d` value — the auction's identity within its seller (decision §3). */
	d: string
	/** `content.auction_id`, which must equal `d`; a mismatch is refused, never reconciled. */
	auctionId: string
	/** The `e` tag, when present: the root this version claims to supersede. */
	supersedes: string | null
	content_: ArenaCreateContent
	/** The frozen fields as canonical strings — what the immutable check compares. */
	immutable: Record<string, string | null>
}

export interface ArenaBidEvent extends ArenaAuctionEventBase {
	type: 'bid'
	/** `content.auction_id`, unwrapped to a string when it is one. */
	auctionId: string | null
	/** The **delta** added to the bidder's position, not their new total (`client.ts:63`). */
	amount: number | null
	/** The `a` tag, `1440:<seller>:<d>`, when present. */
	coordinate: string | null
	/** The `e` tag — for a bid, the auction **root** event id (decision §4.2). */
	rootEventId: string | null
}

export interface ArenaVerdictEvent extends ArenaAuctionEventBase {
	type: 'verdict'
	verdict: ParsedArenaVerdict
}

export interface ArenaStateCommitmentEvent extends ArenaAuctionEventBase {
	type: 'commitment'
	commitment: ParsedArenaStateCommitment
}

/**
 * A kind-1443/1444 money receipt, parsed and anchored. Distinct from a verdict
 * on purpose: a verdict is a claim, a receipt is money that moved.
 */
export interface ArenaReceiptEvent extends ArenaAuctionEventBase {
	type: 'receipt'
	receipt: ParsedArenaReceipt
}

/**
 * A kind-1449 **committed end** for a lot: the end the chain committed when a
 * bid moved it, published while the lot is still open. Distinct from the
 * create-derived end the lot page computes from the create.
 */
export interface ArenaLotStateEvent extends ArenaAuctionEventBase {
	type: 'lot-state'
	lotState: ParsedArenaLotState
}

/**
 * A kind-1449 **bid admission**: the chain's own record that it admitted one
 * bid, carrying the position the bid belongs to. The other schema of the same
 * kind as {@link ArenaLotStateEvent}; dispatched on `content.schema`.
 */
export interface ArenaBidAdmitEvent extends ArenaAuctionEventBase {
	type: 'bid-admit'
	admit: ParsedArenaBidAdmit
}

/** A kind-1450 **refusal**: a create the chain refused, with the chain's own reason. */
export interface ArenaRefusedFactEvent extends ArenaAuctionEventBase {
	type: 'refused-fact'
	refusal: ParsedArenaRefusal
}

/**
 * A kind-1449 **create admission**: the chain's own record that it **accepted**
 * one create. The third schema of the same kind as {@link ArenaLotStateEvent}
 * and {@link ArenaBidAdmitEvent}, dispatched on `content.schema`. This is the
 * one fact on which the app follows a lot at all.
 */
export interface ArenaCreateAdmitEvent extends ArenaAuctionEventBase {
	type: 'create-admit'
	admit: ParsedArenaCreateAdmit
}

export type ArenaAuctionEvent =
	| ArenaCreateEvent
	| ArenaBidEvent
	| ArenaVerdictEvent
	| ArenaStateCommitmentEvent
	| ArenaReceiptEvent
	| ArenaLotStateEvent
	| ArenaBidAdmitEvent
	| ArenaCreateAdmitEvent
	| ArenaRefusedFactEvent

/** One event the gate refused, with the relay that offered it. */
export interface ArenaRefusedEvent {
	relay: string
	eventId: string | null
	kind: number | null
	reason: string
	/** The refusal's own message, or the thrown error's, for an operator log. */
	detail: string
}

type DecodeResult = { ok: true; event: ArenaAuctionEvent } | { ok: false; refusal: ArenaRefusedEvent }

// =========================================================================
// Helpers
// =========================================================================

const HEX = /^[0-9a-fA-F]+$/

function tagValue(tags: readonly string[][], name: string): string | null {
	for (const tag of tags) {
		if (tag[0] === name && typeof tag[1] === 'string' && tag[1].length > 0) return tag[1]
	}
	return null
}

/** A number from a JSON value, or null. Strings that are not finite numbers are null, not 0. */
function asFiniteNumber(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null
	if (typeof value === 'string' && value.trim() !== '') {
		const n = Number(value)
		return Number.isFinite(n) ? n : null
	}
	return null
}

function asTrimmedString(value: unknown): string | null {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function parseJsonObject(content: string): Record<string, unknown> | null {
	let parsed: unknown
	try {
		parsed = JSON.parse(content)
	} catch {
		return null
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
	return parsed as Record<string, unknown>
}

/** The `(seller, d)` group key. `\0` cannot appear in a pubkey or a `d`, so it cannot collide. */
function auctionGroupKey(seller: string, d: string): string {
	return `${seller}\u0000${d}`
}

function baseOf(event: NostrEventLike, relay: string): ArenaAuctionEventBase {
	return {
		id: event.id,
		pubkey: event.pubkey,
		kind: event.kind,
		createdAt: event.created_at ?? 0,
		tags: event.tags,
		content: event.content,
		relays: [relay],
	}
}

function refuse(relay: string, event: NostrEventLike | null, reason: string, detail: string): { ok: false; refusal: ArenaRefusedEvent } {
	return {
		ok: false,
		refusal: {
			relay,
			eventId: event?.id ?? null,
			kind: event?.kind ?? null,
			reason,
			detail,
		},
	}
}

// =========================================================================
// The gate: one event in, one decoded event or one named refusal out
// =========================================================================

/**
 * Decode one relay event. This is the **only** way an event enters the read, so
 * a lying relay is not a special case: it is an event that fails here.
 */
export function decodeArenaEvent(event: NostrEventLike, relay: string): DecodeResult {
	if (typeof event.id !== 'string' || event.id.length === 0) {
		return refuse(relay, null, ARENA_REFUSAL_UNEXPECTED_KIND, 'event has no id')
	}
	if (!ARENA_READ_KINDS.includes(event.kind)) {
		return refuse(relay, event, ARENA_REFUSAL_UNEXPECTED_KIND, `kind ${event.kind} is not one of ${ARENA_READ_KINDS.join(', ')}`)
	}

	if (event.kind === ARENA_AUCTION_CREATE_KIND) {
		// The parse is shared with the live-activity worker
		// (`sdk/commerce/auctions/arena/arenaCreate.ts`): identity, content and the
		// frozen-field snapshot, refused by name. This adapter maps the parse's
		// reason onto its own refusal vocabulary and adds relay provenance.
		const parsed = parseArenaCreateEvent({
			id: event.id,
			pubkey: event.pubkey,
			created_at: event.created_at ?? 0,
			tags: event.tags,
			content: event.content,
		})
		if (!parsed.ok) {
			const reason = parsed.reason === 'arena.bad_identity' ? ARENA_REFUSAL_BAD_IDENTITY : ARENA_REFUSAL_BAD_CONTENT
			return refuse(relay, event, reason, parsed.detail)
		}
		const { d, auctionId, supersedes, content, immutable } = parsed.create
		return {
			ok: true,
			event: { ...baseOf(event, relay), type: 'create', d, auctionId, supersedes, content_: content, immutable },
		}
	}

	if (event.kind === ARENA_AUCTION_BID_KIND) {
		const content = parseJsonObject(event.content)
		if (content === null) return refuse(relay, event, ARENA_REFUSAL_BAD_CONTENT, 'bid content is not a JSON object')

		return {
			ok: true,
			event: {
				...baseOf(event, relay),
				type: 'bid',
				auctionId: asTrimmedString(content.auction_id),
				// A read adapter resolves *addressing*; it does not judge validity.
				// A zero or negative delta is the validator's business, not this gate's.
				amount: asFiniteNumber(content.amount),
				coordinate: tagValue(event.tags, 'a'),
				rootEventId: tagValue(event.tags, 'e'),
			},
		}
	}

	// 1443 / 1444: the money receipts, the same discipline the params path
	// applies to a 1448 — signature, schema, mandatory agreeing anchor. No roster
	// is held at this seam, so membership is enforced only where a params read
	// supplies one (`arenaReceiptsRead.ts`).
	if (event.kind === ARENA_AUCTION_REFUND_KIND || event.kind === ARENA_AUCTION_SETTLE_KIND) {
		try {
			const receipt = parseArenaReceiptEvent({
				id: event.id,
				pubkey: event.pubkey,
				kind: event.kind,
				created_at: event.created_at ?? 0,
				tags: event.tags,
				content: event.content,
				sig: event.sig ?? '',
			})
			return { ok: true, event: { ...baseOf(event, relay), type: 'receipt', receipt } }
		} catch (error) {
			const reason = error instanceof ArenaReceiptError ? error.refusal : 'arena.receipt.bad_content'
			const detail = error instanceof Error ? error.message : String(error)
			return refuse(relay, event, reason, detail)
		}
	}

	// 1449 / 1450: the chain's state half — a lot's committed end, a bid's
	// admission, and a create's refusal, the same discipline the receipts and
	// params paths apply to a 1443 and a 1448: signature, kind, schema, mandatory
	// agreeing anchor, and a tag-vs-content cross-check. No roster is held at this
	// seam.
	if (event.kind === ARENA_LOT_STATE_KIND || event.kind === ARENA_REFUSED_KIND) {
		try {
			const like: ArenaLotStateEventLike = {
				id: event.id,
				pubkey: event.pubkey,
				kind: event.kind,
				created_at: event.created_at ?? 0,
				tags: event.tags,
				content: event.content,
				sig: event.sig ?? '',
			}
			if (event.kind === ARENA_LOT_STATE_KIND) {
				// Kind 1449 carries three schemas. The schema, not the kind, says
				// which fact an event is — so a bid admission, a create admission and
				// a committed end are each read as their own fact, and each parser
				// refuses the others' shapes by name (`arenaBidAdmitRead.ts`,
				// `arenaCreateAdmitRead.ts` / `arenaLotStateRead.ts`).
				if (isArenaBidAdmitSchema(event.content)) {
					const admit = parseArenaBidAdmitEvent(like as ArenaBidAdmitEventLike)
					return { ok: true, event: { ...baseOf(event, relay), type: 'bid-admit', admit } }
				}
				if (isArenaCreateAdmitSchema(event.content)) {
					const admit = parseArenaCreateAdmitEvent(like as ArenaCreateAdmitEventLike)
					return { ok: true, event: { ...baseOf(event, relay), type: 'create-admit', admit } }
				}
				const lotState = parseArenaLotStateEvent(like)
				return { ok: true, event: { ...baseOf(event, relay), type: 'lot-state', lotState } }
			}
			const refusal = parseArenaRefusalEvent(like)
			return { ok: true, event: { ...baseOf(event, relay), type: 'refused-fact', refusal } }
		} catch (error) {
			const reason =
				error instanceof ArenaLotStateError || error instanceof ArenaBidAdmitError || error instanceof ArenaCreateAdmitError
					? error.refusal
					: 'arena.lot_state.bad_content'
			const detail = error instanceof Error ? error.message : String(error)
			return refuse(relay, event, reason, detail)
		}
	}

	// 1445 / 1447: stage 1 owns the shape and the mandatory anchor. A thrown
	// refusal here is the event's verdict, and it is the answer a client MUST
	// ignore an unanchored event with (`arenaAnchor.ts:8-13`).
	try {
		if (event.kind === ARENA_VERDICT_KIND) {
			const verdict = parseArenaVerdict({ id: event.id, kind: event.kind, tags: event.tags, content: event.content })
			return { ok: true, event: { ...baseOf(event, relay), type: 'verdict', verdict } }
		}
		const commitment = parseArenaStateCommitment({ kind: event.kind, tags: event.tags, content: event.content })
		return { ok: true, event: { ...baseOf(event, relay), type: 'commitment', commitment } }
	} catch (error) {
		const reason = error instanceof ArenaContractError ? error.refusal : 'arena.bad_content'
		const detail = error instanceof Error ? error.message : String(error)
		return refuse(relay, event, reason, detail)
	}
}

// =========================================================================
// The projection: decoded events → canonical auction state
// =========================================================================

/**
 * What the read learned about one relay.
 *
 * Two of these are **settled facts about the relay** and not silence, which is
 * the distinction this enum exists for:
 *
 * - `ok` — it answered (an event, or an EOSE);
 * - `refused` — it answered with a refusal (`CLOSED` naming a filter error, or a
 *   refusal `NOTICE`/relay-closed `ERROR`): it cannot serve this subscription;
 * - `unreachable` — the connection failed or never established, after the
 *   transport's own retries;
 * - `timeout` — the read stopped waiting on it (the deadline) and it had said
 *   nothing. **Only this one is silence**;
 * - `error` — the pump threw (a connection failure the transport did not name);
 * - `closed` — the stream ended without answering and without either of the
 *   above (the pre-read default too).
 *
 * A later fact upgrades a settling guess: an answer upgrades `timeout`/`closed`
 * to `ok`, and a transport verdict upgrades `timeout`/`closed` to `refused`/
 * `unreachable` — the give-up was a guess, the answer is a fact.
 */
export type ArenaRelayStatus = 'ok' | 'refused' | 'unreachable' | 'timeout' | 'error' | 'closed'

export interface ArenaRelayHealth {
	url: string
	/**
	 * `ok`: answered. `refused`/`unreachable`: the transport classified it — a
	 * settled "no". `timeout`: the deadline stopped the wait. `error`: the pump
	 * threw. `closed`: ended without EOSE.
	 */
	status: ArenaRelayStatus
	events: number
	refusals: number
	/** True when this relay reported EOSE (or, on a bounded read, completed). */
	eose: boolean
	error: string | null
}

export interface ArenaReadHealth {
	relays: ArenaRelayHealth[]
	/**
	 * Relays that explicitly reported EOSE. **Transport-dependent**: measured
	 * 2026-11-13, the web applesauce adapter never fills its `CaughtUpInfo.eose`
	 * for a `ws://` relay and settles by timeout instead, so this can be empty on
	 * a perfectly healthy read. `answered` is the field to rely on.
	 */
	eose: string[]
	/** Relays that answered in the only sense that matters: an event, or an EOSE. */
	answered: string[]
	/** Relays that answered with a refusal: they cannot serve this subscription. */
	refused: string[]
	/** Relays whose connection failed or never established — unreachable, not silent. */
	unreachable: string[]
	/**
	 * Relays that have not answered — the ones that stalled. A relay that refused,
	 * or that could not be reached, is accounted for and is *not* here (see
	 * {@link refused} / {@link unreachable}).
	 */
	pending: string[]
	/** Relays whose subscription threw. */
	failed: string[]
	/** No relay is configured at all, or not one of them answered. */
	noRelaysReachable: boolean
	/** No event arrived — an honest empty answer, which may be correct. */
	empty: boolean
	/** The caller's signal fired; the result is partial by construction. */
	aborted: boolean
}

export interface ArenaBidView {
	eventId: string
	bidder: string
	createdAt: number
	/** The delta this bid added (`client.ts:63`). */
	amount: number | null
	relays: string[]
}

export interface ArenaAuctionView {
	/** `1440:<seller>:<d>`. */
	coordinate: string
	seller: string
	d: string
	/** The first 1440 for `(seller, d)`; bids bind to this id, not to a version (decision §4.1-4.2). */
	rootEventId: string
	/** The latest version that passed the immutable check. */
	canonicalEventId: string
	createdAt: number
	/**
	 * The **root** 1440's `created_at` — when the auction actually started.
	 * `createdAt` above is the canonical version's, which moves forward when the
	 * seller edits display fields, so an end time derived from it would drift.
	 * Additive: consumers that predate it are unaffected.
	 */
	rootCreatedAt: number
	content: ArenaCreateContent
	/** How many 1440 versions exist, accepted or not — a display aid, not a count of anything authoritative. */
	versions: number
	bids: ArenaBidView[]
	/**
	 * Per-bidder position: the sum of the bidder's **live** legs. A bid is a
	 * **delta** added to a position (R1-A); a leg a kind-1443 refund receipt names
	 * is dead and is not summed (see the assembly below for the rule and the
	 * invariant it assumes). `null` means the position is **not known** — a leg's
	 * liveness could not be determined because the read could not vouch for the
	 * refund receipts it read — and is never a partial sum. A *derived view*, not
	 * an outcome: the authority on who won is the 1445 verdict, and the
	 * authority on whether money moved is the mint (`REPLY` §4.2).
	 */
	positions: Record<string, number | null>
	/**
	 * The best derived position, or `null` when no top position can be named —
	 * no bids, or at least one bidder whose position is unknown (`null` above),
	 * who could be above the best known one.
	 */
	topBid: { bidder: string; total: number } | null
	/** Bids whose `amount` was not a finite number; the positions above are then incomplete. */
	bidsWithoutAmount: number
	verdicts: ParsedArenaVerdict[]
	/**
	 * The money receipts the read verified for this auction (kinds 1443/1444),
	 * deduped by `(bidId, outcome)` at the earliest anchored height, ordered by
	 * height ascending. A verdict is a claim; a receipt is money that moved —
	 * these are the latter.
	 */
	receipts: ParsedArenaReceipt[]
	/** The earliest-anchored refund receipt per `bidId`, for a per-bid lookup. */
	refundForBid: Record<string, ParsedArenaReceipt>
	/** The earliest-anchored settle receipt per `bidId`, for a per-bid lookup. */
	settleForBid: Record<string, ParsedArenaReceipt>
	/** The lot-level settle: the earliest-anchored 1444 this auction carries, or `null`. */
	settleReceipt: ParsedArenaReceipt | null
	/**
	 * The lot's **committed end** as the chain published it (kind 1449), at the
	 * highest anchored height, or `null` when no 1449 named this lot. `null` is
	 * *no committed end read* — never the create-derived end, which the card
	 * model computes separately and labels as such.
	 */
	committedEnd: ParsedArenaLotState | null
	/**
	 * Every committed end read for this lot, ordered by anchored height
	 * ascending. Empty when none was read; a surface can see the per-bid ordinal
	 * history here.
	 */
	committedEnds: ParsedArenaLotState[]
	/**
	 * The chain's refusal of this lot's **create** (a 1450 naming the root
	 * create's event id), or `null` when none was read.
	 *
	 * A refusal names no coordinate and no `d`, so it cannot arrive in a lot
	 * read's base REQ: it is asked for by the create's own event id, in the
	 * follow-up REQ ({@link arenaLotCreateEventFilters}). `null` here is
	 * therefore *no refusal read* — never an answer that the chain did not refuse.
	 */
	createRefusal: ArenaRefusedCreateFact | null
	/**
	 * The chain's **acceptance** of this lot's create (kind 1449,
	 * `arena.createadmit.v1`), at the earliest anchored height, or `null` when no
	 * acceptance fact was read.
	 *
	 * This is the fact the app **follows** a lot on: `null` is *no acceptance
	 * read* — never "accepted" (nothing else is the chain's word for that) and
	 * never "refused" (that is {@link ArenaAuctionView.createRefusal}, in the
	 * chain's own words). An auction with no acceptance fact is not followed at
	 * all: it is dropped from discovery and, on direct navigation, resolved and
	 * told which constraint failed.
	 */
	createAdmit: ParsedArenaCreateAdmit | null
	/**
	 * The chain's refusals of this lot's **bids** (1450 events naming a kind-1441),
	 * one per refused bid event id, at the earliest anchored height.
	 *
	 * Only a bid the chain refused **at delivery** appears here. A bid refused at
	 * admission is discarded in `CheckTx` and leaves no record — so an absent
	 * entry is *no refusal read*, never "accepted".
	 */
	bidRefusals: ArenaRefusedCreateFact[]
	/**
	 * The chain's **admission facts** for this lot's bids (kind 1449,
	 * `arena.bidadmit.v1`), deduped by bid id at the earliest anchored height,
	 * ordered by anchored height ascending. This is the one fact that says the
	 * chain took a bid — an ACK, a timeout or a `highAmount` is not it.
	 */
	admissions: ParsedArenaBidAdmit[]
	/** The admission that names a bid id, for a per-bid lookup — the one thing a bid panel needs. */
	admissionForBid: Record<string, ParsedArenaBidAdmit>
	relays: string[]
}

export interface ArenaRejectedCreate {
	eventId: string
	seller: string
	d: string
	reason: string
	/** For `arena.immutable_field_changed`: the field that moved. */
	field: string | null
	detail: string
}

/** Two relays returned different outcome sets for one auction. A signal, not proof. */
export interface ArenaVerdictDivergence {
	auctionId: string
	/** Relay url → the distinct outcomes it reports, sorted. */
	byRelay: Record<string, string[]>
}

/** Two relays report different `app_hash` at the same height. A signal, not proof. */
export interface ArenaCommitmentFork {
	height: number
	byRelay: Record<string, string[]>
}

/** A kind-1447 state commitment with its provenance: the parsed anchor plus the relays that delivered it. */
export interface ArenaStateCommitmentView extends ParsedArenaStateCommitment {
	/** Every relay that delivered this commitment. */
	relays: string[]
}

/**
 * A create the chain **refused** (a kind-1450 naming a create's event id), with
 * the chain's own reason verbatim. Distinct from {@link ArenaRejectedCreate},
 * which is a create this read refused locally: this one the **chain** refused.
 */
export interface ArenaRefusedCreateFact {
	/** The refusal event id. */
	refusalEventId: string
	/** The create event id the chain refused. */
	createEventId: string
	/** The refused event's kind (1440 for a create), or `null` when unreadable. */
	refusedKind: number | null
	/** The chain's own reason, verbatim — never invented, never re-worded. */
	reason: string
	/** The anchored height the refusal names. */
	height: number
	/** The anchored block hash the refusal names. */
	blockHash: string
	/** The signing validator. */
	validatorPubkey: string
}

export interface ArenaAuctionSnapshot {
	/** Canonical auctions, `created_at` descending (tie: lowest event id first). */
	auctions: ArenaAuctionView[]
	/** Verdicts whose `auction` id matches no create this read saw. */
	orphanVerdicts: ParsedArenaVerdict[]
	/** Receipts whose `auction` id matches no create this read saw. */
	orphanReceipts: ParsedArenaReceipt[]
	/** Committed ends (kind 1449) whose coordinate matches no create this read saw. */
	orphanLotStates: ParsedArenaLotState[]
	/** Bid admissions (kind 1449, `arena.bidadmit.v1`) whose coordinate matches no create this read saw. */
	orphanAdmissions: ParsedArenaBidAdmit[]
	/** Create admissions (kind 1449, `arena.createadmit.v1`) whose coordinate matches no create this read saw. */
	orphanCreateAdmits: ParsedArenaCreateAdmit[]
	/** Every create the chain refused (kind 1450), deduped at the earliest anchored height. */
	refusedCreates: ArenaRefusedCreateFact[]
	/** State commitments, height descending then time descending, then validator pubkey. */
	stateCommitments: ArenaStateCommitmentView[]
	highestCommitment: ParsedArenaStateCommitment | null
	commitmentForks: ArenaCommitmentFork[]
	verdictDivergence: ArenaVerdictDivergence[]
	/** 1440 versions refused by the immutable check or by the supersession rule. */
	rejectedCreates: ArenaRejectedCreate[]
	/** Everything else the gate refused (wrong kind, bad JSON, no anchor). */
	refusals: ArenaRefusedEvent[]
	health: ArenaReadHealth
}

/**
 * **Is this lot followed at all?** The gate is the chain's own positive fact: a
 * create-admission (`arena.createadmit.v1`, kind 1449) naming the coordinate.
 *
 * Nothing weaker counts. A create on a relay is a *claim*; a relay ACK is
 * storage; an absent fact is *no acceptance read* — never "accepted", and never
 * "refused" (the chain's own refusal is a kind 1450, carried in
 * {@link ArenaAuctionView.createRefusal}).
 *
 * It lives beside the view it reads so every surface adapter applies the one
 * rule: reading the fact and deciding to follow a lot must not be two opinions
 * (`auctionSurfacesRead.ts` gates the phase with it, `ArenaAuctionsListHost.tsx`,
 * `featuredAuctionLots.ts` and the storefront list filter with
 * {@link followedAuctionViews}).
 */
export function isFollowedAuction(view: ArenaAuctionView): boolean {
	return view.createAdmit !== null
}

/**
 * The discovery filter: the lots a surface may **follow**.
 *
 * A discovery surface (the arena list, the featured strip, the storefront list)
 * follows only what the chain accepted; a lot whose create-admission fact has
 * not been read is not listed at all. Direct navigation is different on purpose:
 * it resolves the event anyway and states which constraint failed, because a
 * create that exists on the relay and silently disappears is not an answer a
 * visitor can act on.
 */
export function followedAuctionViews(views: readonly ArenaAuctionView[]): ArenaAuctionView[] {
	return views.filter(isFollowedAuction)
}

/**
 * The immutable check and the version resolution live in the SDK parse
 * (`sdk/commerce/auctions/arena/arenaCreate.ts`), shared with the
 * live-activity worker. {@link resolveArenaCreateVersions} returns the root,
 * the accepted supersessions and every reject with the read's refusal name.
 */

export function emptyHealth(relays: readonly string[], aborted = false): ArenaReadHealth {
	const health = relays.map<ArenaRelayHealth>((url) => ({
		url,
		status: 'closed',
		events: 0,
		refusals: 0,
		eose: false,
		error: null,
	}))
	return summarizeHealth(health, aborted)
}

export function summarizeHealth(relays: ArenaRelayHealth[], aborted: boolean): ArenaReadHealth {
	const eose = relays.filter((r) => r.eose).map((r) => r.url)
	const failed = relays.filter((r) => r.status === 'error').map((r) => r.url)
	// `answered` is the field a caller trusts, so it means what it says: a relay
	// that delivered an event answered, whatever its transport did afterwards (a
	// relay that streams events and then drops is `answered` and `failed`). A
	// read that received events must never report `no-relays`.
	const answered = relays.filter((r) => r.status === 'ok' || r.events > 0).map((r) => r.url)
	// A relay that answered with a refusal, or that could not be reached, has
	// **answered the question "will you serve this subscription?"**. It is a
	// settled fact about that relay — not silence — so it must not hold the read
	// open and it is not `pending`. `timeout` (and the pre-read `closed`) are the
	// silence.
	const refused = relays.filter((r) => r.status === 'refused').map((r) => r.url)
	const unreachable = relays.filter((r) => r.status === 'unreachable' || r.status === 'error').map((r) => r.url)
	const accountedFor = new Set([...answered, ...refused, ...unreachable])
	const pending = relays.filter((r) => !accountedFor.has(r.url)).map((r) => r.url)
	return {
		relays,
		eose,
		answered,
		refused,
		unreachable,
		pending,
		failed,
		noRelaysReachable: relays.length === 0 || answered.length === 0,
		empty: relays.every((r) => r.events === 0),
		aborted,
	}
}

/**
 * Pure projection: decoded events → the canonical snapshot. Exported because a
 * consumer that is already holding events (a live stream accumulating them)
 * must be able to re-project without reopening subscriptions.
 *
 * `events` may contain duplicates; they are unioned by id here too, so the
 * function is safe on a raw concatenation of several relays' streams.
 */
export function projectArenaEvents(
	events: readonly ArenaAuctionEvent[],
	health: ArenaReadHealth = emptyHealth([]),
	refusals: readonly ArenaRefusedEvent[] = [],
): ArenaAuctionSnapshot {
	// ---- dedupe by id, unioning relay provenance --------------------------
	const byId = new Map<string, ArenaAuctionEvent>()
	for (const event of events) {
		const prior = byId.get(event.id)
		if (prior === undefined) {
			byId.set(event.id, event)
			continue
		}
		for (const relay of event.relays) if (!prior.relays.includes(relay)) prior.relays.push(relay)
	}

	const all = [...byId.values()]
	const creates = all.filter((e): e is ArenaCreateEvent => e.type === 'create')
	const bids = all.filter((e): e is ArenaBidEvent => e.type === 'bid')
	const verdictEvents = all.filter((e): e is ArenaVerdictEvent => e.type === 'verdict')
	const commitmentEvents = all.filter((e): e is ArenaStateCommitmentEvent => e.type === 'commitment')
	const receiptEvents = all.filter((e): e is ArenaReceiptEvent => e.type === 'receipt')
	const lotStateEvents = all.filter((e): e is ArenaLotStateEvent => e.type === 'lot-state')
	const bidAdmitEvents = all.filter((e): e is ArenaBidAdmitEvent => e.type === 'bid-admit')
	const createAdmitEvents = all.filter((e): e is ArenaCreateAdmitEvent => e.type === 'create-admit')
	const refusedFactEvents = all.filter((e): e is ArenaRefusedFactEvent => e.type === 'refused-fact')

	// ---- resolve 1440 versions ------------------------------------------
	const groups = new Map<string, ArenaCreateEvent[]>()
	for (const create of creates) {
		const key = auctionGroupKey(create.pubkey, create.d)
		const list = groups.get(key)
		if (list === undefined) groups.set(key, [create])
		else list.push(create)
	}

	const rejectedCreates: ArenaRejectedCreate[] = []
	const resolved = new Map<string, { root: ArenaCreateEvent; canonical: ArenaCreateEvent; versions: number; coordinate: string }>()

	for (const [key, versions] of groups) {
		const group = resolveArenaCreateVersions(versions)
		const canonical = canonicalArenaCreate(group)
		const coordinate = arenaAuctionCoordinate(group.root.pubkey, group.root.d)
		resolved.set(key, { root: group.root, canonical, versions: versions.length, coordinate })
		for (const reject of group.rejected) {
			rejectedCreates.push({
				eventId: reject.event.id,
				seller: reject.event.pubkey,
				d: reject.event.d,
				reason: reject.reason,
				field: reject.field,
				detail: reject.detail,
			})
		}
	}

	// ---- bind bids to auctions ------------------------------------------
	// `a` first (an explicit coordinate), then `e` = a known root (decision
	// §4.2), then `content.auction_id` when exactly one auction carries that
	// `d`. Anything else is unbound and is counted, not guessed.
	const refusalList: ArenaRefusedEvent[] = [...refusals]
	const rootToKey = new Map<string, string>()
	for (const [key, entry] of resolved) rootToKey.set(entry.root.id, key)
	const keyByD = new Map<string, string[]>()
	for (const [key, entry] of resolved) {
		const list = keyByD.get(entry.root.d)
		if (list === undefined) keyByD.set(entry.root.d, [key])
		else list.push(key)
	}

	const bidsByKey = new Map<string, ArenaBidView[]>()
	let unboundBids = 0
	for (const bid of bids) {
		let key: string | null = null
		if (bid.coordinate !== null) {
			for (const [candidate, entry] of resolved) {
				if (entry.coordinate === bid.coordinate) {
					key = candidate
					break
				}
			}
		}
		if (key === null && bid.rootEventId !== null) key = rootToKey.get(bid.rootEventId) ?? null
		if (key === null && bid.auctionId !== null) {
			const candidates = keyByD.get(bid.auctionId) ?? []
			if (candidates.length === 1) key = candidates[0]
		}
		if (key === null) {
			unboundBids += 1
			refusalList.push({
				relay: bid.relays.join(','),
				eventId: bid.id,
				kind: ARENA_AUCTION_BID_KIND,
				reason: ARENA_REFUSAL_UNBOUND_BID,
				detail: `no auction for a=${JSON.stringify(bid.coordinate)} e=${JSON.stringify(bid.rootEventId)} auction_id=${JSON.stringify(bid.auctionId)}`,
			})
			continue
		}
		const list = bidsByKey.get(key)
		const view: ArenaBidView = {
			eventId: bid.id,
			bidder: bid.pubkey,
			createdAt: bid.createdAt,
			amount: bid.amount,
			relays: bid.relays,
		}
		if (list === undefined) bidsByKey.set(key, [view])
		else list.push(view)
	}

	// ---- verdicts, grouped by auction id --------------------------------
	const verdictsByAuction = new Map<string, ParsedArenaVerdict[]>()
	const orphanVerdicts: ParsedArenaVerdict[] = []
	const dToCoordinate = new Map<string, string[]>()
	for (const entry of resolved.values()) {
		const list = dToCoordinate.get(entry.root.d)
		if (list === undefined) dToCoordinate.set(entry.root.d, [entry.coordinate])
		else list.push(entry.coordinate)
	}
	for (const event of verdictEvents) {
		const auctionId = event.verdict.auctionId
		const coordinate = auctionId.includes(':')
			? auctionId
			: (dToCoordinate.get(auctionId) ?? []).length === 1
				? dToCoordinate.get(auctionId)![0]
				: null
		if (coordinate === null) {
			orphanVerdicts.push(event.verdict)
			continue
		}
		const list = verdictsByAuction.get(coordinate)
		if (list === undefined) verdictsByAuction.set(coordinate, [event.verdict])
		else list.push(event.verdict)
	}

	// ---- receipts, grouped by auction id --------------------------------
	// Same resolution as verdicts: a receipt's `auction_id` is a coordinate, but
	// a bare `d` is accepted when exactly one auction carries it.
	const receiptsByAuction = new Map<string, ParsedArenaReceipt[]>()
	const receiptRelaysByAuction = new Map<string, Set<string>>()
	const orphanReceipts: ParsedArenaReceipt[] = []
	for (const event of receiptEvents) {
		const auctionId = event.receipt.auctionId
		const coordinate = auctionId.includes(':')
			? auctionId
			: (dToCoordinate.get(auctionId) ?? []).length === 1
				? dToCoordinate.get(auctionId)![0]
				: null
		if (coordinate === null) {
			orphanReceipts.push(event.receipt)
			continue
		}
		const list = receiptsByAuction.get(coordinate)
		if (list === undefined) receiptsByAuction.set(coordinate, [event.receipt])
		else list.push(event.receipt)
		const relays = receiptRelaysByAuction.get(coordinate) ?? new Set<string>()
		for (const relay of event.relays) relays.add(relay)
		receiptRelaysByAuction.set(coordinate, relays)
	}

	// ---- committed ends (1449) and refusals (1450), grouped by coordinate ---
	// Same resolution as verdicts and receipts: a 1449's `auction_id` is a
	// coordinate, but a bare `d` is accepted when exactly one auction carries it.
	// Dedupe is by `(auction_id, end_time)` at the earliest anchored height.
	const lotStatesByAuction = new Map<string, ParsedArenaLotState[]>()
	const lotStateRelaysByAuction = new Map<string, Set<string>>()
	const orphanLotStates: ParsedArenaLotState[] = []
	for (const event of lotStateEvents) {
		const auctionId = event.lotState.auctionId
		const coordinate = auctionId.includes(':')
			? auctionId
			: (dToCoordinate.get(auctionId) ?? []).length === 1
				? dToCoordinate.get(auctionId)![0]
				: null
		if (coordinate === null) {
			orphanLotStates.push(event.lotState)
			continue
		}
		const list = lotStatesByAuction.get(coordinate)
		if (list === undefined) lotStatesByAuction.set(coordinate, [event.lotState])
		else list.push(event.lotState)
		const relays = lotStateRelaysByAuction.get(coordinate) ?? new Set<string>()
		for (const relay of event.relays) relays.add(relay)
		lotStateRelaysByAuction.set(coordinate, relays)
	}

	// ---- bid admissions (1449, `arena.bidadmit.v1`), grouped by coordinate ---
	// Same resolution as verdicts, receipts and committed ends: an admission's
	// `auction_id` is a coordinate, but a bare `d` is accepted when exactly one
	// auction carries it. Dedupe is by bid id at the earliest anchored height — a
	// bid is announced once.
	const admitsByAuction = new Map<string, ParsedArenaBidAdmit[]>()
	const admitRelaysByAuction = new Map<string, Set<string>>()
	const orphanAdmissions: ParsedArenaBidAdmit[] = []
	for (const event of bidAdmitEvents) {
		const auctionId = event.admit.auctionId
		const coordinate = auctionId.includes(':')
			? auctionId
			: (dToCoordinate.get(auctionId) ?? []).length === 1
				? dToCoordinate.get(auctionId)![0]
				: null
		if (coordinate === null) {
			orphanAdmissions.push(event.admit)
			continue
		}
		const list = admitsByAuction.get(coordinate)
		if (list === undefined) admitsByAuction.set(coordinate, [event.admit])
		else list.push(event.admit)
		const relays = admitRelaysByAuction.get(coordinate) ?? new Set<string>()
		for (const relay of event.relays) relays.add(relay)
		admitRelaysByAuction.set(coordinate, relays)
	}

	// ---- create admissions (1449, `arena.createadmit.v1`), grouped by coordinate ---
	// The same resolution again, and the same dedupe rule: one acceptance per
	// coordinate, kept at the earliest anchored height. This is the fact the app
	// follows a lot on, so it is grouped exactly where the coordinate is known —
	// an acceptance whose coordinate matches no create this read saw is an orphan
	// and never silently accepted for some other lot.
	const createAdmitsByAuction = new Map<string, ParsedArenaCreateAdmit[]>()
	const createAdmitRelaysByAuction = new Map<string, Set<string>>()
	const orphanCreateAdmits: ParsedArenaCreateAdmit[] = []
	for (const event of createAdmitEvents) {
		const auctionId = event.admit.auctionId
		const coordinate = auctionId.includes(':')
			? auctionId
			: (dToCoordinate.get(auctionId) ?? []).length === 1
				? dToCoordinate.get(auctionId)![0]
				: null
		if (coordinate === null) {
			orphanCreateAdmits.push(event.admit)
			continue
		}
		const list = createAdmitsByAuction.get(coordinate)
		if (list === undefined) createAdmitsByAuction.set(coordinate, [event.admit])
		else list.push(event.admit)
		const relays = createAdmitRelaysByAuction.get(coordinate) ?? new Set<string>()
		for (const relay of event.relays) relays.add(relay)
		createAdmitRelaysByAuction.set(coordinate, relays)
	}

	// A refusal (a 1450) names a **create event id**, not a coordinate, so it is
	// deduped by `(event_id, reason)` at the earliest anchored height and kept at
	// the snapshot, where a surface that has the create's event id can find it.
	const refusedCreates: ArenaRefusedCreateFact[] = dedupeArenaRefusals(refusedFactEvents.map((event) => event.refusal)).map((refusal) => ({
		refusalEventId: refusal.eventId,
		createEventId: refusal.refusedEventId,
		refusedKind: refusal.refusedKind,
		reason: refusal.reason,
		height: refusal.height,
		blockHash: refusal.blockHash,
		validatorPubkey: refusal.signerPubkey,
	}))
	const refusedCreateByEventId = new Map<string, ArenaRefusedCreateFact>()
	for (const fact of refusedCreates) {
		const prior = refusedCreateByEventId.get(fact.createEventId)
		if (prior === undefined || fact.height < prior.height) refusedCreateByEventId.set(fact.createEventId, fact)
	}

	// ---- assemble views --------------------------------------------------
	const auctions: ArenaAuctionView[] = []
	for (const [key, entry] of resolved) {
		const auctionBids = [...(bidsByKey.get(key) ?? [])].sort((a, b) => a.createdAt - b.createdAt || a.eventId.localeCompare(b.eventId))

		const verdicts = [...(verdictsByAuction.get(entry.coordinate) ?? [])].sort(
			(a, b) => b.height - a.height || (a.validatorPubkey ?? '').localeCompare(b.validatorPubkey ?? ''),
		)

		// Dedupe the receipts by `(bidId, outcome)` at the earliest anchored
		// height — the same move re-published later is one move.
		const receipts = dedupeArenaReceipts(receiptsByAuction.get(entry.coordinate) ?? [])
		const refundForBid: Record<string, ParsedArenaReceipt> = {}
		const settleForBid: Record<string, ParsedArenaReceipt> = {}
		let settleReceipt: ParsedArenaReceipt | null = null
		for (const receipt of receipts) {
			if (receipt.outcome === 'refund') {
				if (refundForBid[receipt.bidId] === undefined) refundForBid[receipt.bidId] = receipt
			} else if (settleForBid[receipt.bidId] === undefined) {
				settleForBid[receipt.bidId] = receipt
			}
			// `receipts` is height-ascending, so the first settle is the lot-level one.
			if (receipt.outcome === 'settle' && settleReceipt === null) settleReceipt = receipt
		}

		// ---- positions, from the bidder's LIVE legs -------------------------
		// A bid is a **delta** added to its bidder's position (R1-A), so a position
		// is the sum of that bidder's legs. Not every leg is live:
		//
		// - a leg whose bid id a kind-1443 **refund receipt** names is dead — the
		//   chain voided it and returned the escrow — and is excluded
		//   (`refundForBid`, built from `arenaReceiptsRead.ts` above). Summing it
		//   is what made this read report a 645/646 floor over a chain floor of 532.
		// - a leg with no refund receipt is live **only when the read can vouch for
		//   the receipt set it read**. A relay whose subscription threw, or a read
		//   the caller aborted, leaves a refund unread and is a **settled gap** — the
		//   read will not ask that question again — so the absence of a receipt is
		//   then not evidence of liveness. The position is `null` — *not known* —
		//   never a partial sum, and the lot's top position is not known either
		//   (which the surfaces already have vocabulary for: `topBid === null` →
		//   `ArenaBidFloor.kind === 'unknown'` → `read-incomplete`).
		//
		//   A relay that is merely **pending** does not withhold a position. It has
		//   said nothing *yet*: that is an unknown, not a settled absence, and a
		//   page's read is live — every socket is kept open past EOSE and the REQ is
		//   reopened on the next cycle, so an unread refund is still a question being
		//   asked. Scoring it as a gap is what makes a healthy page flicker: the
		//   legs are the same events between two readings, but the position goes
		//   `null` the moment the boundary's health names a silent relay — a fact
		//   about the relay, never about the legs. Only the settled gaps (`failed`,
		//   `aborted`) withhold.
		//
		// Invariant this relies on: the chain publishes a **1443 refund naming the
		// bid id** for every leg it voids (read here through `arenaReceiptsRead.ts`),
		// and its coming **admission publication** names every bid it admits and the
		// bidder's resulting position. Until that publication is on the wire the
		// receipt is the only evidence of a dead leg, and a read with no failed relay
		// and no abort is the only warrant that no refund was missed. Chain side:
		// `~/work/wt-validator` `docs/PLAN-2026-11-19-additive-rebid-chain.md` §6-1.
		const receiptsComplete = health.failed.length === 0 && !health.aborted
		const positions: Record<string, number | null> = {}
		let bidsWithoutAmount = 0
		for (const bid of auctionBids) {
			if (bid.amount === null) {
				bidsWithoutAmount += 1
				continue
			}
			if (refundForBid[bid.eventId] !== undefined) continue
			if (!receiptsComplete) {
				positions[bid.bidder] = null
				continue
			}
			positions[bid.bidder] = (positions[bid.bidder] ?? 0) + bid.amount
		}
		// The top position is only nameable when **every** position is known: a
		// rival whose position is unknown could be above the best known one, so
		// naming a top would be a claim the read cannot support.
		let topBid: { bidder: string; total: number } | null = null
		let positionsUnknown = false
		for (const [bidder, total] of Object.entries(positions)) {
			if (total === null) {
				positionsUnknown = true
				continue
			}
			if (topBid === null || total > topBid.total || (total === topBid.total && bidder < topBid.bidder)) {
				topBid = { bidder, total }
			}
		}
		if (positionsUnknown) topBid = null

		const relays = new Set<string>()
		for (const relay of entry.canonical.relays) relays.add(relay)
		for (const bid of auctionBids) for (const relay of bid.relays) relays.add(relay)
		for (const relay of receiptRelaysByAuction.get(entry.coordinate) ?? []) relays.add(relay)
		for (const relay of lotStateRelaysByAuction.get(entry.coordinate) ?? []) relays.add(relay)
		for (const relay of admitRelaysByAuction.get(entry.coordinate) ?? []) relays.add(relay)
		for (const relay of createAdmitRelaysByAuction.get(entry.coordinate) ?? []) relays.add(relay)

		// The committed ends, deduped by `(auction_id, end_time)` at the earliest
		// anchored height, ordered by height ascending; the highest-anchored one
		// is the chain's latest word on where the end is.
		const committedEnds = dedupeArenaLotStates(lotStatesByAuction.get(entry.coordinate) ?? [])
		const committedEnd = committedEnds.length === 0 ? null : committedEnds[committedEnds.length - 1]
		// The chain's refusal of this create, keyed on the root create's event id
		// (a 1450 names the create, never a version).
		const createRefusal = refusedCreateByEventId.get(entry.root.id) ?? null
		// **Bid** refusals: the chain records a bid it refused *at delivery* (the
		// late family, the block-time locktime floor, a duplicate bid) as a 1450
		// naming the kind-1441. A bid refused at admission (no proof of funds, a
		// bad escrow signature) is discarded in `CheckTx` and never recorded —
		// that absence is not a refusal, and this list never claims one.
		// Owner ruling: `notes/DECISION-2026-11-18-refused-bids-are-not-committed.md`.
		const bidRefusals: ArenaRefusedCreateFact[] = []
		for (const bid of auctionBids) {
			const refusal = refusedCreateByEventId.get(bid.eventId)
			if (refusal === undefined || refusal.refusedKind !== ARENA_AUCTION_BID_KIND) continue
			bidRefusals.push(refusal)
		}

		// **Bid admissions**: the chain's record that it took a bid (kind 1449,
		// `arena.bidadmit.v1`), deduped by bid id at the earliest anchored height.
		// The chain publishes nothing about a leg it never admitted or one it
		// immediately outbid (`~/work/wt-validator`
		// `docs/ADDITIVE-REBID-2026-11-19-RESULT.md` §2), so an absence here is *no
		// admission read* — never a refusal, and never "the chain rejected it".
		const admissions = dedupeArenaBidAdmits(admitsByAuction.get(entry.coordinate) ?? [])
		const admissionForBid: Record<string, ParsedArenaBidAdmit> = {}
		for (const admit of admissions) {
			if (admissionForBid[admit.bidId] === undefined) admissionForBid[admit.bidId] = admit
		}

		// **The create's acceptance** (kind 1449, `arena.createadmit.v1`): the
		// chain's own record that it took this create, deduped at the earliest
		// anchored height. This is the gate the app follows the lot on, so `null`
		// is *no acceptance read* and the surfaces say so — never "accepted".
		const createAdmit = dedupeArenaCreateAdmits(createAdmitsByAuction.get(entry.coordinate) ?? [])[0] ?? null

		auctions.push({
			coordinate: entry.coordinate,
			seller: entry.root.pubkey,
			d: entry.root.d,
			rootEventId: entry.root.id,
			canonicalEventId: entry.canonical.id,
			createdAt: entry.canonical.createdAt,
			rootCreatedAt: entry.root.createdAt,
			content: entry.canonical.content_,
			versions: entry.versions,
			bids: auctionBids,
			positions,
			topBid,
			bidsWithoutAmount,
			verdicts,
			receipts,
			refundForBid,
			settleForBid,
			settleReceipt,
			committedEnd,
			committedEnds,
			createRefusal,
			createAdmit,
			bidRefusals,
			admissions,
			admissionForBid,
			relays: [...relays].sort(),
		})
	}

	auctions.sort((a, b) => b.createdAt - a.createdAt || a.canonicalEventId.localeCompare(b.canonicalEventId))

	// ---- state commitments ----------------------------------------------
	// The identity includes `time`. Several commitments at one unchanged height
	// (the ephemeral heartbeat, and today the 1 s publisher) share
	// `(validator, height, app_hash)`; without `time` they collapse to one, the
	// *first* seen wins, and the newest chain time is lost — which would make the
	// clock as stale as the oldest tick at that height. A `null` time is its own
	// identity: "no time" is not the same tick as any concrete one.
	const commitmentByKey = new Map<string, { commitment: ParsedArenaStateCommitment; relays: Set<string> }>()
	for (const event of commitmentEvents) {
		const key = `${event.commitment.validatorPubkey ?? ''}\u0000${event.commitment.height}\u0000${event.commitment.appHash}\u0000${event.commitment.time ?? 'no-time'}`
		const prior = commitmentByKey.get(key)
		if (prior === undefined) commitmentByKey.set(key, { commitment: event.commitment, relays: new Set(event.relays) })
		else for (const relay of event.relays) prior.relays.add(relay)
	}
	const stateCommitments: ArenaStateCommitmentView[] = [...commitmentByKey.values()]
		.map((entry) => ({ ...entry.commitment, relays: [...entry.relays].sort() }))
		// height desc, then time desc (the newest chain time at a height wins),
		// then the validator key as the final, stable tie-break. A commitment with
		// no `time` sorts last at its height: an unknown time never claims the
		// front over a stated one.
		.sort((a, b) => {
			if (a.height !== b.height) return b.height - a.height
			if (a.time !== b.time) {
				if (a.time === null) return 1
				if (b.time === null) return -1
				return b.time - a.time
			}
			return (a.validatorPubkey ?? '').localeCompare(b.validatorPubkey ?? '')
		})
	const highestCommitment = stateCommitments[0] ?? null

	// ---- divergence (the equivocation signal the REPLY note asks for) ----
	const commitmentForks: ArenaCommitmentFork[] = []
	const commitmentByHeight = new Map<number, ArenaCommitmentFork>()
	for (const entry of commitmentByKey.values()) {
		const { height, appHash, validatorPubkey } = entry.commitment
		const fork = commitmentByHeight.get(height) ?? { height, byRelay: {} }
		for (const relay of entry.relays) {
			const list = fork.byRelay[relay] ?? []
			if (!list.includes(appHash)) list.push(appHash)
			fork.byRelay[relay] = list.sort()
		}
		if (validatorPubkey === null) continue
		commitmentByHeight.set(height, fork)
	}
	for (const fork of commitmentByHeight.values()) {
		const shapes = new Set(Object.values(fork.byRelay).map((hashes) => hashes.join('|')))
		if (Object.keys(fork.byRelay).length > 1 && shapes.size > 1) {
			commitmentForks.push({ height: fork.height, byRelay: fork.byRelay })
		}
	}
	commitmentForks.sort((a, b) => b.height - a.height)

	const verdictDivergence: ArenaVerdictDivergence[] = []
	const verdictsByAuctionId = new Map<string, Record<string, string[]>>()
	for (const event of verdictEvents) {
		const auctionId = event.verdict.auctionId
		const byRelay = verdictsByAuctionId.get(auctionId) ?? {}
		for (const relay of event.relays) {
			const list = byRelay[relay] ?? []
			if (!list.includes(event.verdict.outcome)) list.push(event.verdict.outcome)
			byRelay[relay] = list.sort()
		}
		verdictsByAuctionId.set(auctionId, byRelay)
	}
	for (const [auctionId, byRelay] of verdictsByAuctionId) {
		const relayCount = Object.keys(byRelay).length
		const shapes = new Set(Object.values(byRelay).map((outcomes) => outcomes.join('|')))
		if (relayCount > 1 && shapes.size > 1) verdictDivergence.push({ auctionId, byRelay })
	}
	verdictDivergence.sort((a, b) => a.auctionId.localeCompare(b.auctionId))

	const boundedRefusals = refusalList.slice(0, MAX_REFUSALS)

	return {
		auctions,
		orphanVerdicts,
		orphanReceipts,
		orphanLotStates,
		orphanAdmissions,
		orphanCreateAdmits,
		refusedCreates,
		stateCommitments,
		highestCommitment,
		commitmentForks,
		verdictDivergence,
		rejectedCreates,
		refusals: boundedRefusals,
		health,
	}
}

/** How many refusals a snapshot carries before the list is truncated. */
export const MAX_REFUSALS = 200
