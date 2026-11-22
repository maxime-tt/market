import type { ReactNode } from 'react'
import { cn } from '../utils/cn'

export interface CategoryTile {
	name: string
	count: number
	imageUrl?: string
}

export interface CategoryTilesProps {
	/** Categories in display order; the first one gets the large tile. */
	categories: CategoryTile[]
	/** The selected category, or undefined when showing everything. */
	active?: string
	onSelect: (name: string | undefined) => void
	renderImage?: (src: string, alt: string) => ReactNode
	className?: string
}

const slug = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/(^-|-$)/g, '')

const countLabel = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'listing' : 'listings'}`

/** Order categories by listing count (most first), keeping the given order for ties. */
export function orderCategoryTiles(categories: CategoryTile[]): CategoryTile[] {
	return categories
		.map((category, index) => ({ category, index }))
		.sort((a, b) => b.category.count - a.category.count || a.index - b.index)
		.map(({ category }) => category)
}

/** ADR-0044: category tiles for the Products page. Selecting a tile again clears it. */
export function CategoryTiles({ categories, active, onSelect, renderImage, className }: CategoryTilesProps) {
	const tile = (category: CategoryTile, big: boolean) => {
		const selected = active === category.name
		return (
			<button
				key={category.name}
				type="button"
				data-testid={`category-tile-${slug(category.name)}`}
				aria-pressed={selected}
				onClick={() => onSelect(selected ? undefined : category.name)}
				className={cn('pp-tile', big && 'pp-tile--big', selected && 'pp-tile--active')}
			>
				{category.imageUrl ? (
					(renderImage?.(category.imageUrl, category.name) ?? <img src={category.imageUrl} alt="" className="pp-tile__img" />)
				) : (
					<span className="pp-tile__blank" aria-hidden="true" />
				)}
				<span className="pp-tile__shade" aria-hidden="true" />
				<span className="pp-tile__text">
					<span className="pp-tile__name">{category.name}</span>
					<span className="pp-tile__count">{countLabel(category.count)}</span>
				</span>
			</button>
		)
	}

	const [first, ...rest] = categories
	return (
		<div className={cn('pp-tiles', className)} data-testid="category-tiles">
			{first && tile(first, true)}
			{rest.map((category) => tile(category, false))}
		</div>
	)
}

export interface ProductsBrowseHeroProps {
	onStartSelling: () => void
}

/** ADR-0044: the Products page headline. */
export function ProductsBrowseHero({ onStartSelling }: ProductsBrowseHeroProps) {
	return (
		<header className="pp-hero">
			<div>
				<p className="pp-kicker">Marketplace</p>
				<h1 className="pp-hero__title">
					Things people <em>made.</em>
				</h1>
				<p className="pp-hero__blurb">Pay in sats, straight to the seller. No middleman, no account needed to look around.</p>
			</div>
			<button type="button" onClick={onStartSelling} className="pp-btn pp-btn--pink">
				<span className="size-5 i-nostr" aria-hidden="true" />
				Start Selling
			</button>
		</header>
	)
}
