/**
 * browse/scope-row.tsx — the search page's scope rows.
 *
 * A search hit is not always a product: the service also matches *populations* —
 * a seller, a collection, a category — and interleaves them with the listing
 * hits in its own order. A scope hit used to be dropped for carrying no
 * `event_id` of its own; it renders here instead, as a full-width row that says
 * whose the listings are, how many the service counted, where to see them all,
 * and shows a few of them.
 *
 * The row follows the browse-by-category row's anatomy exactly — the same
 * `BrowseRowHeader` (`category-rows.tsx`) gives it the `h2`, the count and the
 * right-aligned `See all →` over the `--border-strong` rule — so the app keeps
 * ONE row convention rather than a second one that drifts from it. The cards
 * are the app's one product card, handed in by the host.
 *
 * It is layout-agnostic: the host makes the row full-width (this component sets
 * no `col-span`, so it is the host's grid that decides), and the host hands in
 * the cards it already mapped.
 */

import type { FC, ReactNode } from 'react'
import { cn } from '../utils/cn'
import { BrowseRowHeader } from './category-rows'

export interface ScopeRowProps {
	/** Which dimension the row came from: a seller, a collection, or a category. */
	scope: 'seller' | 'collection' | 'category'
	/** The row's heading: the seller's name, the collection's title, the category's name. */
	title: string
	/** How many listings the scope holds, when the service stated one. Omit and no count renders. */
	count?: number
	/** The scope's own destination, rendered as the heading link and by `See all →`. */
	href?: string
	/** Fired by `See all →` when the caller owns the navigation instead of a link. */
	onSeeAll?: () => void
	/** The row's product cards (host-rendered). */
	children?: ReactNode
	className?: string
}

/**
 * One search-page scope row: the shared row header, then the scope's sample
 * cards.
 *
 * `count` is labelled `listings` — unlike `CategoryRow`'s `loaded`, this is the
 * population the service counted for the scope, not what this app managed to
 * read — and the row states no count at all when the service stated none.
 */
export const ScopeRow: FC<ScopeRowProps> = ({ scope, title, count, href, onSeeAll, children, className }) => (
	<div data-slot="scope-row" data-testid={`widget-scope-row-${title}`} data-scope={scope} className={cn('mb-[18px]', className)}>
		<BrowseRowHeader
			slot="scope-row"
			title={title}
			count={count !== undefined ? { value: count, label: 'listings' } : undefined}
			href={href}
			onSeeAll={onSeeAll}
		/>
		<div data-slot="scope-row-items" className="grid grid-cols-1 gap-[18px] sm:grid-cols-2 lg:grid-cols-3">
			{children}
		</div>
	</div>
)
