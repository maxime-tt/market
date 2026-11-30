/**
 * Tests for the arena read's **seller-scoped** filter half (`arenaRead.ts`):
 * `arenaSellerFilters` and `arenaSellerFollowUpFilters`. Pure — no relay, no
 * React: the read's seller half is exactly two filter builders, and what they
 * must and must not ask for is the whole contract.
 *
 * The rest of `arenaRead.ts` (the gate and the projection) is exercised where
 * the read is driven over a fake transport
 * (`platform/web/auctions/relay/arenaAuctionRead.test.ts`).
 *
 * Ids and pubkeys are deliberately short and non-hex: they are opaque strings to
 * the filters, and a 64-hex literal in a test file is indistinguishable from a
 * key to the pre-commit scanner.
 */
import { describe, expect, test } from 'bun:test'

import { matchesFilter, type EventFilter, type NostrEventLike } from '@sdk/core'
import {
	ARENA_AUCTION_BID_KIND,
	ARENA_AUCTION_CREATE_KIND,
	ARENA_AUCTION_REFUND_KIND,
	ARENA_AUCTION_SETTLE_KIND,
	ARENA_LOT_STATE_KIND,
	ARENA_REFUSED_KIND,
	ARENA_STATE_COMMITMENT_KIND,
	ARENA_VERDICT_KIND,
} from '@sdk/commerce/auctions/constants'
import {
	arenaAuctionFilters,
	arenaLotCoordinateFilters,
	arenaLotFilters,
	arenaReopenFilters,
	arenaSellerFilters,
	arenaSellerFollowUpFilters,
	decodeArenaEvent,
	type ArenaAuctionEvent,
} from '@sdk/commerce/auctions/arena'

const SELLER_A = 'seller-alice'
const SELLER_B = 'seller-bob'

/** A create as the read decodes one: `id`, its signer (the seller) and its `d`. */
function createEvent(over: { id: string; pubkey?: string; d?: string }): NostrEventLike {
	const d = over.d ?? 'lot-1'
	return {
		id: over.id,
		pubkey: over.pubkey ?? SELLER_A,
		created_at: 1000,
		kind: ARENA_AUCTION_CREATE_KIND,
		tags: [['d', d]],
		content: JSON.stringify({
			auction_id: d,
			title: 'A lot',
			startPrice: 1000,
			minIncrement: 10,
			durationSec: 3600,
			mode: 'fixed',
		}),
	}
}

/** Run a fixture through the read's own gate, so the test never fabricates a decoded event. */
function decoded(event: NostrEventLike): ArenaAuctionEvent {
	const result = decodeArenaEvent(event, 'wss://test')
	if (!result.ok) throw new Error(`fixture refused: ${result.refusal.reason}: ${result.refusal.detail}`)
	return result.event
}

const COORD_A_1 = `1440:${SELLER_A}:lot-1`

describe('arenaSellerFilters', () => {
	test('names the seller as the create author, and keeps the lot read’s clock window', () => {
		expect(arenaSellerFilters(SELLER_A)).toEqual([
			{ kinds: [ARENA_AUCTION_CREATE_KIND], authors: [SELLER_A] },
			{ kinds: [ARENA_STATE_COMMITMENT_KIND], limit: 60 },
		])
	})

	test('is not the whole-arena firehose: no unconstrained create, no empty selector', () => {
		const filters = arenaSellerFilters(SELLER_A)
		expect(filters).not.toEqual(arenaAuctionFilters())
		// The only create filter names the seller; no filter asks for a create
		// unnamed (which is the slow, whole-arena REQ).
		const creates = filters.filter((filter) => (filter.kinds ?? []).includes(ARENA_AUCTION_CREATE_KIND))
		expect(creates).toEqual([{ kinds: [ARENA_AUCTION_CREATE_KIND], authors: [SELLER_A] }])
		// And no tag selector is ever emitted empty (`'#d': []` and friends are read
		// by some relays as "match everything").
		for (const filter of filters) expect(noEmptyTagArray(filter)).toBe(true)
	})

	test('an empty seller drops the author selector rather than emitting an empty one', () => {
		const filters = arenaSellerFilters('')
		expect(filters).toEqual([{ kinds: [ARENA_STATE_COMMITMENT_KIND], limit: 60 }])
		// The clock stays, because an empty filter list is the whole-arena firehose.
		expect(filters).toHaveLength(1)
		expect(filters.some((filter) => filter.authors !== undefined && filter.authors.length === 0)).toBe(false)
	})
})

describe('arenaSellerFollowUpFilters', () => {
	test('asks for each create’s own #e (its bids and its refusal) and each lot’s #auction coordinate', () => {
		const a = decoded(createEvent({ id: 'a1', d: 'lot-a' }))
		const b = decoded(createEvent({ id: 'b1', d: 'lot-b' }))
		const coordinates = [`1440:${SELLER_A}:lot-a`, `1440:${SELLER_A}:lot-b`]
		expect(arenaSellerFollowUpFilters([a, b])).toEqual([
			{ kinds: [ARENA_AUCTION_BID_KIND], '#e': ['a1', 'b1'] },
			{ kinds: [ARENA_REFUSED_KIND], '#e': ['a1', 'b1'] },
			// One budget per coordinate-tagged kind group, so a burst of one cannot
			// starve another's answer (`arenaLotCoordinateFilters`).
			{ kinds: [ARENA_AUCTION_REFUND_KIND, ARENA_AUCTION_SETTLE_KIND], '#auction': coordinates, limit: 500 },
			{ kinds: [ARENA_VERDICT_KIND], '#auction': coordinates, limit: 500 },
			{ kinds: [ARENA_LOT_STATE_KIND], '#auction': coordinates, limit: 500 },
		])
	})

	test('no create yet is no extra filter, and no tag selector is ever empty', () => {
		expect(arenaSellerFollowUpFilters([])).toEqual([])
		// A create read twice (two relays) still dedupes: one id, one coordinate.
		const twice = [decoded(createEvent({ id: 'a1', d: 'lot-1' })), decoded(createEvent({ id: 'a1', d: 'lot-1' }))]
		const filters = arenaSellerFollowUpFilters(twice)
		expect(filters).toEqual([
			{ kinds: [ARENA_AUCTION_BID_KIND], '#e': ['a1'] },
			{ kinds: [ARENA_REFUSED_KIND], '#e': ['a1'] },
			{ kinds: [ARENA_AUCTION_REFUND_KIND, ARENA_AUCTION_SETTLE_KIND], '#auction': [COORD_A_1], limit: 500 },
			{ kinds: [ARENA_VERDICT_KIND], '#auction': [COORD_A_1], limit: 500 },
			{ kinds: [ARENA_LOT_STATE_KIND], '#auction': [COORD_A_1], limit: 500 },
		])
		for (const filter of filters) expect(noEmptyTagArray(filter)).toBe(true)
	})

	test('dedupes and sorts ids and coordinates, so a repeated call is byte-identical', () => {
		// Read out of order, and one create twice: the ids and coordinates come back
		// sorted and deduped, so the same set of creates yields the same bytes — the
		// read subscribes a follow-up once per distinct filter set, and a bid
		// arriving between two creates must not open a redundant REQ.
		const z = decoded(createEvent({ id: 'z9', d: 'lot-z' }))
		const a = decoded(createEvent({ id: 'a1', d: 'lot-a' }))
		const aAgain = decoded(createEvent({ id: 'a1', d: 'lot-a' }))

		const forward = arenaSellerFollowUpFilters([z, a, aAgain])
		const backward = arenaSellerFollowUpFilters([a, aAgain, z])
		expect(forward).toEqual(backward)
		expect(JSON.stringify(forward)).toBe(JSON.stringify(backward))
		expect(forward).toEqual([
			{ kinds: [ARENA_AUCTION_BID_KIND], '#e': ['a1', 'z9'] },
			{ kinds: [ARENA_REFUSED_KIND], '#e': ['a1', 'z9'] },
			{
				kinds: [ARENA_AUCTION_REFUND_KIND, ARENA_AUCTION_SETTLE_KIND],
				'#auction': [`1440:${SELLER_A}:lot-a`, `1440:${SELLER_A}:lot-z`],
				limit: 500,
			},
			{ kinds: [ARENA_VERDICT_KIND], '#auction': [`1440:${SELLER_A}:lot-a`, `1440:${SELLER_A}:lot-z`], limit: 500 },
			{ kinds: [ARENA_LOT_STATE_KIND], '#auction': [`1440:${SELLER_A}:lot-a`, `1440:${SELLER_A}:lot-z`], limit: 500 },
		])
	})

	test('a create belonging to another seller never contributes a coordinate', () => {
		// The isolation is the base REQ's job: it names exactly one author and one
		// kind, and a foreign create matches none of its filters (the clock filter
		// is another kind) — so a foreign create is never read, never reaches this
		// follow-up, and its coordinate can never appear. Asserted with the SDK's
		// own REQ matcher, not a re-implementation.
		const base = arenaSellerFilters(SELLER_A)
		expect(base.some((filter) => matchesFilter(createEvent({ id: 'b1', pubkey: SELLER_B, d: 'their-lot' }), filter))).toBe(false)
		// …while the seller's own create does match, and its one coordinate is what
		// the follow-up carries — no other seller's.
		const mine = createEvent({ id: 'a1', pubkey: SELLER_A, d: 'lot-1' })
		expect(base.some((filter) => matchesFilter(mine, filter))).toBe(true)
		const coordinates = arenaSellerFollowUpFilters([decoded(mine)]).flatMap((filter) => filter['#auction'] ?? [])
		// One coordinate, asked for once per kind group: three filters, each naming
		// only this seller's lot.
		expect(coordinates).toEqual([COORD_A_1, COORD_A_1, COORD_A_1])
		expect(coordinates.some((coordinate) => coordinate.includes(SELLER_B))).toBe(false)
	})
})

/** True when no `#…` selector on the filter is an empty array. */
function noEmptyTagArray(filter: EventFilter): boolean {
	for (const [key, value] of Object.entries(filter)) {
		if (!key.startsWith('#')) continue
		if (Array.isArray(value) && value.length === 0) return false
	}
	return true
}

// =========================================================================
// The coordinate budgets, and the reopen window
// =========================================================================

describe('arenaLotCoordinateFilters', () => {
	test('asks for one budget per coordinate-tagged kind group', () => {
		// A lot's receipts, its verdicts and its committed ends / bid admissions all
		// name the lot's `auction` coordinate, and a relay caps each filter's answer:
		// one filter over all four kinds spends a single budget on whichever kind the
		// chain published in bursts, and the oldest of the rest — a committed end the
		// page states the end from — falls out of the newest slice.
		expect(arenaLotCoordinateFilters([COORD_A_1])).toEqual([
			{ kinds: [ARENA_AUCTION_REFUND_KIND, ARENA_AUCTION_SETTLE_KIND], '#auction': [COORD_A_1], limit: 500 },
			{ kinds: [ARENA_VERDICT_KIND], '#auction': [COORD_A_1], limit: 500 },
			{ kinds: [ARENA_LOT_STATE_KIND], '#auction': [COORD_A_1], limit: 500 },
		])
	})

	test('no coordinate is no filter, never an empty selector', () => {
		expect(arenaLotCoordinateFilters([])).toEqual([])
	})
})

describe('arenaReopenFilters', () => {
	test('narrows every filter that is not a create, which is asked for unchanged', () => {
		const filters = arenaLotFilters(SELLER_A, 'lot-1')
		const narrowed = arenaReopenFilters(filters, 900)
		// The create filter itself, not a copy: a reopen must still deliver the create,
		// because a read opens its follow-ups (`#e` bids, the `#auction` coordinate)
		// from the creates a cycle actually delivered.
		expect(narrowed[0]).toBe(filters[0])
		expect(narrowed[0]).not.toHaveProperty('since')
		// Everything else is the same filter with the window — the coordinate groups
		// and the clock included: one cycle asks one question.
		for (const [index, filter] of narrowed.entries()) {
			if (index === 0) continue
			expect(filter).toEqual({ ...filters[index], since: 900 })
		}
	})

	test('a null window asks for the set unchanged', () => {
		const filters = arenaLotFilters(SELLER_A, 'lot-1')
		expect(arenaReopenFilters(filters, null)).toBe(filters)
	})
})
