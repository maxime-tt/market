/**
 * `ArenaAuctionsListHost.index.test.tsx` — the `/auctions` grid with the **lots
 * index** as its source.
 *
 * The host's contract is the `indexCards` prop: **present** (including `null`,
 * the index still reading) selects the index and the host orders/filters those
 * cards; **absent** keeps the relay read, which the sibling
 * `ArenaAuctionsListHost.test.tsx` pins. So this file renders the index path with
 * literal cards — no relay, no query — and checks that the cards, the order, the
 * hide-ended filter and the list's own sentences all come from the index rather
 * than from relay-flavoured wording.
 */
import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ArenaAuctionCardModel } from '@sdk/commerce/auctions/arena'
import { ArenaAuctionsListHost, orderArenaCards, selectArenaIndexCards, type ArenaListSort } from './ArenaAuctionsListHost'

const SELLER = 'seller-alice'
const NOW = 1_700_000_000

function card(over: Partial<ArenaAuctionCardModel> = {}): ArenaAuctionCardModel {
	const d = over.d ?? 'lot-1'
	return {
		coordinate: `1440:${SELLER}:${d}`,
		seller: SELLER,
		d,
		title: `Lot ${d}`,
		imageUrl: null,
		startingBid: 1000,
		topBidTotal: null,
		bidCount: 0,
		bidsWithoutAmount: 0,
		endsAt: NOW + 3600,
		endSource: 'committed',
		createDerivedEndsAt: null,
		committedEndHeight: null,
		committedEndOrdinal: null,
		phase: 'open',
		verdict: null,
		verdictCount: 0,
		validatorCount: 0,
		divergent: false,
		relayCount: 1,
		...over,
	}
}

function renderHost(over: Partial<Parameters<typeof ArenaAuctionsListHost>[0]> = {}): string {
	return renderToStaticMarkup(
		createElement(ArenaAuctionsListHost, {
			snapshot: null,
			status: 'settled',
			relayHealth: { answered: 0, total: 0 },
			indexCards: [],
			now: NOW,
			sort: 'newest',
			hideEnded: false,
			onSortChange: () => {},
			onToggleHideEnded: () => {},
			onReset: () => {},
			...over,
		}),
	)
}

describe('selectArenaIndexCards / orderArenaCards', () => {
	test('newest keeps the index’s own order — the summary carries no created_at to re-sort by', () => {
		const cards = [card({ d: 'c' }), card({ d: 'a' }), card({ d: 'b' })]
		expect(selectArenaIndexCards(cards, { now: NOW, sort: 'newest', hideEnded: false }).cards.map((c) => c.d)).toEqual(['c', 'a', 'b'])
	})

	test('ending-soon orders by the end, nulls last', () => {
		const cards = [card({ d: 'late', endsAt: NOW + 9000 }), card({ d: 'none', endsAt: null }), card({ d: 'soon', endsAt: NOW + 10 })]
		expect(orderArenaCards(cards, 'ending-soon').map((c) => c.d)).toEqual(['soon', 'late', 'none'])
	})

	test('highest-starting-bid orders by price, nulls last', () => {
		const cards = [card({ d: 'cheap', startingBid: 10 }), card({ d: 'none', startingBid: null }), card({ d: 'dear', startingBid: 900 })]
		expect(orderArenaCards(cards, 'highest-starting-bid').map((c) => c.d)).toEqual(['dear', 'cheap', 'none'])
	})

	test('title-a-z falls back to the `d` for a lot with no title', () => {
		const cards = [card({ d: 'zed', title: null }), card({ d: 'x', title: 'Apple' })]
		expect(orderArenaCards(cards, 'title-a-z').map((c) => c.d)).toEqual(['x', 'zed'])
	})

	test('the phase is recomputed at the current clock, so a lot that crossed its end is hidden', () => {
		const cards = [card({ d: 'open', endsAt: NOW + 5 }), card({ d: 'just-ended', endsAt: NOW - 1 })]
		const kept = selectArenaIndexCards(cards, { now: NOW, sort: 'newest', hideEnded: true })
		expect(kept.cards.map((c) => c.d)).toEqual(['open'])
		expect(kept.total).toBe(2)
	})

	test('an open card past its end reads ended at the new clock', () => {
		// The card was born `open`; a second later the host must not keep saying so.
		const born = card({ d: 'crossing', endsAt: NOW + 1, phase: 'open' })
		expect(selectArenaIndexCards([born], { now: NOW + 2, sort: 'newest', hideEnded: false }).cards[0]?.phase).toBe('ended')
	})
})

describe('ArenaAuctionsListHost with the index as the source', () => {
	test('a card renders with its own lot link, and no relay footnote', () => {
		const markup = renderHost({ indexCards: [card({ d: 'lot-1', title: 'Sealed Charizard' })] })
		expect(markup).toContain('data-slot="arena-auction-card"')
		expect(markup).toContain('href="/auctions/lot-1?seller=seller-alice"')
		expect(markup).toContain('Sealed Charizard')
		// The index is not a relay fan-out: no "N of M relays answered".
		expect(markup).not.toContain('relays answered')
	})

	test('the grid paints from the index frame while the relay read is still loading', () => {
		// The route mounts `useArenaLotRead` unconditionally for the featured panel;
		// a dead public relay stalls its EOSE for ~11s. The grid must not wait for
		// it: with the index answer present and the relay read still `loading`, the
		// cards render and the relay read's own loading sentence never appears.
		const markup = renderHost({ indexCards: [card({ d: 'lot-1', title: 'Sealed Charizard' })], snapshot: null, status: 'loading' })
		expect(markup).toContain('data-slot="arena-auction-card"')
		expect(markup).toContain('Sealed Charizard')
		expect(markup).not.toContain('Reading auctions from relays…')
		expect(markup).not.toContain('Still reading from relays')
	})

	test('the featured panel renders beside the grid instead of gating it', () => {
		// With the index as the source the featured lot is picked from the index
		// cards, but the panel reads the lot from relays (its own `read`); it must
		// paint independently, never hold the grid back to its own EOSE.
		const markup = renderHost({
			indexCards: [card({ d: 'later', endsAt: NOW + 9000 }), card({ d: 'soon', endsAt: NOW + 10 })],
			status: 'loading',
			renderFeatured: (featured) => createElement('span', { 'data-featured': featured.d }),
		})
		expect(markup).toContain('data-featured="soon"')
		expect(markup).toContain('data-slot="arena-auction-card"')
	})

	test('while the index reads, the empty state is the index’s own sentence', () => {
		const markup = renderHost({ indexCards: null, status: 'loading' })
		expect(markup).toContain('Reading auctions from the index…')
		expect(markup).not.toContain('Reading auctions from relays…')
	})

	test('a settled empty index says the index is empty, not that every relay answered', () => {
		const markup = renderHost({ indexCards: [], status: 'settled' })
		expect(markup).toContain('No auctions in the index.')
		expect(markup).not.toContain('Every relay answered')
	})

	test('an index failure says so', () => {
		const markup = renderHost({ indexCards: [], status: 'error' })
		expect(markup).toContain('The auction index could not be read.')
	})

	test('hide-ended can hide every index card, and the empty state blames the filter', () => {
		const markup = renderHost({ indexCards: [card({ d: 'ended', endsAt: NOW - 1 })], hideEnded: true, status: 'settled' })
		expect(markup).toContain('No auctions match the current filter')
		expect(markup).toContain('The index answered and the lots were read')
		expect(markup).not.toContain('Every relay answered')
	})

	test('the index cards honour the sort the reader chose', () => {
		const markup = renderHost({
			indexCards: [card({ d: 'late', endsAt: NOW + 9000 }), card({ d: 'soon', endsAt: NOW + 10 })],
			sort: 'ending-soon' as ArenaListSort,
		})
		expect(markup.indexOf('Lot soon')).toBeLessThan(markup.indexOf('Lot late'))
	})

	test('the featured lot is picked from the index cards', () => {
		const markup = renderHost({
			indexCards: [card({ d: 'later', endsAt: NOW + 9000 }), card({ d: 'soon', endsAt: NOW + 10 })],
			renderFeatured: (featured) => createElement('span', { 'data-featured': featured.d }),
		})
		expect(markup).toContain('data-featured="soon"')
	})

	test('with no indexCards the host keeps the relay read’s own sentences', () => {
		// The prop is absent, so this is the relay path: the loading sentence names
		// relays, which is what tells the two sources apart.
		const markup = renderHost({ indexCards: undefined, status: 'loading' })
		expect(markup).toContain('Reading auctions from relays…')
		expect(markup).not.toContain('Reading auctions from the index…')
	})
})
