/**
 * browse/auction-lots.test.tsx — the auction-lots row.
 *
 * The row reuses the browse-by-category anatomy (`BrowseRowHeader`: title +
 * count + `See all →` + the strong rule) and the same four-across grid, so the
 * assertions are the category row's own, over the auction row's slot names: the
 * count is stated in lots, the `See all →` is the auctions index, and a row with
 * no destination states none.
 */

import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AuctionLotsRow } from './auction-lots'

describe('AuctionLotsRow', () => {
	test('renders the row header: title, lot count, see-all, strong rule', () => {
		const markup = renderToStaticMarkup(
			createElement(AuctionLotsRow, { title: 'Live auctions', count: 12, seeAllHref: '/auctions' }, createElement('div', null, 'card')),
		)
		expect(markup).toContain('data-testid="widget-auction-lots-row"')
		expect(markup).toContain('Live auctions')
		expect(markup).toContain('12 lots')
		expect(markup).toContain('data-testid="widget-auction-row-see-all-Live auctions"')
		expect(markup).toContain('href="/auctions"')
		expect(markup).toContain('See all →')
		expect(markup).toContain('border-border-strong')
	})

	test('renders its cards in the row grid', () => {
		const markup = renderToStaticMarkup(
			createElement(
				AuctionLotsRow,
				{ title: 'Auction lots' },
				createElement('div', { key: 'a' }, 'lot-a'),
				createElement('div', { key: 'b' }, 'lot-b'),
			),
		)
		expect(markup).toContain('data-slot="auction-lots-items"')
		expect(markup).toContain('lot-a')
		expect(markup).toContain('lot-b')
		expect(markup).toContain('lg:grid-cols-4')
	})

	test('renders no count when none is given, rather than a zero', () => {
		const markup = renderToStaticMarkup(createElement(AuctionLotsRow, { title: 'Auctions' }, createElement('div', null, 'card')))
		expect(markup).not.toContain('data-slot="auction-row-count"')
	})

	test('renders no see-all link without a destination', () => {
		const markup = renderToStaticMarkup(createElement(AuctionLotsRow, { title: 'Auction lots' }, createElement('div', null, 'card')))
		expect(markup).not.toContain('See all')
	})
})
