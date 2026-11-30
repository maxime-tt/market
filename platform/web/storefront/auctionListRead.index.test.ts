/**
 * `auctionListRead.index.test.ts` — the storefront auction blocks with the
 * **lots index** as their source.
 *
 * The relay path is pinned by `auctionListRead.test.ts`; this file pins the
 * second source the blocks gained: an index hit becomes the block's plain card
 * model, the three selections (`mine` / `all` / `picked`) run over those items,
 * and the source-agnostic seam (`blockAuctionList`) reaches for the index when
 * it is the source and nothing when no source has answered. No relay, no query:
 * a hit is the service's own summary shape.
 */
import { describe, expect, test } from 'bun:test'
import type { AuctionSummary } from '@platform/web/browse/rabbitholeAuctionsClient'
import {
	auctionHitToListItem,
	auctionHitsToItems,
	auctionTickerStatsFromItems,
	blockAuctionList,
	selectAuctionListItems,
	selectBentoLotsFromItems,
	selectCoverAuctionFromItems,
	type AuctionBlockSource,
} from './auctionListRead'

const SELLER = 'seller-alice'
const NOW = 1_700_000_000

function hit(overrides: Partial<AuctionSummary> = {}): AuctionSummary {
	const d = overrides.coordinate?.split(':').slice(2).join(':') ?? 'lot-1'
	return {
		coordinate: `1440:${SELLER}:${d}`,
		rootEventId: `root-${d}`,
		seller: SELLER,
		title: `Lot ${d}`,
		imageUrl: `https://cdn.test/${d}.png`,
		startingBid: 1000,
		topBidTotal: null,
		bidCount: 0,
		admittedCount: 1,
		createAdmitted: true,
		endsAt: NOW + 9000,
		createDerivedEndsAt: NOW + 3600,
		verdict: null,
		verdictCount: 0,
		updatedAt: NOW - 60,
		version: 1,
		relaysSeen: ['wss://relay.test'],
		...overrides,
	}
}

function source(indexHits: AuctionSummary[] | null): AuctionBlockSource {
	return { indexHits, snapshot: null, status: indexHits === null ? 'loading' : 'settled', relayHealth: { answered: 0, total: 0 } }
}

describe('auctionHitToListItem', () => {
	test('maps the summary fields, with the create-derived end the block model carries', () => {
		expect(auctionHitToListItem(hit(), NOW)).toEqual({
			coordinate: `1440:${SELLER}:lot-1`,
			seller: SELLER,
			d: 'lot-1',
			title: 'Lot lot-1',
			imageUrl: 'https://cdn.test/lot-1.png',
			startingBid: 1000,
			topBidTotal: null,
			bidCount: 0,
			endsAt: NOW + 3600,
			// The index carries no root `created_at`, so no start is invented.
			startsAt: null,
			phase: 'open',
			verdict: null,
		})
	})

	test('an empty title is null and a past end reads ended', () => {
		expect(auctionHitToListItem(hit({ title: '  ' }), NOW)?.title).toBeNull()
		expect(auctionHitToListItem(hit({ createDerivedEndsAt: NOW - 1 }), NOW)?.phase).toBe('ended')
	})

	test('no stated duration is unknown, never ended', () => {
		expect(auctionHitToListItem(hit({ createDerivedEndsAt: null }), NOW)?.phase).toBe('unknown')
	})

	test('a lot whose create the chain has not admitted is not a card', () => {
		expect(auctionHitToListItem(hit({ createAdmitted: false }), NOW)).toBeNull()
	})
})

describe('auctionHitsToItems', () => {
	test('keeps the index order and drops unadmitted hits', () => {
		const items = auctionHitsToItems([hit({ coordinate: `1440:${SELLER}:a` }), hit({ coordinate: `1440:${SELLER}:b`, createAdmitted: false })], NOW)
		expect(items.map((item) => item.d)).toEqual(['a'])
	})
})

describe('selectAuctionListItems', () => {
	const OTHER = 'seller-bob'
	const items = auctionHitsToItems(
		[
			hit({ coordinate: `1440:${SELLER}:open`, createDerivedEndsAt: NOW + 10 }),
			hit({ coordinate: `1440:${OTHER}:bob`, seller: OTHER, createDerivedEndsAt: NOW + 500 }),
			hit({ coordinate: `1440:${SELLER}:ended`, createDerivedEndsAt: NOW - 10 }),
		],
		NOW,
	)

	test('mine keeps only the seller’s lots, in the read’s order', () => {
		const selected = selectAuctionListItems(items, { source: 'mine', seller: SELLER, coordinates: [], limit: 10, now: NOW })
		expect(selected.items.map((item) => item.d)).toEqual(['open', 'ended'])
	})

	test('all leads with the live lots, soonest-ending first, then the rest', () => {
		const selected = selectAuctionListItems(items, { source: 'all', seller: '', coordinates: [], limit: 10, now: NOW, sort: 'ending' })
		expect(selected.items.map((item) => item.d)).toEqual(['open', 'bob', 'ended'])
	})

	test('picked keeps the curator’s order and reports what was not found', () => {
		const selected = selectAuctionListItems(items, {
			source: 'picked',
			seller: '',
			coordinates: [`1440:${SELLER}:ended`, `1440:${SELLER}:missing`],
			limit: 10,
			now: NOW,
		})
		expect(selected.items.map((item) => item.d)).toEqual(['ended'])
		expect(selected.missing).toEqual([`1440:${SELLER}:missing`])
	})
})

describe('selectCoverAuctionFromItems', () => {
	const items = auctionHitsToItems([hit({ coordinate: `1440:${SELLER}:quiet` }), hit({ coordinate: `1440:${SELLER}:busy`, bidCount: 5 })], NOW)

	test('auto picks the live lot with the most bids, and states no description the index cannot carry', () => {
		const cover = selectCoverAuctionFromItems(items, { source: 'auto', coordinates: [], now: NOW })
		expect(cover?.item.d).toBe('busy')
		expect(cover?.description).toBeNull()
	})

	test('picked resolves exactly the named coordinate', () => {
		expect(selectCoverAuctionFromItems(items, { source: 'picked', coordinates: [`1440:${SELLER}:quiet`], now: NOW })?.item.d).toBe('quiet')
		expect(selectCoverAuctionFromItems(items, { source: 'picked', coordinates: [`1440:${SELLER}:nope`], now: NOW })).toBeNull()
	})
})

describe('auctionTickerStatsFromItems', () => {
	test('counts the live lots, names the next to close, and states no bids-today it cannot know', () => {
		const items = auctionHitsToItems(
			[
				hit({ coordinate: `1440:${SELLER}:later`, createDerivedEndsAt: NOW + 900, topBidTotal: 400 }),
				hit({ coordinate: `1440:${SELLER}:sooner`, createDerivedEndsAt: NOW + 10, topBidTotal: 900 }),
				hit({ coordinate: `1440:${SELLER}:ended`, createDerivedEndsAt: NOW - 1 }),
			],
			NOW,
		)
		const stats = auctionTickerStatsFromItems(items, NOW)
		expect(stats.live).toBe(2)
		expect(stats.closingNext?.d).toBe('sooner')
		expect(stats.topBid).toBe(900)
		expect(stats.bidsToday).toBe(0)
	})
})

describe('selectBentoLotsFromItems', () => {
	test('auto leads with the live lots that have a picture, capped at four', () => {
		const items = auctionHitsToItems(
			[
				hit({ coordinate: `1440:${SELLER}:a` }),
				hit({ coordinate: `1440:${SELLER}:b` }),
				hit({ coordinate: `1440:${SELLER}:c` }),
				hit({ coordinate: `1440:${SELLER}:d` }),
				hit({ coordinate: `1440:${SELLER}:e` }),
				hit({ coordinate: `1440:${SELLER}:no-image`, imageUrl: null }),
			],
			NOW,
		)
		const lots = selectBentoLotsFromItems(items, { source: 'auto', coordinates: [], now: NOW })
		expect(lots).toHaveLength(4)
		expect(lots.map((item) => item.d)).not.toContain('no-image')
	})

	test('picked keeps the editor’s order', () => {
		const items = auctionHitsToItems([hit({ coordinate: `1440:${SELLER}:a` }), hit({ coordinate: `1440:${SELLER}:b` })], NOW)
		const lots = selectBentoLotsFromItems(items, { source: 'picked', coordinates: [`1440:${SELLER}:b`, `1440:${SELLER}:a`], now: NOW })
		expect(lots.map((item) => item.d)).toEqual(['b', 'a'])
	})
})

describe('blockAuctionList source switch', () => {
	const selection = { source: 'all', seller: '', coordinates: [], limit: 10, now: NOW } as const

	test('reads the index when it is the source', () => {
		const selected = blockAuctionList(source([hit({ coordinate: `1440:${SELLER}:a` })]), selection)
		expect(selected.items.map((item) => item.d)).toEqual(['a'])
	})

	test('nothing has answered yet: no items, and a picked read still names what it asked for', () => {
		const waiting = source(null)
		expect(blockAuctionList(waiting, selection).items).toEqual([])
		expect(blockAuctionList(waiting, { ...selection, source: 'picked', coordinates: [`1440:${SELLER}:a`] }).missing).toEqual([`1440:${SELLER}:a`])
	})
})
