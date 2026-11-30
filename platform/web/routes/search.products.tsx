import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useProductSearch } from '@platform/web/products/productQuery'
import { ProductBrowseCardHost as ProductCard } from '@platform/web/products/ProductBrowseCardHost'
import { AuctionLotsHost } from '@platform/web/browse/AuctionLotsHost'
import { useEffect, useState, useMemo } from 'react'
import { Input } from '@ui/primitives/input'
import { EmptyState } from '@ui/shared/empty-state'
import { LoadingState } from '@ui/shared/loading-state'
import { RadioGroup, RadioGroupItem } from '@ui/primitives/radio-group'
import { Label } from '@ui/primitives/label'
import { filterAndSortProductSearchResults } from '@sdk/commerce/discovery'

declare module '@tanstack/react-router' {
	interface FileRoutesByPath {
		'/search/products': {
			validateSearch: (search: Record<string, unknown>) => { q: string; sort?: string; exclude?: string }
		}
	}
}

// Define the route: /search/products?q=...
export const Route = createFileRoute('/search/products')({
	component: SearchProductsPage,
	validateSearch: (search: Record<string, unknown>) => {
		return {
			q: (search.q as string) || '',
			sort: (search.sort as string) || 'newest',
			exclude: (search.exclude as string) || '',
		}
	},
})

function SearchProductsPage() {
	const { q, sort, exclude } = Route.useSearch()
	const navigate = useNavigate()
	const [localSort, setLocalSort] = useState(sort || 'newest')
	const [localExclude, setLocalExclude] = useState(exclude || '')

	const { data: rawResults = [], isFetching, refetch } = useProductSearch(q || '', { enabled: !!q?.trim(), limit: 40 })

	// Process results: filter out excluded terms and sort
	const results = useMemo(() => {
		return filterAndSortProductSearchResults(rawResults, {
			exclude: localExclude,
			sort: localSort === 'oldest' ? 'oldest' : 'newest',
		})
	}, [rawResults, localSort, localExclude])

	// Update URL when local state changes
	const updateSearch = (newSort?: string, newExclude?: string) => {
		navigate({
			to: '/search/products',
			search: {
				q,
				sort: newSort ?? localSort,
				exclude: newExclude ?? localExclude,
			},
			replace: true,
		})
	}

	// Handle sort change
	const handleSortChange = (value: string) => {
		setLocalSort(value)
		updateSearch(value, localExclude)
	}

	// Handle exclude change
	const handleExcludeChange = (value: string) => {
		setLocalExclude(value)
		updateSearch(localSort, value)
	}

	useEffect(() => {
		// If query changes to empty, redirect to home products
		if (!q?.trim()) {
			navigate({ to: '/products' })
			return
		}
		// Proactively refetch when landing here
		refetch()
	}, [q])

	// Sync local state with URL parameters
	useEffect(() => {
		setLocalSort(sort || 'newest')
		setLocalExclude(exclude || '')
	}, [sort, exclude])

	return (
		<div className="container mx-auto px-4 py-6">
			<h1 className="font-heading text-[2rem] sm:text-[2.6rem] mb-4">
				Search results for: <span className="text-secondary">{q}</span>
			</h1>

			{/* Filter and Sort Bar */}
			<div className="bg-surface-raised border border-border-default rounded-2xl p-4 mb-6 flex flex-col sm:flex-row gap-4 items-start sm:items-center">
				{/* Sort Radio Buttons */}
				<div className="flex items-center gap-2">
					<Label className="text-sm font-medium">Sort by:</Label>
					<RadioGroup value={localSort} onValueChange={handleSortChange} className="flex gap-4">
						<div className="flex items-center space-x-2">
							<RadioGroupItem value="newest" id="newest" />
							<Label htmlFor="newest" className="text-sm">
								Newest
							</Label>
						</div>
						<div className="flex items-center space-x-2">
							<RadioGroupItem value="oldest" id="oldest" />
							<Label htmlFor="oldest" className="text-sm">
								Oldest
							</Label>
						</div>
					</RadioGroup>
				</div>

				{/* Exclude Input */}
				<div className="flex items-center gap-2 flex-1 sm:max-w-md">
					<Label htmlFor="exclude" className="text-sm font-medium whitespace-nowrap">
						Exclude terms:
					</Label>
					<Input
						id="exclude"
						type="text"
						placeholder="Enter terms to exclude..."
						value={localExclude}
						onChange={(e) => handleExcludeChange(e.target.value)}
						className="flex-1"
					/>
				</div>
			</div>
			{isFetching && results.length === 0 ? (
				<LoadingState label="Searching…" />
			) : results.length === 0 ? (
				<EmptyState title="No products found." />
			) : (
				<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
					{results.map((event) => (
						<ProductCard key={event.id} product={event} />
					))}
				</div>
			)}

			{/* Auction lots matching the same term — the lots index's own row,
			    below the product results. Nothing renders while the index is off
			    (the default), so this page is unchanged until the index is wired. */}
			<AuctionLotsHost q={q} title="Auction lots" className="mt-8" />
		</div>
	)
}
