import { ProductCardHost } from '@platform/web/products/ProductCardHost'
import { FaqPageHost } from '@platform/web/faq/FaqPageHost'
import { nip05ValidationQueryOptions, getNormalizedProfileDisplayName, useProfile } from '@platform/web/profiles/profileQuery'
import { listByCoordinateQueryOptions } from '@platform/web/lists/listQuery'
import { productsByPubkeyQueryOptions } from '@platform/web/products/productQuery'
import { LIST_PRODUCT_KIND } from '@sdk/commerce/lists'
import type { NDKEvent } from '@platform/web/readContext'
import { getReadContext } from '@platform/web/readContext'
import {
	AuctionListBlock,
	CategoriesBlock,
	FeaturedProductBlock,
	ProfileHeaderBlock,
	ProductGridBlock,
	ProductRowBlock,
	SearchBlock,
	type AuctionListBlockProps,
	type CategoriesBlockBlockProps,
	type FeaturedProductBlockProps,
	type ProfileHeaderBlockProps,
	type ProductGridBlockProps,
	type ProductRowBlockProps,
	type SearchBlockProps,
	type StorefrontDataSlots,
	type StorefrontProfileData,
} from '@ui/storefront'
import { useNavigate } from '@tanstack/react-router'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useQuery } from '@tanstack/react-query'
import { useStorefrontContext } from '@ui/storefront/StorefrontContext'
import { blockAuctionList, useAuctionBlockSource, useNowSeconds } from './auctionListRead'
import { isProductIndexEnabled, useProductIndexRead } from './productIndexRead'
import { RABBITHOLE_LIMITS } from '@platform/web/browse/rabbitholeClient'
import { isValidHexKey } from '@sdk/core/utils/utils'
import {
	AuctionBentoSlot,
	CategorySectionSlot,
	ClosingPicksSlot,
	CollectionRowSlot,
	CoverAuctionSlot,
	ProductSpreadSlot,
	TickerSlot,
} from './MagazineBlockSlots'
import type { StorefrontBlock, StorefrontPage } from '@sdk/commerce/storefront/storefrontPage'

/**
 * The platform's data-bound slot map for the storefront renderer (batch 2's
 * `StorefrontDataSlots` seam). `ui/` is props-only, so the data-bound
 * block types resolve their reads here, over the existing platform queries:
 *
 *   ProductGrid / FeaturedProduct / ProductRow → `productsByPubkeyQueryOptions` (kind 30402)
 *   ProfileHeader                              → `useProfile` (kind 0) + NIP-05 validation
 *   AuctionList                                → `createWebArenaAuctionRead` (1440 series)
 *
 * Every product read has a second source: when the instance is configured with
 * the **products index** (`BROWSE_SEARCH_PROVIDER=rabbithole`) the same rows are
 * resolved from it (`productIndexRead.ts`), because the app's own relay set is a
 * subset of where a listing is published — a picked row or a grid otherwise
 * reads as "no products" while the listing is live. The relay read is what
 * answers when the provider is off, unchanged.
 *
 * Author anchoring is the fork's security property, preserved by construction:
 * every slot takes the pubkey from `useStorefrontContext()` — the value
 * `StorefrontRenderer` sets from the *page event's* author — and never from the
 * page document. The `StorefrontPage` schema has no field that could name
 * another pubkey, so a page can only ever point its product references at the
 * author's own listing set (the `productsByPubkey` read is relay-scoped to
 * `authors: [pubkey]`, and `FeaturedProduct`/`ProductRow` match `d` tags
 * within that set).
 *
 * A missing or erroring read degrades to the props-only view's empty/error
 * state — a slot never throws its query failure into the page.
 */

/**
 * How many of one seller's listings an author-scoped grid read asks for. The
 * relay read's own bound (`fetchProductsByPubkey`'s 50), kept equal so the two
 * sources answer the same question.
 */
const AUTHOR_LISTINGS_LIMIT = 50

/** A seller's listings: the index when the instance has one, else the relay read — unchanged. */
function useAuthorListings(pubkey: string) {
	const indexEnabled = isProductIndexEnabled()
	const index = useProductIndexRead({ author: pubkey, limit: AUTHOR_LISTINGS_LIMIT, visibility: 'purchasable' })
	// The index read is the source then; the relay read stays off so the page
	// does not pay for a fan-out whose answer it will not use.
	const relay = useQuery({ ...productsByPubkeyQueryOptions(pubkey), enabled: !indexEnabled && isValidHexKey(pubkey) })
	if (indexEnabled) return { products: index.events, isLoading: index.isLoading, isError: index.isError }
	return { products: relay.data ?? null, isLoading: relay.isLoading, isError: relay.isError }
}

function ProductGridSlot(props: ProductGridBlockProps) {
	const { pubkey } = useStorefrontContext()
	const { products, isLoading, isError } = useAuthorListings(pubkey)

	return (
		<ProductGridBlock
			{...props}
			products={products ?? null}
			isLoading={isLoading}
			isError={isError}
			// The query's rows are NDKEvents; the view's callback types them as the
			// read-model shape they satisfy. The card host takes the full event.
			renderProduct={(product) => <ProductCardHost product={product as NDKEvent} />}
		/>
	)
}

function FeaturedProductSlot(props: FeaturedProductBlockProps) {
	const { pubkey } = useStorefrontContext()
	const { products, isLoading, isError } = useAuthorListings(pubkey)

	return (
		<FeaturedProductBlock
			{...props}
			products={products ?? null}
			isLoading={isLoading}
			isError={isError}
			renderProduct={(product) => <ProductCardHost product={product as NDKEvent} />}
		/>
	)
}

/**
 * A list item coordinate, split into the author and the `d` a read resolves it
 * by. Returns null for anything that is not a product coordinate — e.g. a
 * `1440:` auction item, which a v1 `ProductRow` does not render.
 */
function splitProductCoordinate(coordinate: string): { author: string; dTag: string } | null {
	const parts = coordinate.split(':')
	if (parts.length < 3 || parts[0] !== String(LIST_PRODUCT_KIND)) return null
	const author = parts[1]
	const dTag = parts.slice(2).join(':')
	return author && dTag ? { author, dTag } : null
}

/**
 * Flattens a list's admitted coordinates into what a product row's two reads
 * need: the relay filter's unique `authors` and `d` tags, and the whole
 * `30402:<author>:<d>` coordinates the products index resolves by address. A
 * list holds product and auction coordinates; a v1 row renders products only, so
 * `1440:` items are skipped — not rendered as broken cards (R9).
 */
export function productRowListSource(items: string[] | undefined): { authors: string[]; dTags: string[]; coordinates: string[] } {
	const authors = new Set<string>()
	const dTags: string[] = []
	const coordinates: string[] = []
	for (const item of items ?? []) {
		const parsed = splitProductCoordinate(item)
		if (!parsed) continue
		authors.add(parsed.author)
		if (!dTags.includes(parsed.dTag)) dTags.push(parsed.dTag)
		if (!coordinates.includes(item)) coordinates.push(item)
	}
	return { authors: [...authors], dTags, coordinates }
}

/**
 * The product row, in either source.
 *
 * **Manual** (the pre-list behaviour, unchanged): the block stores explicit `d`
 * tags of listings the editor chose, and a home page is authored by the app key
 * — which owns no listings. Resolving the row against the author's own set
 * would therefore always be empty, so the read is the explicit addresses
 * themselves: one `#d` query for exactly the tags in the document. This
 * market-wide read is ADR-0052's documented exception; the page can only show
 * what the editor named, so it is not a free-form query. It has no index
 * counterpart: a bare `d` tag is not an address (the listings index exposes no
 * `d_tag` filter, and another seller may hold the same tag), so resolving these
 * entries by term would paint an arbitrary listing — worse than an honest empty
 * row.
 *
 * **List**: the row is filled from one of the author's own public lists.
 * `listByCoordinateQueryOptions` reads that list by its `d`; its admitted
 * product coordinates become the filter (`authors` + `#d`), so the read is
 * author-scoped rather than market-wide. The block then receives the list's
 * `d` tags, exactly as if the editor had hand-picked them. When the instance has
 * the products index, those same coordinates are resolved from it — the list
 * names exact addresses and the index carries the listings this app's relays do
 * not, which is the difference between a row that renders and one that reads as
 * "this list has no products yet".
 */
function ProductRowSlot(props: ProductRowBlockProps) {
	const { pubkey } = useStorefrontContext()
	const isList = props.source === 'list'
	const indexEnabled = isProductIndexEnabled()

	const manual = useQuery({
		queryKey: ['storefront', 'product-row', props.productDTags.join(',')],
		enabled: !isList && props.productDTags.length > 0,
		queryFn: async () => {
			const context = getReadContext()
			return await context.fetch([{ kinds: [30402], '#d': props.productDTags }])
		},
	})

	// Read the author's list by the `d` in the document. `enabled` is false for
	// a manual row, so a manual row costs no extra read.
	const list = useQuery({
		...listByCoordinateQueryOptions(pubkey, props.listRef),
		enabled: isList && props.listRef.length > 0,
	})

	const { authors, dTags, coordinates } = productRowListSource(list.data?.items)

	// The list's own coordinates, resolved from the index by address.
	const index = useProductIndexRead({
		coordinates,
		limit: Math.min(RABBITHOLE_LIMITS.maxLimit, Math.max(coordinates.length, 1)),
		enabled: isList,
	})

	// The relay read of the same coordinates: author-scoped (`authors`) as well
	// as `d`-scoped, never the market-wide manual read. Off when the index is the
	// source, so the row pays for one read, not two.
	const listed = useQuery({
		queryKey: ['storefront', 'product-row-list', props.listRef, pubkey, dTags.join(',')],
		enabled: isList && !indexEnabled && dTags.length > 0,
		queryFn: async () => {
			const context = getReadContext()
			return await context.fetch([{ kinds: [30402], authors, '#d': dTags }])
		},
	})

	return (
		<ProductRowBlock
			{...props}
			// A list row hands the block the list's `d` tags, in list order, so the
			// block resolves and renders them exactly like hand-picked ones.
			productDTags={isList ? dTags : props.productDTags}
			products={(isList ? (index.events ?? listed.data ?? null) : (manual.data ?? null)) as never}
			isLoading={isList ? list.isLoading || (indexEnabled ? index.isLoading : listed.isLoading) : manual.isLoading}
			isError={isList ? list.isError || (indexEnabled ? index.isError : listed.isError) : manual.isError}
			renderProduct={(product) => <ProductCardHost product={product as NDKEvent} />}
		/>
	)
}

function ProfileHeaderSlot(props: ProfileHeaderBlockProps) {
	const { pubkey } = useStorefrontContext()
	const { data: profileData, isLoading } = useProfile(pubkey)
	const profile = profileData?.profile ?? null

	// Same rule as `Nip05BadgeHost`: validate only when an address is claimed,
	// and surface checking / verified / invalid from the validation query.
	const nip05 = profile?.nip05 ?? null
	const shouldValidate = Boolean(pubkey && nip05 && nip05.length > 0)
	const { data: isVerified, isLoading: nip05IsLoading } = useQuery({
		...nip05ValidationQueryOptions(pubkey),
		enabled: shouldValidate,
	})
	const nip05State: StorefrontProfileData['nip05State'] = !shouldValidate
		? null
		: nip05IsLoading
			? 'loading'
			: isVerified
				? 'verified'
				: 'invalid'

	const data: StorefrontProfileData | null = profile
		? {
				displayName: getNormalizedProfileDisplayName(profile),
				name: profile.name ?? null,
				picture: profile.picture ?? null,
				banner: profile.banner ?? null,
				about: profile.about ?? null,
				nip05,
				nip05State,
			}
		: null

	return <ProfileHeaderBlock {...props} profile={data} isLoading={isLoading} />
}

/**
 * The `Search` block, wired to the app's own search state.
 *
 * The block is presentational (`ui/` is props-only); the host owns the query
 * state and the navigation, and it navigates to the one URL the browse surface
 * actually reads — `/?q=` — so a page cannot invent a search destination.
 */
function SearchSlot({ placeholder, size }: SearchBlockProps) {
	const navigate = useNavigate()
	const [query, setQuery] = useState('')
	const go = () => {
		const term = query.trim()
		if (term.length === 0) return
		navigate({ to: '/', search: { q: term } })
	}
	return <SearchBlock placeholder={placeholder} size={size} query={query} onChange={setQuery} onGo={go} onClear={() => setQuery('')} />
}

/**
 * The `Categories` block. Each entry is an author-chosen label plus a key; the
 * host resolves the key to the one browse URL a category means today — a
 * keyword search — so the block stays flat and the taxonomy stays out of the
 * front end.
 */
function CategoriesSlot({ categories, title }: CategoriesBlockBlockProps) {
	const navigate = useNavigate()
	return <CategoriesBlock categories={categories} title={title} categoryToPath={(key: string) => `/?q=${encodeURIComponent(key)}`} />
}

/**
 * The auction listing.
 *
 * The read is unfiltered by author on purpose (`arenaAuctionRead` subscribes to
 * kinds, not people), and the *selection* is where the page's authority lives:
 * `mine` keeps only the page author's auctions, `picked` keeps exactly the
 * coordinates the editor wrote down. A picked auction renders with its own
 * seller on the card, so it is curation, not a claim that the page author owns
 * it.
 */
function AuctionListSlot(props: AuctionListBlockProps) {
	const { pubkey } = useStorefrontContext()
	// One source shared with the other auction blocks on the page (ADR-0028):
	// the lots index when the host selected it, else the shared relay read.
	const source = useAuctionBlockSource()
	const now = useNowSeconds()
	const selection = {
		source: props.source,
		seller: pubkey,
		coordinates: props.auctionCoordinates,
		limit: props.limit,
		now,
		sort: props.sort,
	} as const
	const selected = blockAuctionList(source, selection)

	return (
		<AuctionListBlock
			{...props}
			auctions={selected.items}
			missing={selected.missing}
			status={source.status}
			relayHealth={source.relayHealth}
			auctionHref={auctionHref}
			now={now}
		/>
	)
}

/**
 * The auction route's param is the `d` tag (`auctions.$auctionId.tsx` reads it
 * as `getAuctionId`). That surface still resolves the legacy 30408 pipeline
 * until stage 3 rewrites it onto the 1440 read, so a 1440 auction may not be
 * found there yet — the link is the right address, the destination is behind.
 */
function auctionHref(coordinate: string): string {
	const d = coordinate.split(':').slice(2).join(':')
	return `/auctions/${encodeURIComponent(d)}`
}

/**
 * Whole-screen blocks on a custom page (ADR-0062). Loaded on first use, so a
 * page without one does not download the screen. The built-in route itself
 * mounts its screen directly (`BuiltInLayoutPage`), so its first paint and
 * server render are unchanged.
 */
const LazyProductsBrowsePage = lazy(() =>
	import('@platform/web/products/ProductsBrowsePage').then((m) => ({ default: m.ProductsBrowsePage })),
)
const LazyAuctionBoard = lazy(() => import('@platform/web/auctions/AuctionsIndexScreen').then((m) => ({ default: m.AuctionsIndexScreen })))
const LazyCommunityFeed = lazy(() => import('@platform/web/community/CommunityScreen').then((m) => ({ default: m.CommunityScreen })))
const LazyPostsFeed = lazy(() => import('@platform/web/messaging/PostsScreen').then((m) => ({ default: m.PostsScreen })))
const LazyListsBrowser = lazy(() => import('@platform/web/lists/ListsScreen').then((m) => ({ default: m.ListsScreen })))
const LazyWorkshopCatalogue = lazy(() => import('@platform/web/workshop/WorkshopScreen').then((m) => ({ default: m.WorkshopScreen })))

function lazyScreen(node: ReactNode): ReactNode {
	return <Suspense fallback={<div className="min-h-[40vh]" aria-busy="true" />}>{node}</Suspense>
}

/** The slot map handed to `StorefrontRenderer` on the published-page mounts. */
export const storefrontBlockSlots: StorefrontDataSlots = {
	ProductGrid: (props) => <ProductGridSlot {...props} />,
	FeaturedProduct: (props) => <FeaturedProductSlot {...props} />,
	ProfileHeader: (props) => <ProfileHeaderSlot {...props} />,
	ProductRow: (props) => <ProductRowSlot {...props} />,
	Search: (props) => <SearchSlot {...props} />,
	Categories: (props) => <CategoriesSlot {...props} />,
	AuctionList: (props) => <AuctionListSlot {...props} />,
	Ticker: (props) => <TickerSlot {...props} />,
	CoverAuction: (props) => <CoverAuctionSlot {...props} />,
	ProductSpread: (props) => <ProductSpreadSlot {...props} />,
	CollectionRow: (props) => <CollectionRowSlot {...props} />,
	CategorySection: (props) => <CategorySectionSlot {...props} />,
	AuctionBento: (props) => <AuctionBentoSlot {...props} />,
	ClosingPicks: (props) => <ClosingPicksSlot {...props} />,
	// Whole-screen blocks (ADR-0062): the same host the built-in route mounts.
	FaqList: () => <FaqPageHost />,
	ProductBrowser: () => lazyScreen(<LazyProductsBrowsePage />),
	WorkshopCatalogue: () => lazyScreen(<LazyWorkshopCatalogue />),
	ListsBrowser: () => lazyScreen(<LazyListsBrowser />),
	PostsFeed: () => lazyScreen(<LazyPostsFeed />),
	CommunityFeed: () => lazyScreen(<LazyCommunityFeed />),
	AuctionBoard: () => lazyScreen(<LazyAuctionBoard />),
}

/**
 * The region marker the server writes around each data-bound block
 * (`platform/server/routes/pageRender.ts`: `data-ar-block`, `data-ar-block-id`,
 * `data-ar-block-placeholder`). Spelled here rather than imported: that module
 * renders with `react-dom/server`, which the client bundle must never pull in.
 */
const SERVED_REGION_SELECTOR = '[data-ar-block-placeholder="true"]'

/**
 * The slot element for a data-bound block, read out of the one slot map.
 *
 * The switch is exhaustive over the five types the server leaves as regions —
 * the same five `pageRender.ts` refuses to render — so a region can only ever
 * be filled with the component the published page would have mounted.
 */
function servedRegionElement(block: StorefrontBlock): ReactNode {
	switch (block.type) {
		case 'ProductGrid':
			return storefrontBlockSlots.ProductGrid?.(block.props) ?? null
		case 'FeaturedProduct':
			return storefrontBlockSlots.FeaturedProduct?.(block.props) ?? null
		case 'ProductRow':
			return storefrontBlockSlots.ProductRow?.(block.props) ?? null
		case 'Search':
			return storefrontBlockSlots.Search?.(block.props) ?? null
		case 'Categories':
			return storefrontBlockSlots.Categories?.(block.props) ?? null
		default:
			return null
	}
}

/**
 * Fills the served page's data-bound regions — the client half of the 7/5
 * split (`ARCHITECTURE.md` §5.5.2, `R4.3.4`).
 *
 * The server rendered the page's own data at ingest and left a region per
 * data-bound block holding that block's honest empty state. This walks those
 * regions in the served DOM, pairs each with the block the live document names
 * (`data-ar-block-id` ↔ `block.props.id` — the only identity the two share),
 * and mounts the block's slot into it as its own React root. The static
 * content is never re-rendered and never touched: React does not own it, and
 * this function only ever writes inside the regions.
 *
 * Called **after** hydration, from an effect — filling during the first commit
 * would hydrate those five subtrees against the server's empty state as
 * mismatches, which is exactly what `R4.3.4` names.
 *
 * `wrap` is the host's provider stack (query client, router context, the
 * page's author). It is a parameter rather than an import so this module stays
 * the DOM/region half and the host keeps the wiring; the region resolves its
 * reads exactly as the published page's mount does.
 *
 * Returns the teardown: every region root unmounts, leaving the server's
 * markup in place.
 */
export function fillServedPageRegions(container: HTMLElement, page: StorefrontPage, wrap: (children: ReactNode) => ReactNode): () => void {
	const roots: Root[] = []
	for (const element of container.querySelectorAll<HTMLElement>(SERVED_REGION_SELECTOR)) {
		const block = page.content.find((candidate) => candidate.props.id === element.dataset.arBlockId)
		if (!block) continue
		const root = createRoot(element)
		root.render(<>{wrap(servedRegionElement(block))}</>)
		roots.push(root)
	}

	return () => {
		for (const root of roots) root.unmount()
	}
}
