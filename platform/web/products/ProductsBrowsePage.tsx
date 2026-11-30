import { InfiniteProductListHost } from '@platform/web/products/InfiniteProductListHost'
import { Media } from '@ui/shared/media'
import { ProductFilters, defaultProductFilters, type ProductFilterState } from '@ui/products/product-filters'
import { CategoryTiles, ProductsBrowseHero, orderCategoryTiles, type CategoryTile } from '@ui/products/category-tiles'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import { PRODUCTS_BASE_PATH, categoryNameFromSlug, categoryPath, categorySlug, categoryTagFromSlug, slugify } from '@sdk/commerce/products/productUrls'
import { authStore } from '@platform/web/auth/authStore'
import { productFormActions } from '@platform/web/products/productFormStore'
import { uiActions, uiStore } from '@platform/web/app/uiStore'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { ssrTilesKey } from '@platform/web/ssr/ssrPayload'
import { Link, useNavigate } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { useMemo, useState } from 'react'
import { filterNSFWProducts, getProductCategories, getProductImages, productsQueryOptions } from '@platform/web/products/productQuery'
import { ShowTestListingsToggleHost } from '@platform/web/config/testListingsToggleHost'
import {
	getBrowseSearchProvider,
	useBrowseCategoryTiles,
	type BrowseSearchProvider,
	type IndexCategoryCounts,
} from '@platform/web/browse/browseQuery'

/**
 * ADR-0044: a headline, category tiles and the product list. The tiles are
 * built from every listing (not the filtered list) so they stay put while a
 * category is selected.
 *
 * Which read the tiles count is the browse provider's business
 * (`getBrowseSearchProvider`): the RELAY scan here, or the INDEX's own counts
 * when the host selected it (`useBrowseCategoryTiles`, one `indexOnly` request
 * that dials no relay). The tiles' shape, order and rendering are the same
 * either way.
 *
 * ADR-0047: the selected category lives in the path (`/products/<slug>`), not
 * in `?tag=`. `categorySlug` is that path segment.
 */
/** How long a server-rendered page's tiles stand in for the page's own read (the server's cache is 5 minutes). */
export const SSR_TILES_MAX_AGE_MS = 10 * 60 * 1000

/** The category tiles for a list of listings: a count and the first picture per category. */
export function buildCategoryTiles(products: readonly NostrEventLike[]): CategoryTile[] {
	const byName = new Map<string, CategoryTile>(PRODUCT_CATEGORIES.map((name) => [name, { name, count: 0 }]))
	for (const product of products) {
		const imageUrl = getProductImages(product)[0]?.[1]
		const seen = new Set<string>()
		for (const category of getProductCategories(product)) {
			const tile = category[1] ? byName.get(category[1]) : undefined
			if (!tile || seen.has(tile.name)) continue
			seen.add(tile.name)
			tile.count += 1
			if (!tile.imageUrl && imageUrl) tile.imageUrl = imageUrl
		}
	}
	return orderCategoryTiles(Array.from(byName.values()))
}

/**
 * The tiles a visitor's own read shows: the listings its list would show, so
 * NSFW ones count only when the visitor has turned them on. The server leaves
 * them out for everyone, so for a new visitor the counts agree (ADR-0048 §6b).
 */
export function visitorCategoryTiles(products: readonly NostrEventLike[], showNSFWContent: boolean): CategoryTile[] {
	return buildCategoryTiles(filterNSFWProducts([...products], showNSFWContent))
}

/**
 * The tiles the INDEX states, as this page's tiles.
 *
 * The same shape and the same ordering rule as {@link buildCategoryTiles}, read
 * from the index instead of the relays: one tile per `PRODUCT_CATEGORIES` name,
 * its count the index's own count for that category, its picture the first
 * listing image the index stated under it. A category no count named keeps its
 * zero-count tile, exactly as the relay path renders it, and a tag that names no
 * category counts for nothing.
 *
 * The counts are the service's own, measured over the documents it scanned — it
 * states the leading values per dimension, so a category below that threshold
 * reads 0 here rather than being estimated from the page.
 *
 * Both sides meet at the SLUG (`categoryNameFromSlug(slugify(tag))`): the index
 * spells its tags lowercase, so its `food & drink` and the app's
 * `Food & Drink` are one tile.
 */
export function indexCategoryTiles(index: IndexCategoryCounts): CategoryTile[] {
	const counts = new Map<string, number>()
	for (const { tag, count } of index.counts) {
		const name = categoryNameFromSlug(slugify(tag))
		if (name) counts.set(name, (counts.get(name) ?? 0) + count)
	}
	// A picture is attached only for a category the index COUNTED, so no tile can
	// show a listing its own count does not account for.
	const images = new Map<string, string>()
	for (const [tag, image] of Object.entries(index.images)) {
		const name = categoryNameFromSlug(slugify(tag))
		if (name && counts.has(name) && !images.has(name)) images.set(name, image)
	}
	return orderCategoryTiles(
		PRODUCT_CATEGORIES.map((name) => {
			const tile: CategoryTile = { name, count: counts.get(name) ?? 0 }
			const image = images.get(name)
			if (image) tile.imageUrl = image
			return tile
		}),
	)
}

/**
 * The page's tiles, by provider.
 *
 * With the index selected they are the index's own counts
 * ({@link indexCategoryTiles}), falling back to the server's snapshot while that
 * read runs — never to the relay scan the index replaces. With the local stream
 * they are exactly what they were: the server's snapshot first (ADR-0048), this
 * page's own read after it.
 */
export function categoryTilesFor(source: {
	provider: BrowseSearchProvider
	indexTiles?: CategoryTile[]
	seedTiles?: CategoryTile[]
	products?: readonly NostrEventLike[]
	showNSFWContent: boolean
}): CategoryTile[] {
	if (source.provider === 'rabbithole') return source.indexTiles ?? source.seedTiles ?? []
	return source.seedTiles ?? visitorCategoryTiles(source.products ?? [], source.showNSFWContent)
}

export function ProductsBrowsePage({ categorySlug: slug }: { categorySlug?: string }) {
	const navigate = useNavigate()
	const tag = slug ? categoryTagFromSlug(slug) : undefined
	const [filters, setFilters] = useState<ProductFilterState>(defaultProductFilters)
	// The provider is fixed before the app renders (`bootApp` applies the host's
	// config), so reading it here is stable for the page's life.
	const provider = getBrowseSearchProvider()
	const indexCounts = useBrowseCategoryTiles(provider === 'rabbithole')
	const productsQuery = useQuery({
		...productsQueryOptions(500),
		// The tiles are this scan's only consumer, and the index answers them when
		// the host selected it — so the scan is skipped rather than run for a
		// result nothing renders (on an instance whose relays hold nothing, it is
		// exactly what the tiles used to show). With the local stream it stays the
		// tiles' source, retrying every 3 seconds while it is empty (NDK wasn't
		// ready).
		enabled: provider !== 'rabbithole',
		refetchInterval: (query) => (query.state.data?.length ? false : 3000),
	})
	const products = productsQuery.data
	const { isAuthenticated } = useStore(authStore)
	const { showNSFWContent } = useStore(uiStore)
	// ADR-0048: a server-rendered page keeps the tiles the server rendered. The
	// server counts one full scan of the relays the browser reads; this page's
	// own read is whatever the relays sent first, so its counts (and with them
	// the tiles' order) differ from run to run, and swapping them in would move
	// every tile after the first paint. A snapshot older than
	// `SSR_TILES_MAX_AGE_MS` (a tab left open, then navigated) gives way to the
	// page's own read. With the index selected the snapshot only stands in until
	// the index answers: the server scans relays the index already indexes, and
	// on an instance whose relays hold nothing that snapshot is all zeroes.
	const queryClient = useQueryClient()
	const [seedTiles] = useState(() => {
		const state = queryClient.getQueryState<CategoryTile[]>(ssrTilesKey)
		return state?.data && Date.now() - state.dataUpdatedAt < SSR_TILES_MAX_AGE_MS ? state.data : undefined
	})

	const tiles = useMemo<CategoryTile[]>(
		() =>
			categoryTilesFor({
				provider,
				indexTiles: indexCounts ? indexCategoryTiles(indexCounts) : undefined,
				seedTiles,
				products,
				showNSFWContent,
			}),
		[provider, indexCounts, seedTiles, products, showNSFWContent],
	)

	const handleSelect = (selected: string | undefined) => {
		if (!selected) navigate({ to: '/products' })
		else navigate({ to: '/products/$category', params: { category: categorySlug(selected) } })
	}

	const handleStartSelling = () => {
		if (isAuthenticated) productFormActions.openCreateProductDrawer()
		else uiActions.openDialog('login')
	}

	return (
		<div className="pp-page">
			{tag && (
				// ADR-0048: Products / <Category>, as real links (the product page's breadcrumb, one level up).
				<nav className="pp-crumbs" aria-label="Breadcrumb">
					<Link to="/products" activeOptions={{ exact: true }}>
						Products
					</Link>
					<span aria-hidden="true">/</span>
					<Link to="/products/$category" params={{ category: categorySlug(tag) }} aria-current="page" className="pp-crumbs__here">
						{tag}
					</Link>
				</nav>
			)}
			<ProductsBrowseHero onStartSelling={handleStartSelling} />

			<CategoryTiles
				categories={tiles}
				active={tag}
				onSelect={handleSelect}
				hrefFor={(name) => (name ? categoryPath(name) : PRODUCTS_BASE_PATH)}
				renderImage={(src, alt) => <Media src={src} alt={alt} className="pp-tile__img" video={false} />}
			/>

			<div className="pp-section">
				<div>
					<p className="pp-kicker">{tag ? 'Category' : 'Fresh in'}</p>
					<h2 className="pp-section__title">{tag ? <em>{tag}</em> : 'Newest listings'}</h2>
				</div>
				<div className="pp-section__tools">
					{tag && (
						<Link to="/products" className="pp-btn pp-btn--small">
							Show all
						</Link>
					)}
					<ShowTestListingsToggleHost />
					<ProductFilters filters={filters} onFiltersChange={setFilters} />
				</div>
			</div>

			<InfiniteProductListHost
				scrollKey="products-page"
				chunkSize={20}
				threshold={1000}
				autoLoad={true}
				tag={tag}
				showOutOfStock={filters.showOutOfStock}
				hidePreorder={filters.hidePreorder}
				sort={filters.sort}
				country={filters.country}
			/>
		</div>
	)
}
