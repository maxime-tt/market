/**
 * platform/web/browse/BrowseIndexHost.test.tsx — the host's wiring.
 *
 * The questions this host answers: do its product surfaces link to the real
 * product page, does the loading state share the results grid (no layout shift),
 * and do the home/feed, facets, relay indicator and empty states derive from the
 * reads the host was handed? The reads are stubbed so the assertion is about the
 * host's wiring, not the relay.
 *
 * `mock.module` is consulted at import time, so the read hosts, auth and the
 * clipboard host are stubbed BEFORE `./BrowseIndexHost` is imported (per-file
 * under `bun test --isolate`, which the gate battery uses).
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { BrowseFacet, BrowseProduct, BrowseSearchResult } from './browseProductMap'
import { browseProductHref } from './browseProductMap'
import type { BrowseIndexFeed } from './browseIndexFeed'

const PUBKEY_A = 'a'.repeat(64)
const PUBKEY_B = 'b'.repeat(64)

let searchData: BrowseSearchResult | null = null
let searchLoading = false
let searchError = false
/** The still-running read's snapshot: the products delivered so far (null once nothing has arrived). */
let searchProgress: {
	products: BrowseProduct[]
	eventsDelivered: number
	relaysAnswered: string[]
	relaysSeen: string[]
	complete: false
} | null = null
let facetsData: BrowseFacet[] | null = null
let facetsEnabled = false
let facetsQueryArg = ''

mock.module('@platform/web/browse/browseQuery', () => ({
	useBrowseSearch: () => ({ data: searchData, isLoading: searchLoading, isError: searchError, progress: searchProgress }),
	// The facet probe is a read of its own; stubbed here so the host's pill
	// derivation is what the test asserts, not the provider round trip. It also
	// records whether the host asked for it, and with what.
	useBrowseFacets: (query: string, enabled: boolean) => {
		facetsEnabled = enabled
		facetsQueryArg = query
		return { data: facetsData, isLoading: false, isError: false }
	},
}))

// The seller-identity seam and the price-display path are reads too; stubbed so
// the host renders the props-only card without a QueryClient or NDK behind it.
let profileName: string | null = null
let profilePicture = ''

mock.module('@platform/web/profiles/profileQuery', () => ({
	useProfile: () => ({ data: profileName || profilePicture ? { profile: { display_name: profileName, picture: profilePicture } } : null }),
	// The wall's batched seller-name read: one name per author, as the real hook
	// returns it, so the strip's seller is a name rather than a pubkey prefix.
	useProfileNames: (pubkeys: readonly string[]) => new Map(pubkeys.map((pubkey) => [pubkey, `seller-${pubkey.slice(0, 4)}`])),
	getNormalizedProfileDisplayName: (profile: { display_name?: string | null } | null | undefined) => profile?.display_name ?? null,
	getNormalizedProfilePicture: (profile: { picture?: string } | null | undefined) => profile?.picture ?? '',
}))

mock.module('@platform/web/products/PriceDisplayHost', () => ({
	usePriceDisplay: () => ({
		price: { isBitcoinCurrency: false, satsValue: null, fiatValue: null },
		isLoading: false,
		selectedCurrency: 'USD',
	}),
}))

// The idle index feed is a read of its own; it is stubbed here for the same
// reason the search read is — this test is about the host's wiring, and the
// feed's own grouping/counting is covered by `browseIndexFeed.test.ts`.
let feedData: BrowseIndexFeed | null = null
let feedLoading = false
let feedError = false

mock.module('@platform/web/browse/browseIndexFeed', () => ({
	useBrowseIndexFeed: () => ({ data: feedData, isLoading: feedLoading, isError: feedError }),
	// The strips the host renders are the shape under test: the same fields the
	// real helper carries, including the seller-name resolver and the canonical
	// product link the real default builds.
	feedStrips: (
		products: readonly BrowseProduct[],
		limit: number,
		sellerNameFor?: (pubkey: string) => string | undefined,
		hrefFor?: (product: BrowseProduct) => string,
	) =>
		products.slice(0, limit).map((product) => ({
			id: product.id,
			title: product.title,
			seller: sellerNameFor?.(product.pubkey) ?? product.pubkey.slice(0, 8),
			sellerHref: `/profile/${product.pubkey}`,
			href: hrefFor ? hrefFor(product) : browseProductHref(product),
			image: product.image,
			price: product.price,
			priceCurrency: product.currency,
			material: 'm1',
			symbolId: 'p-bowl',
		})),
}))

mock.module('@platform/web/auth/authStore', () => ({
	useAuth: () => ({ user: null, isAuthenticated: false }),
}))

mock.module('@platform/web/utils/clipboard', () => ({
	copyToClipboard: async () => {},
}))

import { BrowseIndexHost } from './BrowseIndexHost'

/**
 * A search hit as the RabbitHole client records it: the product plus the relays
 * the listing was seen on (`hits[].relays_seen`). Typed here as an intersection
 * so the literal is checked whatever `BrowseProduct` gains.
 */
type BrowseProductWithRelays = BrowseProduct & { relays?: string[] }

const CERAMIC_BALL: BrowseProductWithRelays = {
	id: 'ceramic-ball',
	eventId: 'evt-ceramic-ball',
	pubkey: PUBKEY_A,
	title: 'Handcrafted Ceramic Ball',
	price: 21000,
	stock: '76 in stock',
	categories: ['pottery'],
	relays: ['wss://rabbithole-a', 'wss://rabbithole-b'],
}

const POUR_OVER: BrowseProductWithRelays = {
	id: 'pour-over',
	eventId: 'evt-pour-over',
	pubkey: PUBKEY_B,
	title: 'Ceramic Pour-Over Set',
	price: 34500,
	stock: '12 left',
	categories: ['pottery'],
}

const RESULTS: BrowseSearchResult = {
	products: [CERAMIC_BALL, POUR_OVER],
	eose: ['wss://local'],
	pending: [],
}

function renderHost(options: { q?: string } = {}) {
	return renderToStaticMarkup(
		createElement(BrowseIndexHost, {
			q: options.q ?? 'ceramic',
			onNavigate: () => {},
			onWhyPlebeian: () => {},
		}),
	)
}

beforeEach(() => {
	searchData = RESULTS
	searchLoading = false
	searchError = false
	searchProgress = null
	facetsData = null
	facetsEnabled = false
	facetsQueryArg = ''
	feedData = null
	feedLoading = false
	feedError = false
	profileName = null
	profilePicture = ''
})

describe('BrowseIndexHost product links', () => {
	/**
	 * The acceptance contract: a result card links to the listing's own product
	 * page (`/products/<category-slug>/<title-slug>-<code>`), never to the old
	 * `/?p=` state. This fails loudly if the card still points at `?p=`.
	 */
	test('a result card links to the listing’s canonical product path', () => {
		const markup = renderHost({ q: 'ceramic' })

		const expected = browseProductHref(CERAMIC_BALL)
		expect(expected).toMatch(/^\/products\/pottery\/handcrafted-ceramic-ball-[0-9a-z]{8}$/)

		const anchor = markup.slice(markup.indexOf('data-testid="widget-product-card-title-ceramic-ball"'))
		expect(anchor).toContain(`href="${expected}"`)
		// The old deep link is gone from every surface.
		expect(markup).not.toContain('?p=')
	})

	test('renders the plain results grid, with no product pane beside it', () => {
		const markup = renderHost({ q: 'ceramic' })

		expect(markup).toContain('data-testid="widget-product-card-ceramic-ball"')
		expect(markup).toContain('data-testid="widget-product-card-pour-over"')
		expect(markup).not.toContain('product-detail')
	})
})

describe('BrowseIndexHost results grid', () => {
	/** The results grid's opening tag, where the track sizing lives. */
	const gridTag = (markup: string) => {
		const at = markup.indexOf('data-slot="results-grid"')
		expect(at).toBeGreaterThan(-1)
		return markup.slice(markup.lastIndexOf('<', at), markup.indexOf('>', at) + 1)
	}

	test('sizes its tracks and caps the card at the frame width', () => {
		const grid = gridTag(renderHost({ q: 'ceramic' }))

		expect(grid).toContain('grid-template-columns:repeat(auto-fit, minmax(0, 320px))')
		expect(grid).toContain('justify-content:center')
		expect(grid).not.toContain('grid-cols-3')
	})

	test('holds the skeleton placeholders in the SAME grid element, so nothing shifts when cards arrive', () => {
		searchData = null
		searchLoading = true

		const loading = renderHost({ q: 'ceramic' })
		expect(loading).toContain('data-slot="results-grid"')
		expect(loading).toContain('data-slot="skeleton-card"')
		// The skeleton is INSIDE the results grid element, not beside it.
		expect(loading.indexOf('data-slot="skeleton-card"')).toBeGreaterThan(loading.indexOf('data-slot="results-grid"'))

		// …and it is the very same grid element the settled cards land in.
		searchData = RESULTS
		searchLoading = false
		expect(gridTag(renderHost({ q: 'ceramic' }))).toBe(gridTag(loading))
	})
})

describe('BrowseIndexHost idle index', () => {
	const FEED: BrowseIndexFeed = {
		rows: [
			{ category: 'Bitcoin', items: [RESULTS.products[0]] },
			{ category: 'Art', items: [RESULTS.products[1]] },
		],
		products: RESULTS.products,
		stats: { products: 2, sellers: 2, postedLast24h: 1, relays: 1 },
		eose: ['wss://local'],
		pending: [],
	}

	test('renders the hero stats, the wall strips and the category rows from the feed', () => {
		feedData = FEED

		const markup = renderHost({ q: '' })

		// hero: measured facts, scoped wording
		expect(markup).toContain('2 items loaded from 2 sellers')
		expect(markup).toContain('1 posted in the last 24 hours')
		expect(markup).toContain('1 relay queried')

		// the category section and its rows
		expect(markup).toContain('data-testid="widget-category-rows"')
		expect(markup).toContain('data-testid="widget-category-row-Bitcoin"')
		expect(markup).toContain('data-testid="widget-category-row-Art"')
		expect(markup).toContain('data-testid="widget-category-row-see-all-Bitcoin"')

		// the row cards are the frame's row presentation: no top rule
		const cardStart = markup.indexOf('data-testid="widget-product-card-ceramic-ball"')
		const cardMarkup = markup.slice(cardStart, cardStart + 700)
		expect(cardMarkup).toContain('pt-4')
		expect(cardMarkup).not.toContain('border-t border-border-strong')

		// the wall strips are the feed's own listings
		expect(markup).toContain('Handcrafted Ceramic Ball')
	})

	test('the wall tiles state the seller’s name, not a pubkey prefix', () => {
		feedData = FEED
		const markup = renderHost({ q: '' })

		// The batched profile read resolves each author; the strip carries it.
		const stripStart = markup.indexOf('data-slot="product-strip"')
		const strip = markup.slice(stripStart, markup.indexOf('data-testid="widget-category-rows"'))
		expect(strip).toContain('seller-aaaa')
		expect(strip).toContain('seller-bbbb')
		expect(strip).not.toContain(`>${PUBKEY_A.slice(0, 8)}<`)
	})

	test('product surfaces are real links — the product page and the seller profile', () => {
		feedData = FEED

		const expected = browseProductHref(CERAMIC_BALL)
		const home = renderHost({ q: '' })
		// The wall tile and the row card both link to the listing's own product
		// page, and the seller line links to the profile route.
		expect(home).toContain(`href="${expected}"`)
		expect(home).toContain(`href="/profile/${PUBKEY_A}"`)

		// A results card links to the same product page; hover previews and
		// middle-click follow that real href.
		const results = renderHost({ q: 'ceramic' })
		expect(results).toContain(`href="${expected}"`)
		expect(results).toContain(`href="/profile/${PUBKEY_A}"`)
		expect(results).not.toContain('?p=')
	})

	test('states a category row count as loaded items, never the frame total', () => {
		feedData = FEED
		const markup = renderHost({ q: '' })
		expect(markup).toContain('1 loaded')
		expect(markup).not.toContain('items live from')
	})

	test('shows no hero numbers before the feed has loaded', () => {
		feedData = null
		const markup = renderHost({ q: '' })
		expect(markup).toContain('data-testid="widget-browse-idle-motd"')
		// The regression guard: with no read, no number renders. This is the
		// slot the fabricated "3,418 items … 38 relays" copy occupied. Only the
		// band's rendered text is checked — its class attributes carry px values.
		const attr = markup.indexOf('data-testid="widget-browse-idle-motd"')
		const motd = markup
			.slice(markup.lastIndexOf('<', attr), markup.indexOf('data-testid="widget-browse-idle-ctas"'))
			.replace(/<[^>]*>/g, '')
		expect(motd).not.toMatch(/\d/)
	})

	test('reports a failed category read instead of an empty section', () => {
		feedData = null
		feedError = true
		const markup = renderHost({ q: '' })
		expect(markup).toContain('data-testid="widget-category-rows-error"')
	})

	test('shows the category placeholder row while the feed streams', () => {
		feedData = null
		feedLoading = true
		const markup = renderHost({ q: '' })
		expect(markup).toContain('data-slot="skeleton-card"')
	})
})

// ---------------------------------------------------------------------------
// Facet pills — the server's own counts, stable across filter selection
// ---------------------------------------------------------------------------

const SUGGESTED: BrowseFacet[] = [
	{ field: 'category_tags', value: 'pottery', count: 120, coverage: 0.3, filter: 'category_tags = "pottery"' },
	{ field: 'category_tags', value: 'ceramics', count: 94, filter: 'category_tags = "ceramics"' },
	{ field: 'currency', value: 'USD', count: 61, filter: 'currency = "USD"' },
]

describe('BrowseIndexHost facet pills', () => {
	test("renders the probe's market counts, not a count of the loaded window", () => {
		facetsData = SUGGESTED
		const markup = renderHost()

		// Two products loaded, but the pill states the market count (120).
		expect(markup).toContain('data-testid="widget-tag-badge-pottery"')
		expect(markup).toContain('120')
		expect(markup).toContain('data-testid="widget-tag-badge-USD"')
		expect(markup).toContain('61')
	})

	test('asks the unfiltered probe for the pills on a results state', () => {
		facetsData = SUGGESTED
		renderHost({ q: 'ceramic' })
		expect(facetsEnabled).toBe(true)
		expect(facetsQueryArg).toBe('ceramic')

		// No term: the idle index, not a results state — no probe.
		renderHost({ q: '' })
		expect(facetsEnabled).toBe(false)
	})

	test('keeps the pill list on the unfiltered probe while a filter is selected', () => {
		// A filtered search answers with its own, rotated facet list — the host
		// must not use it for the pills.
		searchData = {
			...RESULTS,
			suggested: [{ field: 'category_tags', value: 'rotated-away', count: 3 }],
		}
		facetsData = SUGGESTED

		const markup = renderHost({ q: 'pottery' })

		expect(markup).toContain('data-testid="widget-tag-badge-pottery"')
		expect(markup).toContain('data-testid="widget-tag-badge-ceramics"')
		// The rotated set never renders.
		expect(markup).not.toContain('widget-tag-badge-rotated-away')
	})

	test('reveals the rest of the list from a real control, capped at six pills', () => {
		const eight: BrowseFacet[] = Array.from({ length: 8 }, (_, i) => ({
			field: 'category_tags',
			value: `cat-${i + 1}`,
			count: 100 - i,
			filter: `category_tags = "cat-${i + 1}"`,
		}))
		facetsData = eight

		const markup = renderHost()

		// Collapsed: the first six pills plus a real button to reveal the rest.
		expect(markup).toContain('data-testid="widget-tag-badge-cat-6"')
		expect(markup).not.toContain('data-testid="widget-tag-badge-cat-7"')
		expect(markup).toContain('data-testid="widget-browse-facets-more"')
		expect(markup).toContain('aria-expanded="false"')
		expect(markup).not.toContain('>more</span>')
	})

	test('shows no pills when the source states no facets', () => {
		facetsData = null
		const markup = renderHost()
		expect(markup).not.toContain('data-slot="browse-facets"')
	})
})

// ---------------------------------------------------------------------------
// Seller identity — the profile seam, with the pubkey fallback
// ---------------------------------------------------------------------------

describe('BrowseIndexHost seller identity', () => {
	test('renders the resolved seller name and picture when the profile resolves', () => {
		profileName = 'Porto Ceramics'
		profilePicture = 'https://example.test/avatar.png'

		const markup = renderHost()
		expect(markup).toContain('Porto Ceramics')
		expect(markup).toContain('src="https://example.test/avatar.png"')
	})

	test('falls back to the pubkey prefix and the tinted disc when no profile resolves', () => {
		const markup = renderHost()
		expect(markup).toContain('aaaaaaaa')
		expect(markup).toContain('data-slot="seller-avatar"')
		expect(markup).toContain('avatar-tint-')
	})
})

// ---------------------------------------------------------------------------
// The listing's own image and price unit reach the card
// ---------------------------------------------------------------------------

describe('BrowseIndexHost listing truth', () => {
	test("renders the listing's image tag as the shot, with art only as the fallback", () => {
		searchData = {
			...RESULTS,
			products: [{ ...RESULTS.products[0], image: 'https://example.test/mug.png' }, RESULTS.products[1]],
		}

		const markup = renderHost()
		expect(markup).toContain('src="https://example.test/mug.png"')
		// The imageless listing keeps the deterministic art tile.
		expect(markup).toContain('widget-product-art-')
	})

	test('renders a fiat listing in its own unit, never as sats', () => {
		searchData = {
			...RESULTS,
			products: [{ ...RESULTS.products[0], price: 53, currency: 'USD', image: undefined }, RESULTS.products[1]],
		}

		const markup = renderHost()
		expect(markup).toContain('53.00')
		expect(markup).toContain('USD')
		expect(markup).not.toContain('53 sats')
	})
})

// ---------------------------------------------------------------------------
// The search field — the host's page field, and only that
// ---------------------------------------------------------------------------

/**
 * The host no longer draws a nav band: the frame's `AppBar` owns the persistent
 * field in every state, which is why typing cannot unmount the focused input
 * when the first character flips the page.
 *
 * What the host still owns is the idle hero's large field — page content, the
 * idle frame's own affordance. These assertions pin that split: no bar, no
 * compact field, one hero field on the idle state and none on results.
 */
describe('BrowseIndexHost search field', () => {
	test('the host draws no nav band of its own in any state', () => {
		for (const state of [{ q: '' }, { q: 'ceramic' }, { q: 'pottery' }]) {
			const markup = renderHost(state)
			expect(markup).not.toContain('data-testid="widget-app-bar"')
			expect(markup).not.toContain('data-slot="search-slot"')
			expect(markup).not.toContain('<nav')
		}
	})

	test('the idle hero gets the large field; a results state renders no field at all', () => {
		const idle = renderHost({ q: '' })
		expect(idle).toContain('data-testid="widget-browse-idle-search"')
		expect(idle).toContain('data-size="hero"')
		expect(idle).toContain('h-[70px]')

		// A search state has no page-level field: the term lives in the bar above
		// the page, which is mounted by the frame, not by this host.
		const results = renderHost({ q: 'ceramic' })
		expect(results).not.toContain('data-testid="widget-browse-idle-search"')
		expect(results).not.toContain('data-size="hero"')
		expect(results).not.toContain('data-testid="widget-search-field"')
	})

	test("the hero placeholder states this index's loaded count, never the frame's market total", () => {
		feedData = { rows: [], products: [], stats: { products: 12 }, eose: [], pending: [] }
		expect(renderHost({ q: '' })).toContain('Search 12 items')

		// No read, no number: the field keeps the plain copy.
		feedData = null
		expect(renderHost({ q: '' })).not.toContain('Search 0 items')
	})
})

// ---------------------------------------------------------------------------
// The relay indicator — present, and honest about what it knows
// ---------------------------------------------------------------------------

describe('BrowseIndexHost relay indicator', () => {
	test('is present while the search is still loading, in its fetching state', () => {
		searchData = null
		searchLoading = true

		const markup = renderHost()
		expect(markup).toContain('data-testid="widget-relay-indicator"')
		expect(markup).toContain('data-state="fetching"')
		// The flash the owner saw: a zero verdict about a query still running.
		expect(markup).not.toContain('0 relays responded')
		expect(markup).not.toContain('0 products')
	})

	test('keeps the relays and the product count once the read settles', () => {
		const markup = renderHost()
		expect(markup).toContain('data-state="settled"')
		expect(markup).toContain('1 relay responded with')
		expect(markup).toContain('2')
		// …and it does not disappear when every relay answered.
		expect(markup).toContain('data-testid="widget-relay-indicator"')
	})
})

// ---------------------------------------------------------------------------
// Streaming results — the read paints as it arrives
// ---------------------------------------------------------------------------

describe('BrowseIndexHost streaming results', () => {
	test('renders the products delivered so far while the read is still running', () => {
		searchData = null
		searchLoading = true
		searchProgress = {
			products: [CERAMIC_BALL],
			eventsDelivered: 1,
			relaysAnswered: ['wss://a'],
			relaysSeen: ['wss://a', 'wss://b'],
			complete: false,
		}

		const markup = renderHost()

		// A card is on screen before the read has resolved.
		expect(markup).toContain('data-testid="widget-product-card-ceramic-ball"')
		// …and the indicator is in flight, with the counts it actually has.
		expect(markup).toContain('data-state="fetching"')
		expect(markup).toContain('1 of 2 relays responded')
		expect(markup).toContain('so far')
		// Never the verdict sentence over a read that has not finished.
		expect(markup).not.toContain('responded with')
	})

	test('a read that stopped without a verdict says so, and never states a count as the answer', () => {
		searchData = {
			products: [CERAMIC_BALL],
			eose: ['wss://a'],
			pending: ['wss://b'],
			incomplete: { reason: 'timeout', eventsDelivered: 1 },
		}
		searchLoading = false
		searchProgress = null

		const markup = renderHost()

		// The products that arrived are kept…
		expect(markup).toContain('data-testid="widget-product-card-ceramic-ball"')
		// …and the indicator reports the interruption, not a verdict.
		expect(markup).toContain('data-state="incomplete"')
		expect(markup).toContain('Search incomplete')
		expect(markup).not.toContain('responded with')
	})
})
