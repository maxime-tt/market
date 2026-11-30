/**
 * browse/category-rows.tsx — Browse by category: rows of products grouped by
 * category (frame `V3PpdwmvGG__browse-by-category-cms-rows-1440.html`).
 *
 * The frame's row anatomy:
 * - Row header: category `h2`, a count, and a right-aligned `See all →`,
 *   closed by a `--border-strong` rule.
 * - Items: four cards across at 1440, two at tablet, one on mobile.
 *
 * The frame's card treatment is the app's ONE card treatment: **no top rule on
 * the cards** (`V3PpdwmvGG`: `.card{border-top:0;padding-top:16px}`), the 16/9
 * shot and the 14px title every other Browse card now uses too. See
 * `product-card.tsx`.
 *
 * The row header itself is written once: `BrowseRowHeader` is the one place the
 * anatomy — `h2`, count, `See all →`, strong rule — is written for a browse-by-
 * category row. The search page's scope rows (`scope-row.tsx`) are a *bounded
 * card* of their own instead: a bucket matched by a search is not a category
 * row, and rendering it with this open anatomy made it read as more results.
 *
 * The count is the row's loaded item count, and it is labelled `loaded`: the
 * Browse read is a bounded kind-30402 set, so the frame's market-wide
 * `<span>412 items</span>` is a number this app cannot measure. See
 * `platform/web/browse/browseIndexFeed.ts`.
 */

import type { FC, MouseEventHandler, ReactNode } from 'react'
import { cn } from '../utils/cn'
import { UiLink } from '../provider/UiProvider'
import { SkeletonGrid } from './skeleton-grid'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface CategoryRowProps {
	/** Category name — the row's `h2`. */
	title: string
	/**
	 * Items loaded for this category, shown next to the title. Omit it and the
	 * header renders the title alone rather than an invented count.
	 */
	count?: number
	/** Fired by the `See all →` link. */
	onSeeAll?: () => void
	/** The row's cards (host-rendered `ProductCard`s). */
	children?: ReactNode
	/** Extra classes for the row root. */
	className?: string
}

export interface CategoryRowsProps {
	/** `CategoryRow` children, in order. */
	children?: ReactNode
	/** The feed is still streaming — one shimmering placeholder row. */
	isLoading?: boolean
	/** The feed failed: say so instead of an empty section. */
	isError?: boolean
	/** Extra classes for the section root. */
	className?: string
}

// ---------------------------------------------------------------------------
// The category row header — the one row anatomy of a browse-by-category row
// ---------------------------------------------------------------------------

export interface BrowseRowHeaderProps {
	/** The row's `h2`: the category name. */
	title: string
	/** The row convention's slug, used for its slot and test-id names (`category-row`). */
	slot: string
	/**
	 * The population beside the title and the word it is counted in. Both halves
	 * are required together: `CategoryRow` says `loaded`, because its read is a
	 * bounded kind-30402 set and the frame's market-wide item count is not a
	 * number this app can measure. A bare number would be a number about nothing.
	 */
	count?: { value: number; label: string }
	/** The row's own destination, which renders the title as a link. */
	href?: string
	/** Fired by `See all →` when the caller owns the navigation instead of the link. */
	onSeeAll?: () => void
}

/**
 * Every row convention's header: `h2` + optional count + optional right-aligned
 * `See all →`, closed by a `--border-strong` rule.
 *
 * `See all →` renders when the row has somewhere to go — a handler the caller
 * owns, a link, or both — and not at all otherwise. The title links only when
 * the row's scope has its own destination; a category row does not.
 */
export const BrowseRowHeader: FC<BrowseRowHeaderProps> = ({ title, slot, count, href, onSeeAll }) => {
	const handleSeeAll: MouseEventHandler<HTMLAnchorElement> = (e) => {
		if (!onSeeAll) return
		e.preventDefault()
		onSeeAll()
	}

	return (
		<div data-slot={`${slot}-header`} className="flex items-baseline gap-3.5 pb-2 mb-3 border-b border-border-strong">
			<h2 className="font-display text-[22px] font-medium leading-[1.1] tracking-[-0.015em] text-text-high">
				{href ? (
					<UiLink href={href} className="hover:underline">
						{title}
					</UiLink>
				) : (
					title
				)}
			</h2>
			{count !== undefined && (
				<span data-slot={`${slot}-count`} className="text-xs text-text-mid tabular-nums">
					{count.value.toLocaleString('en-US')} {count.label}
				</span>
			)}
			{(onSeeAll || href) &&
				(href ? (
					<UiLink
						href={href}
						data-slot={`${slot}-see-all`}
						data-testid={`widget-${slot}-see-all-${title}`}
						className="ml-auto text-[11px] uppercase tracking-[0.12em] text-text-mid hover:text-text-high transition-colors cursor-pointer"
						onClick={handleSeeAll}
					>
						See all →
					</UiLink>
				) : (
					// No destination: a handler-only "See all →" stays a plain anchor
					// so `#` is not handed to the router as a path to resolve.
					<a
						href="#"
						data-slot={`${slot}-see-all`}
						data-testid={`widget-${slot}-see-all-${title}`}
						className="ml-auto text-[11px] uppercase tracking-[0.12em] text-text-mid hover:text-text-high transition-colors cursor-pointer"
						onClick={handleSeeAll}
					>
						See all →
					</a>
				))}
		</div>
	)
}

// ---------------------------------------------------------------------------
// Browse-by-category rows
// ---------------------------------------------------------------------------

/** One browse-by-category row: header rule + four cards across. */
export const CategoryRow: FC<CategoryRowProps> = ({ title, count, onSeeAll, children, className }) => (
	<div data-slot="category-row" data-testid={`widget-category-row-${title}`} className={cn('mb-[18px]', className)}>
		<BrowseRowHeader
			slot="category-row"
			title={title}
			count={count !== undefined ? { value: count, label: 'loaded' } : undefined}
			onSeeAll={onSeeAll}
		/>
		<div data-slot="category-row-items" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[18px]">
			{children}
		</div>
	</div>
)

/**
 * The browse-by-category section. It renders whatever rows it is given and
 * states its own read status: a placeholder row while the feed streams, one
 * honest line when the read failed, and nothing at all when every category is
 * empty (the hero above still carries the page).
 */
export const CategoryRows: FC<CategoryRowsProps> = ({ children, isLoading = false, isError = false, className }) => {
	if (isLoading) {
		return (
			<section data-slot="category-rows" data-testid="widget-category-rows" className={cn('mt-6', className)}>
				<SkeletonGrid rows={4} columns={4} />
			</section>
		)
	}

	if (isError) {
		return (
			<section data-slot="category-rows" data-testid="widget-category-rows" className={cn('mt-6', className)}>
				<p data-testid="widget-category-rows-error" className="py-6 text-sm text-text-mid">
					Categories could not be loaded — no relay answered for this read.
				</p>
			</section>
		)
	}

	return (
		<section data-slot="category-rows" data-testid="widget-category-rows" className={cn('mt-6', className)}>
			{children}
		</section>
	)
}
