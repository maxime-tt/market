/**
 * platform/web/browse/BrowseIndexHost.category-row.test.tsx — a category row.
 *
 * Two contracts, both about a category row on the home:
 * - its `See all →` browses the row's category **as a keyword** — the term is
 *   the only browse state, so it writes `?q=<category>` (never a tag filter);
 * - its cards are real links to the listing's own product page, exactly like a
 *   result card or a wall tile.
 *
 * `CategoryRow` is stubbed so the `onSeeAll` the host wired is reachable;
 * everything else is stubbed for the same reason as the sibling host tests (the
 * assertion is about the host's wiring, not relays).
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { Store } from '@tanstack/store'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { BrowseProduct, BrowseSearchResult } from './browseProductMap'
import { browseProductHref } from './browseProductMap'
import type { BrowseIndexFeed } from './browseIndexFeed'

const PUBKEY_A = 'a'.repeat(64)

const PRODUCT: BrowseProduct = {
	id: 'ceramic-ball',
	eventId: 'evt-ceramic-ball',
	pubkey: PUBKEY_A,
	title: 'Handcrafted Ceramic Ball',
	price: 21000,
	stock: '76 in stock',
	categories: ['pottery'],
}

const RESULTS: BrowseSearchResult = { products: [PRODUCT], eose: ['wss://local'], pending: [] }
const FEED: BrowseIndexFeed = {
	rows: [{ category: 'Art', items: [PRODUCT] }],
	products: [PRODUCT],
	stats: { products: 1, sellers: 1, postedLast24h: 1, relays: 1 },
	eose: ['wss://local'],
	pending: [],
}

mock.module('@platform/web/browse/browseQuery', () => ({
	useBrowseSearch: () => ({ data: RESULTS, isLoading: false, isError: false }),
	useSampleImage: () => undefined,
}))

mock.module('@platform/web/browse/browseIndexFeed', () => ({
	useBrowseIndexFeed: () => ({ data: FEED, isLoading: false, isError: false }),
	// The wall is out of scope here; the row cards are the surface under test.
	feedStrips: () => [],
}))

mock.module('@platform/web/auth/authStore', () => ({
	useAuth: () => ({ user: null, isAuthenticated: false }),
	authStore: new Store<{ user: { pubkey: string } | null }>({ user: null }),
	getCurrentPubkey: () => null,
	getActiveSignerCapability: () => null,
}))

mock.module('@platform/web/utils/clipboard', () => ({
	copyToClipboard: async () => {},
}))

mock.module('@platform/web/profiles/profileQuery', () => ({
	useProfile: () => ({ data: null }),
	useProfileNames: () => new Map<string, string>(),
	getNormalizedProfileDisplayName: () => null,
	getNormalizedProfilePicture: () => '',
}))

mock.module('@platform/web/products/PriceDisplayHost', () => ({
	usePriceDisplay: () => ({
		price: { isBitcoinCurrency: false, satsValue: null, fiatValue: null },
		isLoading: false,
		selectedCurrency: 'USD',
	}),
	useSelectedPriceLabel: (priceValue?: number) =>
		typeof priceValue === 'number'
			? { label: priceValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), unit: 'USD' }
			: undefined,
}))

mock.module('@platform/web/profiles/userCardHosts', () => ({
	Nip05BadgeHost: () => null,
}))

/** The `onSeeAll` the host wires into each row, by the row's title. */
const seeAll = new Map<string, () => void>()

mock.module('@ui/browse/category-rows', () => ({
	CategoryRows: (props: { children?: ReactNode }) => createElement('div', { 'data-testid': 'stub-category-rows' }, props.children),
	CategoryRow: (props: { title: string; onSeeAll?: () => void; children?: ReactNode }) => {
		seeAll.set(props.title, () => props.onSeeAll?.())
		return createElement('div', { 'data-testid': `stub-category-row-${props.title}` }, props.children)
	},
}))

import { BrowseIndexHost } from './BrowseIndexHost'

function renderHome(onNavigate: (state: { q: string }) => void = () => {}) {
	return renderToStaticMarkup(createElement(BrowseIndexHost, { q: '', onNavigate, onWhyPlebeian: () => {} }))
}

beforeEach(() => {
	seeAll.clear()
})

describe('BrowseIndexHost category row', () => {
	test('See all → browses the row’s category as a keyword — the term, not a tag filter', () => {
		const navigated: Array<{ q: string }> = []
		renderHome((state) => navigated.push(state))

		const onSeeAll = seeAll.get('Art')
		expect(onSeeAll).toBeFunction()
		onSeeAll?.()

		expect(navigated).toEqual([{ q: 'Art' }])
	})

	test('a row card is a real link to the listing’s own product page', () => {
		const markup = renderHome()

		expect(markup).toContain('data-testid="widget-product-card-ceramic-ball"')
		const expected = browseProductHref(PRODUCT)
		expect(expected).toMatch(/^\/products\/pottery\/handcrafted-ceramic-ball-[0-9a-z]{8}$/)
		expect(markup).toContain(`href="${expected}"`)
		expect(markup).not.toContain('?p=')
	})
})
