/**
 * browse/auction-lots.tsx — the auction-lots row on the browse surfaces.
 *
 * A row of auction lots, drawn with the same anatomy as a browse-by-category
 * row (`BrowseRowHeader`: `h2` + count + `See all →` + the strong rule) and the
 * same card treatment — every lot is the ONE product card
 * (`@ui/browse/product-card`), because a lot is a listing with a bid clock, not
 * a second kind of tile. The host owns the read and the card wiring; this view
 * is props-only.
 *
 * The row renders nothing of its own when it has no cards: the host only mounts
 * it once the index has stated a page, so an empty read never leaves a headed,
 * empty section behind.
 */

import type { FC, ReactNode } from 'react'
import { cn } from '../utils/cn'
import { BrowseRowHeader } from './category-rows'

export interface AuctionLotsRowProps {
	/** The row's `h2`. */
	title: string
	/**
	 * How many lots the index matched, shown beside the title. The index states
	 * a real total (unlike the bounded kind-30402 feed), so the number is the
	 * population it names, counted in lots.
	 */
	count?: number
	/** The row's own destination (`/auctions`), which renders the title as a link. */
	seeAllHref?: string
	/** Fired by `See all →` when the caller owns the navigation instead of the link. */
	onSeeAll?: () => void
	/** The row's cards (host-rendered `ProductCard`s). */
	children?: ReactNode
	/** Extra classes for the row root. */
	className?: string
}

/**
 * The auction-lots row: header rule + four cards across, the category row's own
 * grid. The header is the shared {@link BrowseRowHeader}, so the row's anatomy
 * is written once for every browse row convention.
 */
export const AuctionLotsRow: FC<AuctionLotsRowProps> = ({ title, count, seeAllHref, onSeeAll, children, className }) => (
	<section data-slot="auction-lots-row" data-testid="widget-auction-lots-row" className={cn('mb-[18px]', className)}>
		<BrowseRowHeader
			slot="auction-row"
			title={title}
			count={count !== undefined ? { value: count, label: count === 1 ? 'lot' : 'lots' } : undefined}
			href={seeAllHref}
			onSeeAll={onSeeAll}
		/>
		<div data-slot="auction-lots-items" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[18px]">
			{children}
		</div>
	</section>
)
