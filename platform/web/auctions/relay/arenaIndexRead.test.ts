/**
 * `arenaIndexRead.test.ts` — the lots index → arena card projection.
 *
 * No network and no relay: a hit is the service's own summary frame shape, and
 * every assertion is about what the projection may state from it. The point
 * under test is the honesty rule the module documents — the card carries only
 * the fields the index carries, the phase is computed from the end and the
 * clock, and a coordinate the chain has not admitted is not a card at all.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { configureAuctionSearch, resetAuctionSearchConfig } from '@platform/web/browse/auctionSearchQuery'
import type { AuctionSummary } from '@platform/web/browse/rabbitholeAuctionsClient'
import {
	auctionHitD,
	auctionHitToCard,
	auctionHitsToCards,
	featuredCardsFromIndex,
	indexCardPhase,
	isAuctionIndexEnabled,
} from './arenaIndexRead'

const SELLER = 'seller-alice'
const COORDINATE = `1440:${SELLER}:lot-1`
const NOW = 1_700_000_000

/** One lot as the index states it — the service's own summary frame fields. */
function hit(overrides: Partial<AuctionSummary> = {}): AuctionSummary {
	return {
		coordinate: COORDINATE,
		rootEventId: 'root-1',
		seller: SELLER,
		title: 'Sealed Charizard',
		imageUrl: 'https://cdn.test/lot-1.png',
		startingBid: 1000,
		topBidTotal: 2500,
		bidCount: 3,
		admittedCount: 2,
		createAdmitted: true,
		endsAt: NOW + 3600,
		createDerivedEndsAt: NOW + 1800,
		verdict: null,
		verdictCount: 0,
		updatedAt: NOW - 60,
		version: 4,
		relaysSeen: ['wss://relay.test', 'wss://relay.two'],
		...overrides,
	}
}

afterEach(() => {
	resetAuctionSearchConfig()
})

describe('the provider gate', () => {
	test('defaults off: the index is not the source until a host selects it', () => {
		expect(isAuctionIndexEnabled()).toBe(false)
	})

	test('is on exactly when the provider is `rabbithole`', () => {
		configureAuctionSearch({ provider: 'rabbithole' })
		expect(isAuctionIndexEnabled()).toBe(true)
		configureAuctionSearch({ provider: 'local' })
		expect(isAuctionIndexEnabled()).toBe(false)
	})
})

describe('indexCardPhase', () => {
	test('a null end is unknown, never ended', () => {
		expect(indexCardPhase(null, NOW)).toBe('unknown')
	})

	test('before the end is open, at and after it is ended', () => {
		expect(indexCardPhase(NOW + 1, NOW)).toBe('open')
		expect(indexCardPhase(NOW, NOW)).toBe('ended')
		expect(indexCardPhase(NOW - 1, NOW)).toBe('ended')
	})
})

describe('auctionHitD', () => {
	test('strips the coordinate prefix against the hit’s own seller', () => {
		expect(auctionHitD(hit())).toBe('lot-1')
		expect(auctionHitD(hit({ coordinate: `1440:${SELLER}:my lot` }))).toBe('my lot')
	})

	test('a coordinate without the expected prefix still yields a `d` from its tail', () => {
		expect(auctionHitD(hit({ coordinate: '1440:other:lot-9' }))).toBe('lot-9')
	})
})

describe('auctionHitToCard', () => {
	test('maps the summary fields the card carries, and states none the index does not', () => {
		const card = auctionHitToCard(hit(), NOW)
		expect(card).not.toBeNull()
		expect(card).toMatchObject({
			coordinate: COORDINATE,
			seller: SELLER,
			d: 'lot-1',
			title: 'Sealed Charizard',
			imageUrl: 'https://cdn.test/lot-1.png',
			startingBid: 1000,
			topBidTotal: 2500,
			bidCount: 3,
			endsAt: NOW + 3600,
			endSource: 'committed',
			createDerivedEndsAt: NOW + 1800,
			phase: 'open',
			verdict: null,
			verdictCount: 0,
			relayCount: 2,
			// Fields the index does not carry are stated as their empty value, never
			// as a claim: no unreadable-amount count, no validator keys, no divergence.
			bidsWithoutAmount: 0,
			validatorCount: 0,
			divergent: false,
			committedEndHeight: null,
			committedEndOrdinal: null,
		})
	})

	test('an empty title is null, so the card falls back to its `d`', () => {
		expect(auctionHitToCard(hit({ title: '   ' }), NOW)?.title).toBeNull()
		expect(auctionHitToCard(hit({ title: '' }), NOW)?.title).toBeNull()
	})

	test('a null top bid stays null — no bids is not a zero bid', () => {
		expect(auctionHitToCard(hit({ topBidTotal: null, bidCount: 0 }), NOW)?.topBidTotal).toBeNull()
	})

	test('with no committed end the countdown uses the create-derived end and says so', () => {
		const card = auctionHitToCard(hit({ endsAt: null }), NOW)
		expect(card?.endsAt).toBe(NOW + 1800)
		expect(card?.endSource).toBe('create-derived')
	})

	test('with neither end the phase is unknown and the source says so', () => {
		const card = auctionHitToCard(hit({ endsAt: null, createDerivedEndsAt: null }), NOW)
		expect(card?.endsAt).toBeNull()
		expect(card?.endSource).toBe('unknown')
		expect(card?.phase).toBe('unknown')
	})

	test('a committed end in the past reads ended', () => {
		expect(auctionHitToCard(hit({ endsAt: NOW - 10 }), NOW)?.phase).toBe('ended')
	})

	test('a create-admitted lot renders even with no admitted bid — open lots have none', () => {
		const card = auctionHitToCard(hit({ createAdmitted: true, admittedCount: 0 }), NOW)
		expect(card).not.toBeNull()
		expect(card?.coordinate).toBe(COORDINATE)
		expect(card?.bidCount).toBe(3)
	})

	test('a lot whose create the chain has not admitted is not a card', () => {
		expect(auctionHitToCard(hit({ createAdmitted: false }), NOW)).toBeNull()
	})
})

describe('auctionHitsToCards', () => {
	test('keeps the index order and drops unadmitted hits', () => {
		const cards = auctionHitsToCards(
			[
				hit({ coordinate: `1440:${SELLER}:a`, createAdmitted: true }),
				hit({ coordinate: `1440:${SELLER}:b`, createAdmitted: false }),
				hit({ coordinate: `1440:${SELLER}:c`, createAdmitted: true }),
			],
			NOW,
		)
		expect(cards.map((card) => card.d)).toEqual(['a', 'c'])
	})
})

describe('featuredCardsFromIndex', () => {
	test('nothing is resolved while the index is still reading', () => {
		expect(featuredCardsFromIndex([COORDINATE], null, NOW)).toEqual([])
	})

	test('resolves the curated coordinates in the curator’s order, skipping what the index did not return', () => {
		const cards = featuredCardsFromIndex(
			[`1440:${SELLER}:b`, `1440:${SELLER}:a`, `1440:${SELLER}:missing`],
			[hit({ coordinate: `1440:${SELLER}:a` }), hit({ coordinate: `1440:${SELLER}:b` })],
			NOW,
		)
		expect(cards.map((card) => card.d)).toEqual(['b', 'a'])
	})

	test('a curated lot the index holds without a create-admission is not shown', () => {
		expect(featuredCardsFromIndex([COORDINATE], [hit({ createAdmitted: false })], NOW)).toEqual([])
	})
})
