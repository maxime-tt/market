import { InfiniteProductListHost } from '@platform/web/products/InfiniteProductListHost'
import { Media } from '@ui/shared/media'
import { ProductFilters, defaultProductFilters, type ProductFilterState } from '@ui/products/product-filters'
import { CategoryTiles, ProductsBrowseHero, orderCategoryTiles, type CategoryTile } from '@ui/products/category-tiles'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import { authStore } from '@platform/web/auth/authStore'
import { productFormActions } from '@platform/web/products/productFormStore'
import { uiActions } from '@platform/web/app/uiStore'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { useMemo, useState } from 'react'
import { z } from 'zod'
import { getProductCategories, getProductImages, productsQueryOptions } from '@platform/web/products/productQuery'
import { ShowTestListingsToggleHost } from '@platform/web/config/testListingsToggleHost'

const productsSearchSchema = z.object({
	tag: z.string().optional(),
})

export const Route = createFileRoute('/products/')({
	component: ProductsRoute,
	validateSearch: productsSearchSchema,
})

/**
 * ADR-0044: a headline, category tiles and the product list. The tiles are
 * built from every listing (not the filtered list) so they stay put while a
 * category is selected.
 */
function ProductsRoute() {
	const navigate = useNavigate()
	const { tag } = Route.useSearch()
	const [filters, setFilters] = useState<ProductFilterState>(defaultProductFilters)
	const productsQuery = useQuery({
		...productsQueryOptions(500),
		// Retry every 3 seconds if we got empty results (NDK wasn't ready)
		refetchInterval: (query) => (query.state.data?.length ? false : 3000),
	})
	const products = productsQuery.data ?? []
	const { isAuthenticated } = useStore(authStore)

	const tiles = useMemo<CategoryTile[]>(() => {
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
	}, [products])

	const handleSelect = (selected: string | undefined) => {
		if (!selected) navigate({ to: '/products' })
		else navigate({ to: '/products', search: (prev: any) => ({ ...prev, tag: selected }) })
	}

	const handleStartSelling = () => {
		if (isAuthenticated) productFormActions.openCreateProductDrawer()
		else uiActions.openDialog('login')
	}

	return (
		<div className="pp-page">
			<ProductsBrowseHero onStartSelling={handleStartSelling} />

			<CategoryTiles
				categories={tiles}
				active={tag}
				onSelect={handleSelect}
				renderImage={(src, alt) => <Media src={src} alt={alt} className="pp-tile__img" video={false} />}
			/>

			<div className="pp-section">
				<div>
					<p className="pp-kicker">{tag ? 'Category' : 'Fresh in'}</p>
					<h2 className="pp-section__title">{tag ? <em>{tag}</em> : 'Newest listings'}</h2>
				</div>
				<div className="pp-section__tools">
					{tag && (
						<button type="button" className="pp-btn pp-btn--small" onClick={() => handleSelect(undefined)}>
							Show all
						</button>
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
