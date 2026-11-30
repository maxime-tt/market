/**
 * platform/web/browse/BrowseIndexHost.test.tsx — the host's wiring.
 *
 * The questions this host answers: do its product surfaces link to the real
 * product page, does the loading state share the results grid (no layout shift),
 * does the grid render the service's interleaved rows as cards and scope rows,
 * and do the home/feed, relay indicator and empty states derive from the reads
 * the host was handed? The reads are stubbed so the assertion is about the
 * host's wiring, not the relay.
 *
 * `mock.module` is consulted at import time, so the read hosts, auth and the
 * clipboard host are stubbed BEFORE `./BrowseIndexHost` is imported (per-file
 * under `bun test --isolate`, which the gate battery uses).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { Store } from '@tanstack/store'
import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Root } from 'react-dom/client'
import type { BrowseProduct, BrowseSearchResult, BrowseSearchRow, UnavailableListing, UnavailableSource } from './browseProductMap'
import { browseProductHref } from './browseProductMap'
import type { BrowseIndexFeed } from './browseIndexFeed'

const PUBKEY_A = 'a'.repeat(64)
const PUBKEY_B = 'b'.repeat(64)

let searchData: BrowseSearchResult | null = null
let searchLoading = false
let searchError = false
/** Coordinates whose sampler resolves to an image, keyed by canonical coordinate. */
let sampleImages = new Map<string, string>()
/** The still-running read's snapshot: the products delivered so far (null once nothing has arrived). */
let searchProgress: {
	products: BrowseProduct[]
	rows?: BrowseSearchRow[]
	eventsDelivered: number
	relaysAnswered: string[]
	relaysSeen: string[]
	complete: false
} | null = null

mock.module('@platform/web/browse/browseQuery', () => ({
	useBrowseSearch: () => ({ data: searchData, isLoading: searchLoading, isError: searchError, progress: searchProgress }),
	useSampleImage: (coordinate: string | null) => (coordinate ? sampleImages.get(coordinate) : undefined),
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
	// The card's single-figure read: the viewer's currency is stubbed to USD, so
	// a listing's own amount renders in it.
	useSelectedPriceLabel: (priceValue?: number) =>
		typeof priceValue === 'number'
			? { label: priceValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), unit: 'USD' }
			: undefined,
}))

// The card's NIP-05 badge is a host read of its own; this test is about the
// grid wiring, not the badge, and a real badge would need a QueryClient.
mock.module('@platform/web/profiles/userCardHosts', () => ({
	Nip05BadgeHost: () => null,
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

mock.module('@platform/web/auth/authStore', () => {
	const authState = new Store<{ user: { pubkey: string } | null }>({ user: null })
	return {
		useAuth: () => ({ user: null, isAuthenticated: false }),
		authStore: authState,
		getCurrentPubkey: () => null,
		getActiveSignerCapability: () => null,
	}
})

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

/** A seller scope's own sample listing — distinct from the listing rows around it. */
const SAMPLE: BrowseProductWithRelays = {
	id: 'seller-sample',
	eventId: 'evt-seller-sample',
	pubkey: PUBKEY_A,
	title: 'Speckled Tumbler',
	price: 18000,
	stock: '9 left',
	categories: ['pottery'],
}

/**
 * The service's interleaved page: a listing row, a seller scope row, a listing
 * row — in exactly that order. The host must render them in order, and the
 * scope row must span the grid and draw its OWN sample listing.
 */
const ROWS: BrowseSearchRow[] = [
	{ kind: 'product', product: CERAMIC_BALL },
	{
		kind: 'scope',
		scope: 'seller',
		title: 'Porto Ceramics',
		href: `/profile/${PUBKEY_A}`,
		pubkey: PUBKEY_A,
		count: 12,
		productCount: 3,
		products: [SAMPLE],
	},
	{ kind: 'product', product: POUR_OVER },
]

const ROWS_RESULT: BrowseSearchResult = { ...RESULTS, rows: ROWS }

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
	sampleImages = new Map()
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

		const anchor = markup.slice(markup.indexOf('data-testid="widget-product-card-ceramic-ball"'))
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

	test('sizes every track at the fixed card width, whatever the viewport', () => {
		const grid = gridTag(renderHost({ q: 'ceramic' }))

		// A fixed 320px track: only the column COUNT varies, and the track is
		// clamped to a viewport narrower than one card so the phone never overflows.
		expect(grid).toContain('grid-template-columns:repeat(auto-fill, minmax(min(320px, 100%), 320px))')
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

		// the row cards are the one product card — the zine tile
		const cardStart = markup.indexOf('data-testid="widget-product-card-ceramic-ball"')
		expect(cardStart).toBeGreaterThan(-1)
		const cardMarkup = markup.slice(cardStart, cardStart + 700)
		expect(cardMarkup).toContain('class="zn-pc"')
		expect(cardMarkup).toContain('zn-ph')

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

	/**
	 * The default-off guarantee, at the surface the visitor sees: with the lots
	 * index off (its default) neither the home nor the results state grows an
	 * auction row, and no read is mounted for one.
	 */
	test('renders no auction row while the lots index is off', () => {
		feedData = FEED
		expect(renderHost({ q: '' })).not.toContain('data-slot="auction-lots-row"')
		expect(renderHost({ q: 'ceramic' })).not.toContain('data-slot="auction-lots-row"')
	})
})

// ---------------------------------------------------------------------------
// The interleaved search page — listing rows and full-width scope rows
// ---------------------------------------------------------------------------

describe('BrowseIndexHost interleaved rows', () => {
	/** The scope row's spanning wrapper — the element that makes it full-width. */
	const scopeWrapperTag = (markup: string) => {
		const at = markup.indexOf('data-slot="search-scope-row"')
		expect(at).toBeGreaterThan(-1)
		return markup.slice(markup.lastIndexOf('<', at), markup.indexOf('>', at) + 1)
	}

	/** The scope CARD itself — what is inside its boundary, and nothing past it. */
	const scopeCardMarkup = (markup: string) => {
		const at = markup.indexOf('data-slot="scope-card"')
		expect(at).toBeGreaterThan(-1)
		return markup.slice(markup.lastIndexOf('<', at), markup.indexOf('</section>', at))
	}

	/**
	 * The spacing rule, at the default column count. A static render has no DOM to
	 * measure, so the host uses its default of 3 — the ≥1024px layout — and the
	 * scope row must sit after THREE GRID ROWS of products, i.e. nine cards, not
	 * wherever the frame happened to interleave it.
	 */
	test('a scope row is placed after three grid rows of products at the default 3 columns', () => {
		const nine: BrowseProduct[] = Array.from({ length: 9 }, (_, i) => ({
			...CERAMIC_BALL,
			id: `p-${i}`,
			eventId: `evt-p-${i}`,
			title: `Product ${i}`,
		}))
		searchData = {
			products: nine,
			eose: ['wss://local'],
			pending: [],
			rows: [
				...nine.map((product): BrowseSearchRow => ({ kind: 'product', product })),
				{ kind: 'scope', scope: 'seller', title: 'Porto Ceramics', pubkey: PUBKEY_A, count: 12, products: [SAMPLE] },
				{ kind: 'product', product: POUR_OVER },
			],
		}

		const markup = renderHost({ q: 'ceramic' })
		const ninth = markup.indexOf('data-testid="widget-product-card-p-8"')
		const scope = markup.indexOf('data-slot="search-scope-row"')
		const trailing = markup.indexOf('data-testid="widget-product-card-pour-over"')

		expect(ninth).toBeGreaterThan(-1)
		// Nine product cards — three grid rows at 3 columns — precede the scope row…
		expect(scope).toBeGreaterThan(ninth)
		// …and the listing that followed the scope row in the frame lands after it.
		expect(trailing).toBeGreaterThan(scope)
	})

	test('a scope card renders its sample listings through `previews`, not children', () => {
		searchData = ROWS_RESULT
		const markup = renderHost({ q: 'ceramic' })

		// The host hands the card preview NODES; the card owns the measured cap.
		const card = scopeCardMarkup(markup)
		expect(card).toContain('data-slot="scope-preview"')
		expect(card).toContain('Speckled Tumbler')
		expect(card).toContain(`href="${browseProductHref(SAMPLE)}"`)
	})

	test('a sample listing with no image resolves one through the coordinate sampler', () => {
		searchData = ROWS_RESULT
		const resolved = 'https://cdn.example/speckled-tumbler.png'
		sampleImages.set(`30402:${SAMPLE.pubkey}:${SAMPLE.id}`, resolved)

		const markup = renderHost({ q: 'ceramic' })
		const card = scopeCardMarkup(markup)
		expect(card).toContain(`src="${resolved}"`)
	})

	test('an unplaceable scope row is deferred, never dropped — and later rows keep their order', () => {
		searchData = ROWS_RESULT // one product, then the scope row
		const markup = renderHost({ q: 'ceramic' })

		// One product cannot fill the three rows the first scope card needs, so the
		// scope row is deferred to the end — behind BOTH listings, not dropped.
		const first = markup.indexOf('data-testid="widget-product-card-ceramic-ball"')
		const second = markup.indexOf('data-testid="widget-product-card-pour-over"')
		const scope = markup.indexOf('data-slot="search-scope-row"')

		expect(first).toBeGreaterThan(-1)
		expect(second).toBeGreaterThan(first)
		expect(scope).toBeGreaterThan(second)
		// Still rendered, with its previews intact.
		expect(markup).toContain('data-testid="widget-scope-row-Porto Ceramics"')
	})

	test('a listing row renders exactly one card', () => {
		searchData = ROWS_RESULT
		const markup = renderHost({ q: 'ceramic' })

		const occurrences = markup.match(/data-testid="widget-product-card-pour-over"/g) ?? []
		expect(occurrences.length).toBe(1)
	})

	test('a scope row spans every track and draws its own sample listings as previews', () => {
		searchData = ROWS_RESULT
		const markup = renderHost({ q: 'ceramic' })

		// The row is ONE grid item spanning every card track.
		expect(scopeWrapperTag(markup)).toContain('grid-column:1 / -1')

		// It is the app's own scope card, carrying the service's own facts.
		expect(markup).toContain('data-testid="widget-scope-row-Porto Ceramics"')
		expect(markup).toContain('data-scope="seller"')
		// Both populations, each in its own word: a seller's listing count counts
		// listing coordinates, so it must never stand alone as a product count.
		expect(markup).toContain('3 products · 12 listings')
		expect(markup).toContain(`href="/profile/${PUBKEY_A}"`)

		// …and the row's OWN sample listing sits INSIDE the card as a preview, not
		// as a results card: a scope row must never read as more results.
		const card = scopeCardMarkup(markup)
		expect(card).toContain('data-slot="scope-preview"')
		expect(card).toContain('Speckled Tumbler')
		expect(card).not.toContain('data-slot="product-card"')
	})

	test('a seller scope row shows the resolved kind-0 name and avatar', () => {
		searchData = ROWS_RESULT
		profileName = 'Porto Kiln Atelier'
		profilePicture = 'https://example.test/porto.png'
		const markup = renderHost({ q: 'ceramic' })

		const card = scopeCardMarkup(markup)
		// The resolved name wins over the wire's own heading, and the avatar rides
		// the same profile read a result card uses.
		expect(card).toContain('Porto Kiln Atelier')
		expect(card).toContain('data-slot="avatar"')
		expect(card).toContain(`data-pubkey="${PUBKEY_A}"`)
	})

	test('a frame with no rows renders its products as single cards', () => {
		const markup = renderHost({ q: 'ceramic' })

		expect(markup).toContain('data-testid="widget-product-card-ceramic-ball"')
		expect(markup).toContain('data-testid="widget-product-card-pour-over"')
		expect(markup).not.toContain('data-slot="search-scope-row"')
	})
})

// ---------------------------------------------------------------------------
// The relay stats line — one centred line between two rules
// ---------------------------------------------------------------------------

describe('BrowseIndexHost relay stats line', () => {
	test('centres the read’s own line between two rules, its wording untouched', () => {
		const markup = renderHost()

		const line = markup.slice(markup.indexOf('data-slot="relay-stats-line"'), markup.indexOf('data-slot="results-grid"'))

		// One rule on each side, the cards' own 1px border hairline.
		expect((line.match(/h-px flex-1 bg-border-default/g) ?? []).length).toBe(2)
		// The indicator itself is unchanged: the same id and the same verdict.
		expect(line).toContain('data-testid="widget-relay-indicator"')
		expect(line).toContain('responded with')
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
		expect(markup).toContain('data-slot="card-identity"')
		expect(markup).toContain('npub1')
		expect(markup).toContain('zn-id-d')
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

	test('paints the scope rows from `progress.rows` before the read settles, and the settled rows win', () => {
		searchData = null
		searchLoading = true
		searchProgress = {
			products: [CERAMIC_BALL],
			rows: [
				{ kind: 'product', product: CERAMIC_BALL },
				{ kind: 'scope', scope: 'seller', title: 'Progress Seller', pubkey: PUBKEY_A, count: 4, products: [SAMPLE] },
			],
			eventsDelivered: 1,
			relaysAnswered: ['wss://a'],
			relaysSeen: ['wss://a'],
			complete: false,
		}

		const streaming = renderHost()
		// The bucket card is on screen with the `search` frame, before any verdict.
		expect(streaming).toContain('data-slot="search-scope-row"')
		expect(streaming).toContain('data-testid="widget-scope-row-Progress Seller"')

		// The settled frame's own page replaces the snapshot once it lands.
		searchData = ROWS_RESULT
		searchLoading = false
		searchProgress = null

		const settled = renderHost()
		expect(settled).toContain('data-testid="widget-scope-row-Porto Ceramics"')
		expect(settled).not.toContain('Progress Seller')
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

// ---------------------------------------------------------------------------
// One listing, many sellers — a card's identity is `pubkey:d`, not the bare `d`
// ---------------------------------------------------------------------------

/**
 * The index holds several sellers' listings under one `d` tag (measured live:
 * `barattolo-60`, `barattolo-419`, `barattolo-425` each appear under more than
 * one pubkey). A card keyed by `id` alone then collides: React's reconciliation
 * leaves stale nodes in the grid across the streaming → settled transition (70
 * cards for 68 rows on `q=coffee`), and the row menu is shared between listings
 * that merely share a slug. The host keys a card by its full identity
 * (`pubkey:d`) and uses that same identity for the menu state.
 *
 * These assertions need a mounted tree: a React key is not an attribute, so
 * `renderToStaticMarkup` cannot see the difference. happy-dom is in the lockfile
 * as a peer dependency (the sibling click test loads it the same way) and is
 * installed here before the DOM-touching client module is imported.
 */
describe('BrowseIndexHost card identity', () => {
	const SHARED_ID = 'barattolo-60'
	const SHARED_A: BrowseProduct = {
		id: SHARED_ID,
		eventId: 'evt-a',
		pubkey: PUBKEY_A,
		title: 'Barattolo A',
		price: 1000,
		categories: [],
	}
	const SHARED_B: BrowseProduct = {
		id: SHARED_ID,
		eventId: 'evt-b',
		pubkey: PUBKEY_B,
		title: 'Barattolo B',
		price: 2000,
		categories: [],
	}

	let doc: Document
	/**
	 * Loaded inside `beforeAll`, not at file top: a static import would hoist
	 * above happy-dom's install, and the DOM client must see those globals when
	 * it initialises. Typed as a plain function so no inline import is needed.
	 */
	let createRoot: (container: HTMLElement) => Root
	let root: Root | undefined
	let container: HTMLElement | undefined

	beforeAll(async () => {
		// happy-dom is not a direct dependency (it is the lockfile's `@tiptap/html`
		// peer), so it is resolved at runtime — the same probe the click test makes.
		const { Window } = (await import('happy-dom')) as unknown as {
			Window: new (options: { url: string }) => { document: Document }
		}
		const win = new Window({ url: 'http://localhost/' })
		const globals = globalThis as unknown as Record<string, unknown>
		globals.IS_REACT_ACT_ENVIRONMENT = true
		for (const key of Object.getOwnPropertyNames(win)) {
			if (key in globalThis) continue
			try {
				Object.defineProperty(globalThis, key, { value: Reflect.get(win, key), configurable: true, writable: true })
			} catch {
				// A window property Bun already owns (timers, fetch, …) stays Bun's.
			}
		}
		doc = win.document
		;({ createRoot } = await import('react-dom/client'))
	})

	afterAll(() => {
		delete (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
	})

	afterEach(async () => {
		if (root) await act(async () => root?.unmount())
		root = undefined
		container?.remove()
		container = undefined
	})

	/** Mount the results state into a real DOM — the only place a key is visible. */
	async function mountResults(products: BrowseProduct[]): Promise<HTMLElement> {
		searchData = { products, eose: ['wss://local'], pending: [] }
		container = doc.createElement('div')
		doc.body.appendChild(container)
		root = createRoot(container)
		await act(async () => {
			root?.render(createElement(BrowseIndexHost, { q: 'barattolo', onNavigate: () => {}, onWhyPlebeian: () => {} }))
		})
		return container
	}

	test('two sellers’ listings sharing one `d` render as two distinct cards', async () => {
		const dom = await mountResults([SHARED_A, SHARED_B])

		expect(dom.querySelectorAll(`[data-testid="widget-product-card-${SHARED_ID}"]`).length).toBe(2)
		// Two DISTINCT products, not one node drawn twice.
		expect(dom.textContent).toContain('Barattolo A')
		expect(dom.textContent).toContain('Barattolo B')
	})

	test('opening one card’s menu leaves the other card’s menu closed', async () => {
		const dom = await mountResults([SHARED_A, SHARED_B])
		const triggers = Array.from(dom.querySelectorAll<HTMLElement>('[data-slot="tool-three-dots"]'))
		expect(triggers.length).toBe(2)
		const openTriggers = () => triggers.filter((el) => el.getAttribute('aria-expanded') === 'true')
		expect(openTriggers().length).toBe(0)

		await act(async () => {
			triggers[0].click()
		})

		// Exactly the clicked listing's menu, not every listing that shares its `d`.
		expect(openTriggers()).toEqual([triggers[0]])
	})
})

// ---------------------------------------------------------------------------
// The settle-time truth — the footnote and the footer
// ---------------------------------------------------------------------------

/**
 * What the settled grid must and must not say. The read verifies a listing by
 * DELIVERING it; a row that was only painted from the index is demoted at settle
 * (`result.unavailable`) and must leave the grid and appear as a muted footnote —
 * never the other way round. The footer states the end of the results, or the
 * honest reason it is not the end.
 */
describe('BrowseIndexHost settle-time truth', () => {
	/** One unavailable listing, voiced with the source the read recorded. */
	const unavailable = (id: string, title: string, source: UnavailableSource): UnavailableListing => ({
		coordinate: `30402:${PUBKEY_A}:${id}`,
		title,
		href: `/products/${id}`,
		relays: ['wss://rabbithole-a'],
		source,
	})
	/** A listing the index itself confirmed gone, checked at a stated time. */
	const checkedAt = Date.UTC(2026, 10, 20, 9, 5)
	const indexGone = (id: string, title: string): UnavailableListing => unavailable(id, title, { verdict: 'index', checkedAt })

	test('a listing the index confirmed gone is NOT a card, and IS footnoted with the mark, its check time and the split', () => {
		searchData = {
			...RESULTS,
			unavailable: [
				indexGone('gone-index', 'Confirmed Gone Mug'),
				unavailable('gone-absent', 'Withdrawn Mug', { verdict: 'absent' }),
				unavailable('gone-unknown', 'Unreachable Mug', { verdict: 'unknown' }),
				unavailable('gone-norelay', 'Orphan Mug', { verdict: 'no_reachable_relay' }),
			],
			candidateCount: 4,
			pageRows: 4,
			overflowCount: 0,
		}

		const markup = renderHost()

		// The delivered listings are still cards…
		expect(markup).toContain('data-testid="widget-product-card-ceramic-ball"')
		expect(markup).toContain('data-testid="widget-product-card-pour-over"')
		// …and no unavailable listing is one.
		expect(markup).not.toContain('data-testid="widget-product-card-gone-index"')
		expect(markup).not.toContain('data-testid="widget-product-card-gone-unknown"')

		// The footnote states the read's own fact — true of BOTH kinds of entry —
		// then the per-source split, then each listing with its own source.
		expect(markup).toContain('data-slot="unavailable-footnote"')
		expect(markup).toContain('4 listings were not shown as results')
		// The claims the old lines made — true of only one half — are gone.
		expect(markup).not.toContain('were not delivered by any relay')
		expect(markup).not.toContain('could not be verified on any reachable relay')
		expect(markup).toContain('1 confirmed gone from every relay that answered (checked 2026-11-20 09:05 UTC)')
		expect(markup).toContain('1 withdrawn, or not on any relay that answered')
		expect(markup).toContain('1 on a relay we could not ask')
		expect(markup).toContain('1 no reachable relay')
		expect(markup).toContain('href="/products/gone-unknown"')
		expect(markup).toContain('Unreachable Mug')
	})

	test('a listing no relay delivered is NOT a card, and IS in the footnote with the read’s own reason', () => {
		searchData = {
			...RESULTS,
			unavailable: [
				unavailable('gone-absent', 'Withdrawn Mug', { verdict: 'absent' }),
				unavailable('gone-unknown', 'Unreachable Mug', { verdict: 'unknown' }),
				unavailable('gone-norelay', 'Orphan Mug', { verdict: 'no_reachable_relay' }),
			],
			candidateCount: 3,
			pageRows: 3,
			overflowCount: 0,
		}

		const markup = renderHost()

		// The delivered listings are still cards…
		expect(markup).toContain('data-testid="widget-product-card-ceramic-ball"')
		expect(markup).toContain('data-testid="widget-product-card-pour-over"')
		// …and no unavailable listing is one.
		expect(markup).not.toContain('data-testid="widget-product-card-gone-unknown"')

		expect(markup).toContain('data-slot="unavailable-footnote"')
		expect(markup).toContain('3 listings were not shown as results')
		expect(markup).toContain('1 withdrawn, or not on any relay that answered')
		expect(markup).toContain('1 on a relay we could not ask')
		expect(markup).toContain('1 no reachable relay')
		expect(markup).toContain('href="/products/gone-unknown"')
		expect(markup).toContain('Unreachable Mug')
		// Each listing states its own source, in the read's vocabulary.
		expect(markup).toContain('withdrawn, or not on any relay that answered')
		expect(markup).toContain('on a relay we could not ask')
		expect(markup).toContain('no reachable relay')
		// The index's own claim is not among them: nothing here is mark-driven.
		expect(markup).not.toContain('confirmed gone from every relay that answered')
	})

	test('a delivered listing stays a card, and there is no footnote', () => {
		searchData = { ...RESULTS, unavailable: [], candidateCount: 2, pageRows: 2, overflowCount: 0 }

		const markup = renderHost()

		expect(markup).toContain('data-testid="widget-product-card-ceramic-ball"')
		expect(markup).not.toContain('data-slot="unavailable-footnote"')
	})

	test('the footer says End of results when the page is the whole set', () => {
		searchData = { ...RESULTS, unavailable: [], candidateCount: 2, pageRows: 2, overflowCount: 0 }

		const markup = renderHost()

		expect(markup).toContain('data-slot="results-footer"')
		expect(markup).toContain('End of results')
		expect(markup).toContain('1 of 1 relay answered · 2 products')
		// The page IS the whole set, so nothing claims otherwise.
		expect(markup).not.toContain('Showing the first')
		expect(markup).not.toContain('pagination is not available yet')
	})

	test('the footer states the honest “first N of M” when the page is not the whole set', () => {
		searchData = { ...RESULTS, unavailable: [], candidateCount: 40, pageRows: 2, overflowCount: 3 }

		const markup = renderHost()

		expect(markup).toContain('End of results')
		expect(markup).toContain('Showing the first 2 of 40 — pagination is not available yet')
	})

	test('a truncated scan is never claimed as the whole set', () => {
		searchData = { ...RESULTS, unavailable: [], candidateCount: 2, pageRows: 2, overflowCount: 0, truncated: true, scanned: 2 }

		const markup = renderHost()

		expect(markup).toContain('pagination is not available yet')
	})

	test('a read with no verdict states no end of results', () => {
		searchData = {
			...RESULTS,
			unavailable: [],
			incomplete: { reason: 'timeout', eventsDelivered: 2 },
		}

		const markup = renderHost()

		expect(markup).not.toContain('data-slot="results-footer"')
		expect(markup).not.toContain('End of results')
	})
})
