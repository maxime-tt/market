/**
 * platform/web/notifications/arenaMonitorRules.test.ts — the monitor's arena mapping.
 *
 * Two directions are pinned for every branch:
 *
 *   - a **retired** 30408 / 1023 / 1024 event arriving produces nothing at all (no key, no phase, no
 *     position) — the branch is gone, not a no-op that silently keeps a listener alive;
 *   - the equivalent **arena** event produces the path the monitor then acts on.
 */
import { describe, expect, test } from 'bun:test'
import {
	arenaBidBinding,
	arenaBidderLeads,
	arenaBidPositions,
	arenaCreateIdentity,
	arenaLotStateBinding,
	arenaNotificationKey,
	arenaPhaseWindow,
	arenaVerdictKey,
	type ArenaEventLike,
	type ArenaPositionBid,
} from './arenaMonitorRules'

const SELLER = 'a'.repeat(64)
const BIDDER = 'b'.repeat(64)
const OTHER_BIDDER = 'c'.repeat(64)
const COORDINATE = `1440:${SELLER}:lot-1`

const event = (overrides: Partial<ArenaEventLike> & { kind: number }): ArenaEventLike => ({
	pubkey: SELLER,
	created_at: 1_700_000_000,
	tags: [],
	content: '',
	...overrides,
})

const create = (overrides: Partial<ArenaEventLike> & { content?: string } = {}): ArenaEventLike =>
	event({
		kind: 1440,
		tags: [['d', 'lot-1']],
		content: JSON.stringify({ auction_id: 'lot-1', startPrice: 1000, durationSec: 3600 }),
		...overrides,
	})

const bid = (bidder: string, amount: number): ArenaEventLike =>
	event({
		kind: 1441,
		pubkey: bidder,
		tags: [
			['e', 'root-event-id'],
			['a', COORDINATE],
		],
		content: JSON.stringify({ auction: COORDINATE, auction_id: 'lot-1', amount }),
	})

const verdict = (auction: string, overrides: Partial<ArenaEventLike> = {}): ArenaEventLike =>
	event({
		kind: 1445,
		pubkey: 'd'.repeat(64),
		tags: [['auction', auction]],
		content: JSON.stringify({ schema: 'arena.verdict.v1', outcome: 'winner', auction_id: auction }),
		...overrides,
	})

// ---------------------------------------------------------------------------
// The retired series: every rule answers "nothing"
// ---------------------------------------------------------------------------

describe('retired 30408-family events produce nothing', () => {
	test('a 30408 listing has no arena identity, key or phase', () => {
		const retired = event({
			kind: 30408,
			tags: [['d', 'lot-1']],
			content: JSON.stringify({ auction_id: 'lot-1', start_at: 1_700_000_000, end_at: 1_700_003_600 }),
		})

		expect(arenaCreateIdentity(retired)).toBeNull()
		expect(arenaNotificationKey(retired)).toBe('')
		expect(arenaPhaseWindow(retired)).toBeNull()
	})

	test('a 1023 bid is not bound to any lot', () => {
		const retiredBid = event({
			kind: 1023,
			pubkey: BIDDER,
			tags: [
				['a', `30408:${SELLER}:lot-1`],
				['e', 'root-event-id'],
			],
			content: JSON.stringify({ amount: 5000 }),
		})

		expect(arenaBidBinding(retiredBid)).toBeNull()
	})

	test('a 1024 settlement is not a verdict for a watched lot', () => {
		const retiredSettlement = event({
			kind: 1024,
			tags: [
				['a', `30408:${SELLER}:lot-1`],
				['auction', 'lot-1'],
			],
			content: JSON.stringify({ outcome: 'winner' }),
		})

		expect(arenaVerdictKey(retiredSettlement, [{ coordinate: COORDINATE, d: 'lot-1' }])).toBe('')
	})
})

// ---------------------------------------------------------------------------
// The arena series: the equivalent path
// ---------------------------------------------------------------------------

describe('arena creates', () => {
	test('a 1440 create keys the lot by its 1440 coordinate', () => {
		expect(arenaCreateIdentity(create())).toEqual({ d: 'lot-1', coordinate: COORDINATE, supersedes: '' })
		expect(arenaNotificationKey(create())).toBe(COORDINATE)
	})

	test('a d / content.auction_id disagreement is refused, never reconciled', () => {
		const mismatched = event({
			kind: 1440,
			tags: [['d', 'lot-1']],
			content: JSON.stringify({ auction_id: 'lot-2' }),
		})

		expect(arenaCreateIdentity(mismatched)).toBeNull()
		expect(arenaNotificationKey(mismatched)).toBe('')
	})

	test('the root create announces the phase window from created_at + durationSec', () => {
		expect(arenaPhaseWindow(create())).toEqual({ startAt: 1_700_000_000, cutoffAt: 1_700_003_600 })
	})

	test('a create with no duration states no cutoff', () => {
		const openEnded = create({ content: JSON.stringify({ auction_id: 'lot-1' }) })
		expect(arenaPhaseWindow(openEnded)).toEqual({ startAt: 1_700_000_000, cutoffAt: null })
	})

	test('a superseding version does not re-announce a start', () => {
		const update = create({
			tags: [
				['d', 'lot-1'],
				['e', 'root-event-id'],
			],
			created_at: 1_700_000_900,
		})

		// still the same lot for routing…
		expect(arenaNotificationKey(update)).toBe(COORDINATE)
		// …but never a phase transition
		expect(arenaPhaseWindow(update)).toBeNull()
	})
})

describe('arena bids', () => {
	test('a 1441 bid binds to its coordinate, root and delta', () => {
		expect(arenaBidBinding(bid(BIDDER, 5_000))).toEqual({
			coordinate: COORDINATE,
			rootEventId: 'root-event-id',
			auctionId: 'lot-1',
			amount: 5_000,
		})
	})

	test('a non-arena `a` tag is not treated as a coordinate', () => {
		const foreign = event({
			kind: 1441,
			tags: [['a', `30408:${SELLER}:lot-1`]],
			content: JSON.stringify({ amount: 1 }),
		})

		expect(arenaBidBinding(foreign)?.coordinate).toBe('')
	})

	test('an unreadable amount binds the bid with no money', () => {
		const noAmount = event({ kind: 1441, tags: [['a', COORDINATE]], content: JSON.stringify({ auction_id: 'lot-1' }) })
		expect(arenaBidBinding(noAmount)?.amount).toBeNull()
	})

	test('positions are summed from deltas, per lot and per bidder', () => {
		const positionBid = (bidder: string, amount: number | null): ArenaPositionBid => ({
			bidder,
			coordinate: COORDINATE,
			rootEventId: 'root-event-id',
			auctionId: 'lot-1',
			amount,
		})
		const bids: ArenaPositionBid[] = [
			positionBid(BIDDER, 5_000),
			positionBid(BIDDER, 2_500),
			positionBid(OTHER_BIDDER, 9_000),
			// an unreadable amount contributes no position
			positionBid(OTHER_BIDDER, null),
			// a bid bound to no lot is not counted anywhere
			{ bidder: OTHER_BIDDER, coordinate: '', rootEventId: '', auctionId: '', amount: 1_000 },
		]

		expect(arenaBidPositions(bids)).toEqual({
			[COORDINATE]: { [BIDDER]: 7_500, [OTHER_BIDDER]: 9_000 },
		})
	})
})

describe('arena verdicts', () => {
	const watched = [{ coordinate: COORDINATE, d: 'lot-1' }]

	test('a verdict naming the watched coordinate binds to the watched lot', () => {
		expect(arenaVerdictKey(verdict(COORDINATE), watched)).toBe(COORDINATE)
	})

	test('a verdict naming only the d binds when exactly one watched lot carries it', () => {
		expect(arenaVerdictKey(verdict('lot-1'), watched)).toBe(COORDINATE)
	})

	test('an ambiguous d binds to nothing', () => {
		const twoLots = [watched[0], { coordinate: `1440:${OTHER_BIDDER}:lot-1`, d: 'lot-1' }]
		expect(arenaVerdictKey(verdict('lot-1'), twoLots)).toBe('')
	})

	test('a verdict for a lot the user does not watch binds to nothing', () => {
		expect(arenaVerdictKey(verdict(`1440:${SELLER}:other-lot`), watched)).toBe('')
	})

	test('a verdict with no auction id at all binds to nothing', () => {
		const anonymous = event({ kind: 1445, tags: [], content: JSON.stringify({ outcome: 'winner' }) })
		expect(arenaVerdictKey(anonymous, watched)).toBe('')
	})
})

describe('arena committed ends — the anti-snipe extension', () => {
	const watched = [{ coordinate: COORDINATE, d: 'lot-1' }]

	const lotState = (
		over: { auction?: string; schema?: string; endTime?: unknown; extensions?: unknown; kind?: number } = {},
	): ArenaEventLike =>
		event({
			kind: over.kind ?? 1449,
			pubkey: 'e'.repeat(64),
			tags: [['auction', over.auction ?? COORDINATE]],
			content: JSON.stringify({
				schema: over.schema ?? 'arena.lot.v1',
				auction_id: over.auction ?? COORDINATE,
				end_time: over.endTime === undefined ? 1_700_003_000 : over.endTime,
				original_end_time: 1_700_002_000,
				extensions: over.extensions === undefined ? 1 : over.extensions,
			}),
		})

	test('a lot.v1 committed end binds to the watched lot with its end and its per-bid ordinal', () => {
		expect(arenaLotStateBinding(lotState(), watched)).toEqual({ coordinate: COORDINATE, endTime: 1_700_003_000, extensionOrdinal: 1 })
	})

	test('a bare d binds when exactly one watched lot carries it, and never when it is ambiguous', () => {
		expect(arenaLotStateBinding(lotState({ auction: 'lot-1' }), watched)?.coordinate).toBe(COORDINATE)
		const twoLots = [watched[0], { coordinate: `1440:${OTHER_BIDDER}:lot-1`, d: 'lot-1' }]
		expect(arenaLotStateBinding(lotState({ auction: 'lot-1' }), twoLots)).toBeNull()
	})

	test('a bid admission — the same kind, another schema — is never read as an extension', () => {
		expect(arenaLotStateBinding(lotState({ schema: 'arena.bidadmit.v1' }), watched)).toBeNull()
		expect(arenaLotStateBinding(lotState({ schema: 'arena.createadmit.v1' }), watched)).toBeNull()
	})

	test('an event with no readable end_time states no committed end', () => {
		expect(arenaLotStateBinding(lotState({ endTime: null }), watched)).toBeNull()
		expect(arenaLotStateBinding(lotState({ endTime: 'soon' }), watched)).toBeNull()
	})

	test('a committed end for a lot the user does not watch binds to nothing', () => {
		expect(arenaLotStateBinding(lotState({ auction: `1440:${SELLER}:other-lot` }), watched)).toBeNull()
	})

	test('another kind is never read as a committed end', () => {
		expect(arenaLotStateBinding(verdict(COORDINATE), watched)).toBeNull()
	})

	test('the ordinal is carried verbatim, and is null when the event states none', () => {
		expect(arenaLotStateBinding(lotState({ extensions: 2 }), watched)?.extensionOrdinal).toBe(2)
		expect(arenaLotStateBinding(lotState({ extensions: null }), watched)?.extensionOrdinal).toBeNull()
	})
})

describe('arenaBidderLeads — the current top bidder', () => {
	const positions = { [COORDINATE]: { [BIDDER]: 7_500, [OTHER_BIDDER]: 9_000 } }

	test('the highest summed position leads', () => {
		expect(arenaBidderLeads(positions, COORDINATE, OTHER_BIDDER)).toBe(true)
		expect(arenaBidderLeads(positions, COORDINATE, BIDDER)).toBe(false)
	})

	test('a tie is not a lead, and a bidder with no position never leads', () => {
		expect(arenaBidderLeads({ [COORDINATE]: { [BIDDER]: 100, [OTHER_BIDDER]: 100 } }, COORDINATE, BIDDER)).toBe(false)
		expect(arenaBidderLeads(positions, COORDINATE, 'd'.repeat(64))).toBe(false)
	})

	test('a lot nobody bid on, or one that is not watched, leads to nothing', () => {
		expect(arenaBidderLeads(positions, `1440:${SELLER}:other-lot`, BIDDER)).toBe(false)
		expect(arenaBidderLeads({}, COORDINATE, BIDDER)).toBe(false)
	})
})
