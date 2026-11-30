import { z } from 'zod'

/**
 * Storefront page documents (ADR-019, ADR-0006).
 *
 * A storefront page is an addressable event authored by the *user*, not by the
 * app: kind 30024, `d=storefront-page`, one per pubkey. The app renders it at
 * `/{vanityName}` and `/profile/{id}`; it never owns, stores, or gates it.
 *
 * Security model — the reason this file exists:
 *
 * Page content arrives from a relay and is therefore untrusted (repo AGENTS.md,
 * "Treat relay data as untrusted until validated"). Rather than sanitising
 * attacker-controlled markup, the document is *structured data*: an ordered
 * list of blocks drawn from a closed union, each with typed props. The renderer
 * switches on that union and can only emit components it already ships. There
 * is no raw-HTML path, no remote script or stylesheet, and no `src`/`href` that
 * is not either `https:` or an in-app absolute path.
 *
 * That constraint is load-bearing and must not be relaxed for convenience: this
 * app holds wallet material, so a single `dangerouslySetInnerHTML` here would be
 * an account-draining XSS rather than a defacement.
 *
 * Forward compatibility falls out of the same design. A block whose `type` this
 * version does not know, or whose props fail validation, is dropped by
 * `parseStorefrontPage` and the rest of the page still renders — so an older
 * client meets a newer page without erroring.
 *
 * `chrome` is *presentation intent* carried on the document so that any client
 * can honour it: `'app'` (the default) asks for the page to render inside the
 * app's own header, footer and navigation, `'standalone'` asks for the page on
 * its own. It is deliberately additive and does not bump the document version.
 * A client that does not know the field ignores it and renders the page exactly
 * as it did before.
 */

/** Addressable kind carrying a storefront page document. See ADR-019. */
export const STOREFRONT_PAGE_KIND = 30024

/** `d` tag identifying the single storefront page belonging to a pubkey. */
export const STOREFRONT_PAGE_D_TAG = 'storefront-page'

/** Document schema version. Bumped only on a breaking shape change. */
export const STOREFRONT_PAGE_VERSION = 1

/**
 * Bounds. These cap what one event can force a renderer to do; they are not
 * style guidance. A relay will happily serve a 5MB document with 50k blocks.
 */
export const STOREFRONT_LIMITS = {
	maxBlocks: 100,
	maxTextLength: 20_000,
	maxUrlLength: 2048,
	maxLinksPerList: 25,
	maxShortTextLength: 280,
	maxProductsPerGrid: 60,
} as const

/**
 * Matches the ASCII control characters and spaces a URL parser strips before
 * deciding a scheme. Browsers accept `java\tscript:alert(1)` in an href, so a
 * naive `startsWith('javascript:')` check would miss it.
 */
const URL_IGNORED_CHARS = /[\x00-\x20\x7f]/g

/**
 * True for values safe to place in an `href`.
 *
 * Two forms are allowed and nothing else:
 *   - an in-app absolute path (`/products/abc`) — note the explicit rejection of
 *     `//evil.example`, which is protocol-relative and would leave the app;
 *   - an absolute `https:` URL.
 *
 * `javascript:`, `data:`, `blob:`, `vbscript:`, `file:` and bare `http:` all
 * fail.
 */
export function isSafeHref(value: unknown): value is string {
	if (typeof value !== 'string') return false
	if (value.length > STOREFRONT_LIMITS.maxUrlLength) return false

	const candidate = value.replace(URL_IGNORED_CHARS, '')
	if (candidate.length === 0) return false

	if (candidate.startsWith('//')) return false
	if (candidate.startsWith('/')) return true

	try {
		return new URL(candidate).protocol === 'https:'
	} catch {
		return false
	}
}

/**
 * True for values safe to place in an image/video `src`.
 *
 * Same gate as `isSafeHref`: absolute `https:` or an in-app path. A relative
 * path is allowed so a page can reference the instance's own bundled art;
 * anything cross-origin must be `https:`.
 *
 * Note: ADR-019 calls for images to resolve through "the existing Blossom/NIP-96
 * host allowlist". No such allowlist exists in this repository yet, so the
 * scheme gate is the whole boundary today. Adding a host allowlist later is a
 * tightening of this function and needs no schema change.
 */
export function isSafeMediaSrc(value: unknown): value is string {
	return isSafeHref(value)
}

const safeHref = z.string().refine(isSafeHref, { message: 'Link must be an https:// URL or an in-app path starting with /' })

const safeMediaSrc = z.string().refine(isSafeMediaSrc, { message: 'Image must be an https:// URL or an in-app path starting with /' })

const shortText = z.string().max(STOREFRONT_LIMITS.maxShortTextLength)
const longText = z.string().max(STOREFRONT_LIMITS.maxTextLength)

/** Loose `d`-tag reference to one of the author's own addressable items. */
const dTagRef = z.string().min(1).max(200)

const alignment = z.enum(['left', 'center', 'right'])

/**
 * Every block carries the `id` Puck assigns it. Keeping Puck's own shape
 * (`{ type, props: { id, ... } }`) as the *persisted* shape means there is no
 * translation layer between editor state and the published document — the
 * thing validated here is exactly the thing the editor produced and exactly the
 * thing the renderer consumes.
 */
const blockBase = { id: z.string().min(1).max(200) }

export const ProfileHeaderBlockSchema = z.object({
	type: z.literal('ProfileHeader'),
	props: z.object({
		...blockBase,
		showBanner: z.boolean().default(true),
		fullScreen: z.boolean().default(false),
		showAbout: z.boolean().default(true),
		showNip05: z.boolean().default(true),
		align: alignment.default('center'),
	}),
})

export const HeroBlockSchema = z.object({
	type: z.literal('Hero'),
	props: z.object({
		...blockBase,
		title: shortText.default(''),
		subtitle: shortText.default(''),
		imageUrl: safeMediaSrc.or(z.literal('')).default(''),
		ctaLabel: shortText.default(''),
		ctaHref: safeHref.or(z.literal('')).default(''),
		align: alignment.default('center'),
		minHeight: z.number().int().min(120).max(1200).default(360),
	}),
})

export const TextBlockSchema = z.object({
	type: z.literal('Text'),
	props: z.object({
		...blockBase,
		/** Restricted markdown. Parsed by `parseMiniMarkdown`; never HTML. */
		markdown: longText.default(''),
		align: alignment.default('left'),
		width: z.enum(['narrow', 'normal', 'wide']).default('normal'),
	}),
})

export const ProductGridBlockSchema = z.object({
	type: z.literal('ProductGrid'),
	props: z.object({
		...blockBase,
		title: shortText.default(''),
		/** `all` = every listing by the page author; `collection` = one collection. */
		source: z.enum(['all', 'collection']).default('all'),
		collectionDTag: dTagRef.or(z.literal('')).default(''),
		limit: z.number().int().min(1).max(STOREFRONT_LIMITS.maxProductsPerGrid).default(12),
		columns: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(3),
		emptyMessage: shortText.default('No products yet.'),
	}),
})

export const FeaturedProductBlockSchema = z.object({
	type: z.literal('FeaturedProduct'),
	props: z.object({
		...blockBase,
		productDTag: dTagRef.or(z.literal('')).default(''),
	}),
})

export const LinkListBlockSchema = z.object({
	type: z.literal('LinkList'),
	props: z.object({
		...blockBase,
		title: shortText.default(''),
		links: z
			.array(
				z.object({
					label: shortText,
					href: safeHref,
				}),
			)
			.max(STOREFRONT_LIMITS.maxLinksPerList)
			.default([]),
		layout: z.enum(['row', 'column']).default('row'),
	}),
})

export const ImageBlockSchema = z.object({
	type: z.literal('Image'),
	props: z.object({
		...blockBase,
		url: safeMediaSrc.or(z.literal('')).default(''),
		alt: shortText.default(''),
		width: z.enum(['narrow', 'normal', 'wide', 'full']).default('normal'),
		rounded: z.boolean().default(true),
		href: safeHref.or(z.literal('')).default(''),
	}),
})

export const DividerBlockSchema = z.object({
	type: z.literal('Divider'),
	props: z.object({ ...blockBase }),
})

export const SpacerBlockSchema = z.object({
	type: z.literal('Spacer'),
	props: z.object({
		...blockBase,
		size: z.enum(['sm', 'md', 'lg', 'xl']).default('md'),
	}),
})

/**
 * The closed set. Adding a member here is the *only* way to make a new block
 * renderable, which is what keeps the renderer's switch exhaustive.
 */
/**
 * A row of products.
 *
 * Two sources, both author-scoped — the document has no field that could name
 * another author, which is the property that keeps a page from pointing at
 * someone else's catalogue:
 *
 *  - `manual` (the default, and every row published before lists existed):
 *    the explicit `d` tags the editor chose, in the order the author placed
 *    them, resolved against the author's own listing set exactly like
 *    `ProductGrid`. Rendering is never query-driven and the row cannot drift
 *    from what was published.
 *  - `list`: the admitted product coordinates of one of the author's own
 *    public lists (`listRef` is the list's `d`). The row still renders only
 *    products, so a list's `1440:` auction items are ignored by the host.
 *
 * Both fields are additive-with-defaults, so a document published before the
 * list source existed parses unchanged as `source: 'manual'` — no version bump.
 * The "manual ⇒ at least one product" rule is deliberately NOT a `.min(1)`
 * here: an omitted `productDTags` defaults to `[]` (short-circuiting past any
 * `.min`), while the editor writes an explicit `[]` for a freshly-added row, so
 * a `.min` would reject the editor's own output. The rule lives in
 * `validateStorefrontPageForPublish` instead, where the author is told which
 * block is wrong.
 */
export const ProductRowBlockSchema = z.object({
	type: z.literal('ProductRow'),
	props: z.object({
		...blockBase,
		/** Where the row's products come from. */
		source: z.enum(['manual', 'list']).default('manual'),
		/** The list's `d`, when `source` is `'list'`; empty otherwise. */
		listRef: z.string().default(''),
		/** The product d-tags, in the exact order the author placed them (manual source). */
		productDTags: z.array(dTagRef).max(STOREFRONT_LIMITS.maxProductsPerGrid).default([]),
	}),
})

/**
 * The browse search field as a page block.
 *
 * Presentational only: the host wires the navigation to `?q=`, so a page cannot
 * invent a search destination the app does not have.
 */
export const SearchBlockSchema = z.object({
	type: z.literal('Search'),
	props: z.object({
		...blockBase,
		/** Placeholder text shown when the query is empty. */
		placeholder: shortText.default('Search products'),
		/** CSS width — controls the pill's constrained width. */
		size: z.enum(['sm', 'md', 'lg']).default('md'),
	}),
})

/**
 * A flat, author-ordered list of categories.
 *
 * Flat by ruling: the taxonomy is a labeller-side tagging guide and nothing on
 * the front end may depend on a parent/child relation, so a block names
 * categories the way a visitor would see them and nothing about their ancestry.
 */
export const CategoriesBlockSchema = z.object({
	type: z.literal('Categories'),
	props: z.object({
		...blockBase,
		/** Author-ordered category names; order is preserved when rendering. */
		categories: z
			.array(
				z.object({
					/** Display label shown to visitors. */
					label: shortText,
					/** Platform category key — the identifier the host resolves into an in-app path. */
					key: z.string().min(1).max(100),
				}),
			)
			.max(30)
			.default([]),
		title: shortText.default(''),
	}),
})

/**
 * An explicit `1440:<seller>:<d>` auction coordinate (the read adapter's own
 * convention, `arenaAuctionRead.ts:402`, since a 1440 is regular and not
 * addressable). Bounded and scheme-checked so the document cannot carry a
 * free-form address into the auction read.
 */
const auctionCoordinateRef = z
	.string()
	.max(400)
	.refine((value) => /^1440:[0-9a-fA-F]{64}:.+$/.test(value), {
		message: 'Auction reference must be a 1440:<seller pubkey>:<d> coordinate',
	})

/**
 * A listing of auctions an author can place in a page.
 *
 * `source: 'mine'` mirrors `ProductGrid`: the read is scoped to the page
 * author's own auctions. `source: 'picked'` is the author naming explicit
 * coordinates — the one deliberate widening, and it exists because a page
 * authored by the app key owns no auctions at all, so "place auctions on the
 * front page" is otherwise impossible. It is bounded, explicit and never a
 * free-form query: each entry is a full coordinate, so what the page can show
 * is exactly what the editor wrote down. Every card names its own seller, so a
 * picked auction is curation, not a claim of authorship.
 *
 * The document never stores a title, price or outcome: those are read live, so
 * a cached price can never be a price the seller did not agree to honour.
 */
export const AuctionListBlockSchema = z.object({
	type: z.literal('AuctionList'),
	props: z.object({
		...blockBase,
		title: shortText.default(''),
		/**
		 * `mine` = the page author's auctions; `picked` = the explicit
		 * coordinates below; `all` = every auction the read delivers, live ones
		 * first (a marketplace front page, whose author sells nothing).
		 */
		source: z.enum(['mine', 'picked', 'all']).default('mine'),
		/** Ordered explicit references, used when `source` is `picked`. */
		auctionCoordinates: z.array(auctionCoordinateRef).max(30).default([]),
		limit: z.number().int().min(1).max(30).default(6),
		emptyMessage: shortText.default('No auctions here yet.'),
		/**
		 * Card style (ADR-0028). `grid` is the original card; `closing` is the
		 * compact countdown card with a time bar; `tall` is the 4:5 magazine card.
		 * Additive: a page published before layouts existed reads as `grid`.
		 */
		layout: z.enum(['grid', 'closing', 'tall']).default('grid'),
		/** Order for `all`: soonest ending, most bids, or newest. `picked` keeps the document order. */
		sort: z.enum(['ending', 'popular', 'newest']).default('ending'),
		/** Optional heading link, e.g. "All auctions" to `/auctions`. */
		linkLabel: shortText.default(''),
		linkHref: safeHref.or(z.literal('')).default(''),
	}),
})

/**
 * Magazine home blocks (ADR-0028). Each one is a section of the "cover story"
 * home layout and stays editable in the page editor. Like `AuctionList`, none
 * of them stores a price, a bid or an image of someone else's listing: those
 * are read live, the document only says what to show and how to title it.
 */

/** One line of editable text inside a block (Puck array fields hold objects). */
const textItem = z.object({ text: shortText })

/** A mono strip of short facts across the top of the page. */
export const TickerBlockSchema = z.object({
	type: z.literal('Ticker'),
	props: z.object({
		...blockBase,
		/** Author lines, shown after the live figures. */
		messages: z.array(textItem).max(12).default([]),
		/** Prepend live figures from the auction read: lots live, closing next, top bid. */
		showLiveStats: z.boolean().default(true),
		/** `strip` = thin mono line; `band` = a big tilted accent band in italic serif (ADR-0029). */
		style: z.enum(['strip', 'band']).default('strip'),
	}),
})

/** The cover: one auction, large, with a live countdown and the current bid. */
export const CoverAuctionBlockSchema = z.object({
	type: z.literal('CoverAuction'),
	props: z.object({
		...blockBase,
		/** `auto` = the live lot with the most bids; `picked` = the coordinate below. */
		source: z.enum(['auto', 'picked']).default('auto'),
		auctionCoordinates: z.array(auctionCoordinateRef).max(1).default([]),
		kicker: shortText.default('Featured auction'),
		/** Short paragraph under the title. Blank uses the lot's own summary. */
		deck: shortText.default(''),
		sticker: shortText.default('Lot of the week'),
		ctaLabel: shortText.default('Open the arena'),
		footnote: shortText.default('Signed listing · Sats held in Cashu ecash escrow'),
	}),
})

/** A large editor's pick beside two stacked product cards. */
export const ProductSpreadBlockSchema = z.object({
	type: z.literal('ProductSpread'),
	props: z.object({
		...blockBase,
		title: shortText.default('Featured *products*'),
		/** `featured` = the instance's featured products list; `picked` = the d tags below. */
		source: z.enum(['featured', 'picked']).default('featured'),
		productDTags: z.array(dTagRef).max(3).default([]),
		/** Small labels over each card, in order. */
		kickers: z.array(textItem).max(3).default([]),
		/** Pull quote on the large card. Blank uses the product title. */
		quote: shortText.default(''),
		linkLabel: shortText.default(''),
		linkHref: safeHref.or(z.literal('')).default(''),
	}),
})

/** A row of collection cards, each a small image collage. */
export const CollectionRowBlockSchema = z.object({
	type: z.literal('CollectionRow'),
	props: z.object({
		...blockBase,
		title: shortText.default('Collections'),
		/** `featured` = the instance's featured collections, then newest; `newest` = newest with an image. */
		source: z.enum(['featured', 'newest']).default('featured'),
		limit: z.number().int().min(1).max(8).default(4),
		linkLabel: shortText.default(''),
		linkHref: safeHref.or(z.literal('')).default(''),
		/** `cards` = image collage cards; `tiles` = bold colour tiles with fanned pictures (ADR-0029). */
		style: z.enum(['cards', 'tiles']).default('cards'),
	}),
})

/** A numbered category section: label, title, subtitle and a row of products. */
export const CategorySectionBlockSchema = z.object({
	type: z.literal('CategorySection'),
	props: z.object({
		...blockBase,
		label: shortText.default('01 / Category'),
		title: shortText.default(''),
		subtitle: shortText.default(''),
		/** Comma-separated product tags; a listing with any of them belongs here. */
		tags: z.string().max(400).default(''),
		limit: z.number().int().min(1).max(10).default(5),
		linkLabel: shortText.default(''),
		/** `row` = a row of product cards; `bento` = one big pick beside four smaller ones (ADR-0029). */
		style: z.enum(['row', 'bento']).default('row'),
		/** Small badge on the big pick in the bento style, e.g. "Best seller". */
		badge: shortText.default(''),
	}),
})

/**
 * Zine home blocks (ADR-0029), from the "On the block" layout.
 */

/** A big headline over a bento of up to four auction lots. */
export const AuctionBentoBlockSchema = z.object({
	type: z.literal('AuctionBento'),
	props: z.object({
		...blockBase,
		title: shortText.default('On the *block*'),
		/** Short paragraph beside the headline. */
		intro: shortText.default(''),
		/** Show a "N LIVE" sticker after the headline. */
		showLiveCount: z.boolean().default(true),
		/** `auto` = live lots, most bids first, then the rest; `picked` = the coordinates below, in order. */
		source: z.enum(['auto', 'picked']).default('auto'),
		auctionCoordinates: z.array(auctionCoordinateRef).max(4).default([]),
		/** Round sticker on the big lot. Blank hides it. */
		sticker: shortText.default('Top bid'),
	}),
})

/** "Closing soon" as a numbered list beside a pinboard of product polaroids. */
export const ClosingPicksBlockSchema = z.object({
	type: z.literal('ClosingPicks'),
	props: z.object({
		...blockBase,
		closingTitle: shortText.default('Closing soon'),
		closingChip: shortText.default('Next hour'),
		closingLimit: z.number().int().min(1).max(8).default(5),
		picksTitle: shortText.default('Featured products'),
		picksChip: shortText.default('Fresh picks'),
		/** `featured` = the instance's featured products (newest as a fallback); `picked` = the d tags below. */
		source: z.enum(['featured', 'picked']).default('featured'),
		productDTags: z.array(dTagRef).max(6).default([]),
		picksLimit: z.number().int().min(1).max(6).default(6),
		buttonLabel: shortText.default('View'),
	}),
})

/**
 * Whole-screen blocks (ADR-0062). The main part of a built-in page — here the
 * FAQ list from `/faqs` — as one block that can go on any page. It brings its
 * own content and links, so the document stores nothing but its id. A page
 * may hold each whole-screen block once (`wholeScreenBlockErrors`).
 */
function wholeScreenBlockSchema<T extends string>(type: T) {
	return z.object({ type: z.literal(type), props: z.object({ ...blockBase }) })
}

export const FaqListBlockSchema = wholeScreenBlockSchema('FaqList')
export const ProductBrowserBlockSchema = wholeScreenBlockSchema('ProductBrowser')
export const AuctionBoardBlockSchema = wholeScreenBlockSchema('AuctionBoard')
export const CommunityFeedBlockSchema = wholeScreenBlockSchema('CommunityFeed')
export const PostsFeedBlockSchema = wholeScreenBlockSchema('PostsFeed')
export const ListsBrowserBlockSchema = wholeScreenBlockSchema('ListsBrowser')
export const WorkshopCatalogueBlockSchema = wholeScreenBlockSchema('WorkshopCatalogue')

/** Whole-screen block types (ADR-0062): each may appear once per page. */
export const WHOLE_SCREEN_BLOCK_TYPES = [
	'FaqList',
	'ProductBrowser',
	'AuctionBoard',
	'CommunityFeed',
	'PostsFeed',
	'ListsBrowser',
	'WorkshopCatalogue',
] as const
export type WholeScreenBlockType = (typeof WHOLE_SCREEN_BLOCK_TYPES)[number]

export const WHOLE_SCREEN_LABELS: Record<WholeScreenBlockType, string> = {
	WorkshopCatalogue: 'Workshop catalogue',
	ListsBrowser: 'Lists',
	PostsFeed: 'Posts feed',
	CommunityFeed: 'Community feed',
	AuctionBoard: 'All auctions',
	FaqList: 'FAQ list',
	ProductBrowser: 'Product browser',
}

export function isWholeScreenBlockType(type: string): type is WholeScreenBlockType {
	return (WHOLE_SCREEN_BLOCK_TYPES as readonly string[]).includes(type)
}

/** One message per whole-screen block used more than once on a page. */
export function wholeScreenBlockErrors(content: readonly { type: string }[]): string[] {
	return WHOLE_SCREEN_BLOCK_TYPES.flatMap((type) => {
		const count = content.filter((block) => block.type === type).length
		return count > 1 ? [`${WHOLE_SCREEN_LABELS[type]} can only be used once on a page. This page has ${count}.`] : []
	})
}

export const StorefrontBlockSchema = z.discriminatedUnion('type', [
	ProfileHeaderBlockSchema,
	HeroBlockSchema,
	TextBlockSchema,
	ProductGridBlockSchema,
	FeaturedProductBlockSchema,
	LinkListBlockSchema,
	ImageBlockSchema,
	DividerBlockSchema,
	SpacerBlockSchema,
	ProductRowBlockSchema,
	SearchBlockSchema,
	CategoriesBlockSchema,
	AuctionListBlockSchema,
	TickerBlockSchema,
	CoverAuctionBlockSchema,
	ProductSpreadBlockSchema,
	CollectionRowBlockSchema,
	CategorySectionBlockSchema,
	AuctionBentoBlockSchema,
	ClosingPicksBlockSchema,
	FaqListBlockSchema,
	ProductBrowserBlockSchema,
	AuctionBoardBlockSchema,
	CommunityFeedBlockSchema,
	PostsFeedBlockSchema,
	ListsBrowserBlockSchema,
	WorkshopCatalogueBlockSchema,
])

export type StorefrontBlock = z.infer<typeof StorefrontBlockSchema>
export type StorefrontBlockType = StorefrontBlock['type']

export const STOREFRONT_BLOCK_TYPES = [
	'ProfileHeader',
	'Hero',
	'Text',
	'ProductGrid',
	'FeaturedProduct',
	'LinkList',
	'Image',
	'Divider',
	'Spacer',
] as const satisfies readonly StorefrontBlockType[]

/**
 * Closed set of page layouts. Each id maps to a fixed CSS-custom-property token
 * set in `sdk/config/storefront/storefrontThemes.ts` — the registry the author's CMS
 * sidebar and the setup wizard both read from. Closed for the same reason the
 * block union is closed: a free-form color picker is an open-ended surface
 * (arbitrary CSS injected into every page on the app), and an id drawn from a
 * fixed list is not.
 *
 * The first five ids are the original fixed themes; they are kept in the enum
 * so a page published against one keeps validating and keeps rendering
 * identically. The remaining ids are the Theme Studio layouts, which add
 * per-layout palettes and a tune below.
 */
export const STOREFRONT_THEME_IDS = [
	'default',
	'midnight',
	'sunset',
	'forest',
	'mono',
	'farm',
	'art',
	'cards',
	'elec',
	'law',
	// Retired: Ledger. Kept so old pages parse; renders as Default.
	'acct',
	'pleb',
	// Retired: Concrete. Kept so old pages parse; renders as Plebeian.
	'brut',
	'arena',
] as const
export type StorefrontThemeId = (typeof STOREFRONT_THEME_IDS)[number]

/**
 * Closed set of palettes. Every palette is a curated colourway from the Theme
 * Studio; there is deliberately no way to name a colour, only to choose one of
 * these. `getStorefrontPalette` still resolves the key *inside* the chosen
 * layout, so a key that belongs to another layout falls back to that layout's
 * default rather than throwing.
 *
 * An empty string is also accepted for `palette` and means "this layout's
 * default", which is what a page published before palettes existed carries.
 */
export const STOREFRONT_PALETTE_KEYS = [
	'acid',
	'arcade',
	'arena',
	'arena-day',
	'arena-lime',
	'beetroot',
	'blueprint',
	'brutal',
	'charcoal-room',
	'concrete',
	'earth-green-yellow',
	'harvest-gold',
	'hi-vis',
	'holo-night',
	'ink-blue',
	'ink-paper',
	'inns-navy',
	'ledger-green',
	'live-red',
	'mint-condition',
	'neon',
	'night-loam',
	'night-market',
	'orange-pill',
	'oxblood',
	'parchment',
	'plaster-pink',
	'plebeian',
	'robing-room',
	'sage-cream',
	'sats-orange',
	'soft-pink',
	'spreadsheet',
	'white-cube',
	'year-end',
	// The five original fixed themes each carry exactly one palette, keyed by the
	// theme's own id. They are listed here so a page published against one still
	// validates after layouts gained palettes.
	'default',
	'midnight',
	'sunset',
	'forest',
	'mono',
] as const
export type StorefrontPaletteKey = (typeof STOREFRONT_PALETTE_KEYS)[number]

/**
 * The six tune axes, with the bounds the registry's sliders also render from.
 * These numbers are the *only* author-supplied styling input the format has,
 * so they are bounded here as a security property, not as validation polish:
 * every value that reaches the page is a number the app clamped.
 */
export const STOREFRONT_TUNE_BOUNDS = {
	radiusPx: { min: 0, max: 32, fallback: 12 },
	shadow: { min: 0, max: 1, fallback: 0.3 },
	glass: { min: 0, max: 1, fallback: 0.6 },
	spacing: { min: 0.75, max: 1.45, fallback: 1 },
	texture: { min: 0, max: 1, fallback: 0 },
	handmade: { min: 0, max: 1, fallback: 0 },
} as const

type TuneAxisKey = keyof typeof STOREFRONT_TUNE_BOUNDS

/**
 * One axis. Deliberately *cannot* fail: a missing value, a non-number, or an
 * out-of-range number all resolve to a usable value (fallback or clamped)
 * rather than rejecting the document. A page must not lose its theme — or its
 * title — because one slider value arrived garbled or from a newer client with
 * a wider range.
 */
function tuneAxis(key: TuneAxisKey) {
	const { min, max, fallback } = STOREFRONT_TUNE_BOUNDS[key]
	return z.preprocess(
		(value) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback),
		z.number(),
	)
}

export const StorefrontThemeTuneSchema = z.object({
	radiusPx: tuneAxis('radiusPx'),
	shadow: tuneAxis('shadow'),
	glass: tuneAxis('glass'),
	spacing: tuneAxis('spacing'),
	texture: tuneAxis('texture'),
	handmade: tuneAxis('handmade'),
})

export type StorefrontThemeTune = z.infer<typeof StorefrontThemeTuneSchema>

/** The tune a page carries when it names none — mirrors `STOREFRONT_DEFAULT_TUNE`. */
export const STOREFRONT_TUNE_DEFAULTS: StorefrontThemeTune = {
	radiusPx: STOREFRONT_TUNE_BOUNDS.radiusPx.fallback,
	shadow: STOREFRONT_TUNE_BOUNDS.shadow.fallback,
	glass: STOREFRONT_TUNE_BOUNDS.glass.fallback,
	spacing: STOREFRONT_TUNE_BOUNDS.spacing.fallback,
	texture: STOREFRONT_TUNE_BOUNDS.texture.fallback,
	handmade: STOREFRONT_TUNE_BOUNDS.handmade.fallback,
}

/**
 * A palette key. Empty means "the chosen layout's default palette" and is what
 * a page published before palettes existed carries; any other value must be one
 * of the closed set. Written as a refined string rather than a literal union so
 * the picker can hold it as a plain string without losing the closed-set check.
 */
export const storefrontPaletteKeySchema = z
	.string()
	.max(64)
	.refine((value) => value === '' || (STOREFRONT_PALETTE_KEYS as readonly string[]).includes(value), {
		message: 'Unknown palette',
	})
	.default('')

/**
 * Page-level settings. Deliberately minimal: per-block width already exists, so
 * a page-level width control would be a second, conflicting answer to the same
 * question.
 *
 * `theme` picks a layout, `palette` picks one of that layout's curated
 * colourways, and `tune` refines it along six bounded axes. All three are
 * closed or bounded — see the notes on each closed list above.
 */
export const StorefrontRootPropsSchema = z.object({
	title: shortText.default(''),
	theme: z.enum(STOREFRONT_THEME_IDS).default('default'),
	palette: storefrontPaletteKeySchema,
	tune: StorefrontThemeTuneSchema.default(STOREFRONT_TUNE_DEFAULTS),
})

export type StorefrontRootProps = z.infer<typeof StorefrontRootPropsSchema>

/**
 * The document envelope.
 *
 * `content` is deliberately `unknown[]` here: the envelope must survive a
 * single bad block, so blocks are validated one at a time in
 * `parseStorefrontPage` rather than as an all-or-nothing array.
 */
export const StorefrontPageEnvelopeSchema = z.object({
	version: z.literal(STOREFRONT_PAGE_VERSION),
	/**
	 * Whether the page replaces the default profile view. Disabling keeps the
	 * document intact — R6 of ADR-019: the author never loses content by
	 * turning the page off, and never by losing a rented name either.
	 */
	enabled: z.boolean().default(false),
	/**
	 * Presentation intent: render inside the app's chrome (`'app'`, the
	 * default) or on its own (`'standalone'`). Additive — older clients ignore
	 * it and render as they did before.
	 */
	chrome: z.enum(['app', 'standalone']).default('app'),
	root: z.object({ props: StorefrontRootPropsSchema.prefault({}) }).prefault({}),
	content: z.array(z.unknown()).default([]),
})

export type StorefrontPageChrome = 'app' | 'standalone'

export interface StorefrontPage {
	version: typeof STOREFRONT_PAGE_VERSION
	enabled: boolean
	/** Presentation intent; see the envelope schema and the file header. */
	chrome: StorefrontPageChrome
	root: { props: StorefrontRootProps }
	content: StorefrontBlock[]
}

export interface StorefrontParseResult {
	page: StorefrontPage | null
	/** Blocks dropped because their type is unknown or their props failed validation. */
	droppedBlocks: number
	/** Set when the whole document was unusable; callers fall back to the profile view. */
	error: string | null
}

/** An empty, unpublished page — the starting point for a new author. */
export function createEmptyStorefrontPage(): StorefrontPage {
	return {
		version: STOREFRONT_PAGE_VERSION,
		enabled: false,
		chrome: 'app',
		root: { props: StorefrontRootPropsSchema.parse({}) },
		content: [],
	}
}

/**
 * Parses the root props one field at a time.
 *
 * This is what makes the fallback below a *per-field* fallback rather than an
 * all-or-nothing one: a `palette` key written by a newer client costs the
 * palette and nothing else. The page keeps its title and its layout. Parsing
 * the object as a whole would throw all three away over one unrecognised
 * string.
 */
export function parseStorefrontRootProps(candidate: unknown): StorefrontRootProps {
	const record = candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? (candidate as Record<string, unknown>) : {}
	const shape = StorefrontRootPropsSchema.shape
	const props: Record<string, unknown> = {}
	for (const key of Object.keys(shape) as (keyof typeof shape)[]) {
		const field = shape[key]
		const parsed = field.safeParse(record[key])
		props[key] = parsed.success ? parsed.data : field.parse(undefined)
	}
	return props as StorefrontRootProps
}

/**
 * Parses an event's `content` into a renderable page.
 *
 * Partial failure is normal and non-fatal, and it now applies at two levels:
 *
 *   - **Blocks** (as before): an unknown type or a prop that fails validation
 *     drops that one block and counts it; the rest of the page still renders.
 *   - **Root props** (`title`, `theme`): a value the schema rejects — e.g. a
 *     `theme` id outside the closed set — falls back to that field's default
 *     instead of invalidating the document. A page must not go dark because one
 *     enum value on the root object was garbled; only a bad *block* should ever
 *     cost the author that block, never the whole page.
 *
 * Only a structurally wrong document is total failure: unparseable JSON, a
 * non-object top level, or a `version` this build does not understand. Those
 * return `page: null` with a reason, which the route turns into the
 * profile-page fallback rather than an error screen.
 */
export function parseStorefrontPage(raw: string | null | undefined): StorefrontParseResult {
	if (typeof raw !== 'string' || raw.trim().length === 0) {
		return { page: null, droppedBlocks: 0, error: 'Empty page document' }
	}

	let json: unknown
	try {
		json = JSON.parse(raw)
	} catch {
		return { page: null, droppedBlocks: 0, error: 'Page document is not valid JSON' }
	}

	if (typeof json !== 'object' || json === null || Array.isArray(json)) {
		return { page: null, droppedBlocks: 0, error: 'Page document does not match the expected format' }
	}
	const doc = json as Record<string, unknown>

	// The version gate stays strict and total: an incompatible document shape
	// cannot be salvaged field-by-field the way a bad block or a bad root prop
	// can, since the whole schema could have moved out from under it.
	if (doc.version !== STOREFRONT_PAGE_VERSION) {
		return { page: null, droppedBlocks: 0, error: 'Page document does not match the expected format' }
	}

	// A non-boolean `enabled` falls back to `false` (the safer reading) rather
	// than failing the document — an ambiguous "should this replace the
	// profile page" value must not resolve to "yes".
	const enabled = doc.enabled === true

	// `chrome` is parsed with the same tolerance: only the exact string
	// `'standalone'` opts the page out of the app chrome. Missing, unknown and
	// mistyped values all resolve to `'app'`, so the field can never take a
	// page dark or change how a client that predates it renders.
	const chrome: StorefrontPageChrome = doc.chrome === 'standalone' ? 'standalone' : 'app'

	const rootCandidate =
		doc.root && typeof doc.root === 'object' && !Array.isArray(doc.root) ? (doc.root as Record<string, unknown>).props : undefined
	const root = { props: parseStorefrontRootProps(rootCandidate) }

	const rawContent = Array.isArray(doc.content) ? doc.content : []

	// Truncate before validating: a hostile document should not get to spend
	// validation time proportional to its own length.
	const candidates = rawContent.slice(0, STOREFRONT_LIMITS.maxBlocks)
	const overflow = Math.max(0, rawContent.length - candidates.length)

	const content: StorefrontBlock[] = []
	let droppedBlocks = overflow

	for (const candidate of candidates) {
		const block = StorefrontBlockSchema.safeParse(candidate)
		if (block.success) {
			content.push(block.data)
		} else {
			droppedBlocks += 1
		}
	}

	return {
		page: { version: STOREFRONT_PAGE_VERSION, enabled, chrome, root, content },
		droppedBlocks,
		error: null,
	}
}

/**
 * The rule a `ProductRow` cannot express in its Zod shape: a row must have
 * something to show, whether hand-picked or list-sourced.
 *
 * The "manual ⇒ at least one product" half is here rather than a `.min(1)` on
 * `productDTags` because an omitted array defaults to `[]` before any `.min`
 * runs, while the editor writes an explicit `[]` for a freshly-added row — a
 * `.min` would reject the editor's own output without ever guarding the
 * omitted case. Reporting it here names the block, so the author fixes it in
 * the editor instead of publishing a row that renders nothing.
 */
function productRowSourceError(block: StorefrontBlock, index: number): string | null {
	if (block.type !== 'ProductRow') return null
	const label = `Block ${index + 1} (ProductRow)`
	if (block.props.source === 'list') {
		return block.props.listRef.length > 0 ? null : `${label}: Choose a list for this row, or switch it to hand-picked.`
	}
	return block.props.productDTags.length > 0 ? null : `${label}: Add at least one product, or switch the row to a list.`
}

/**
 * Validates a page the *author* is about to publish.
 *
 * Unlike `parseStorefrontPage`, this is strict: a block that would be silently
 * dropped at render time is reported as an error instead, so the author finds
 * out in the editor rather than by looking at a live page with a hole in it.
 */
export function validateStorefrontPageForPublish(page: unknown): { ok: true; page: StorefrontPage } | { ok: false; errors: string[] } {
	const envelope = StorefrontPageEnvelopeSchema.safeParse(page)
	if (!envelope.success) {
		return { ok: false, errors: envelope.error.issues.map((i) => `${i.path.join('.') || 'document'}: ${i.message}`) }
	}

	if (envelope.data.content.length > STOREFRONT_LIMITS.maxBlocks) {
		return { ok: false, errors: [`A page may contain at most ${STOREFRONT_LIMITS.maxBlocks} blocks`] }
	}

	const errors: string[] = []
	const content: StorefrontBlock[] = []

	envelope.data.content.forEach((candidate, index) => {
		const block = StorefrontBlockSchema.safeParse(candidate)
		if (block.success) {
			const sourceError = productRowSourceError(block.data, index)
			if (sourceError) {
				errors.push(sourceError)
				return
			}
			content.push(block.data)
			return
		}
		const type =
			candidate && typeof candidate === 'object' && 'type' in candidate ? String((candidate as { type: unknown }).type) : 'unknown'
		const detail = block.error.issues.map((i) => `${i.path.join('.')} ${i.message}`.trim()).join('; ')
		errors.push(`Block ${index + 1} (${type}): ${detail}`)
	})

	errors.push(...wholeScreenBlockErrors(content))
	if (errors.length > 0) return { ok: false, errors }

	return {
		ok: true,
		page: {
			version: STOREFRONT_PAGE_VERSION,
			enabled: envelope.data.enabled,
			chrome: envelope.data.chrome,
			root: envelope.data.root,
			content,
		},
	}
}
