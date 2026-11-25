import { InfiniteProductListHost } from '@platform/web/products/InfiniteProductListHost'
import { Media } from '@ui/shared/media'
import { ProductFilters, defaultProductFilters, type ProductFilterState } from '@ui/products/product-filters'
import { CategoryTiles, ProductsBrowseHero, orderCategoryTiles, type CategoryTile } from '@ui/products/category-tiles'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import { PRODUCTS_BASE_PATH, categoryPath, categorySlug, categoryTagFromSlug } from '@sdk/commerce/products/productUrls'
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

/**
 * ADR-0044: a headline, category tiles and the product list. The tiles are
 * built from every listing (not the filtered list) so they stay put while a
 * category is selected.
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

export function ProductsBrowsePage({ categorySlug: slug }: { categorySlug?: string }) {
	const navigate = useNavigate()
	const tag = slug ? categoryTagFromSlug(slug) : undefined
	const [filters, setFilters] = useState<ProductFilterState>(defaultProductFilters)
	const productsQuery = useQuery({
		...productsQueryOptions(500),
		// Retry every 3 seconds if we got empty results (NDK wasn't ready)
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
	// page's own read.
	const queryClient = useQueryClient()
	const [seedTiles] = useState(() => {
		const state = queryClient.getQueryState<CategoryTile[]>(ssrTilesKey)
		return state?.data && Date.now() - state.dataUpdatedAt < SSR_TILES_MAX_AGE_MS ? state.data : undefined
	})

	const tiles = useMemo<CategoryTile[]>(
		() => seedTiles ?? visitorCategoryTiles(products ?? [], showNSFWContent),
		[products, seedTiles, showNSFWContent],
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
