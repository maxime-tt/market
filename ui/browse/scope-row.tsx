/**
 * browse/scope-row.tsx — the search page's scope rows, as a bounded card.
 *
 * A search hit is not always a product: the service also matches *populations* —
 * a seller, a collection, a category — and interleaves them with the listing
 * hits in its own order. A scope hit used to be dropped for carrying no
 * `event_id` of its own; it renders here instead, as a full-width card that says
 * whose the listings are, how many the service counted, where to see them all,
 * and shows a few of them as small previews.
 *
 * WHY a card and not the category row's bare header: with the same open anatomy
 * as the results around it, a scope row read as more results. A visible boundary
 * (`rounded-xl border border-border-default bg-surface-raised p-4`), a seller's
 * avatar (or a glyph for a collection/category) in the header, and previews
 * deliberately smaller than the results grid's 320px product card make the
 * bucket unmistakable.
 *
 * It is layout-agnostic: the host makes the row full-width (this component sets
 * no `col-span`, so it is the host's grid that decides), and the host hands in
 * the previews it already mapped. Props only — the profile and price reads live
 * in the host.
 */

import type { FC, MouseEventHandler, ReactNode } from 'react'
import { Layers, Tag } from 'lucide-react'
import { cn } from '../utils/cn'
import { UiLink } from '../provider/UiProvider'
import { ProfileAvatarView } from '../nostr/identity'

export interface ScopeRowProps {
	/** Which dimension the row came from: a seller, a collection, or a category. */
	scope: 'seller' | 'collection' | 'category'
	/** The row's fallback heading from the wire: the seller's `display_name`/`name`/short npub, the collection's title, the category's name. */
	title: string
	/**
	 * The heading the host RESOLVED from the seller's kind-0 (`getNormalizedProfileDisplayName`).
	 * It wins over `title` when present, so a seller whose kind-0 states a name
	 * is never headed by the wire's short-npub fallback.
	 */
	name?: string
	/** The seller's resolved kind-0 picture; the tinted disc is `ProfileAvatarView`'s fallback. */
	picture?: string | null
	/** The seller's pubkey, exposed on the header for the row's identity. Sellers only. */
	pubkey?: string
	/** How many listings the scope holds, when the service stated one. Omit and no count renders. */
	count?: number
	/**
	 * The seller's DISTINCT PRODUCTS, when the service stated them. Sellers only:
	 * a seller's `count` counts listing coordinates, and a shop that publishes one
	 * listing per size inflates it (measured live: 344 listings, 25 products), so
	 * the header states both numbers, each in its own word, and never lets the
	 * listing count stand alone as if it were a product count.
	 */
	productCount?: number
	/** The scope's own destination, rendered as the heading link and by `See all →`. */
	href?: string
	/** Fired by `See all →` when the caller owns the navigation instead of a link. */
	onSeeAll?: () => void
	/** The row's previews (host-rendered `ScopePreview`s). */
	children?: ReactNode
	className?: string
}

/**
 * One search-page scope card: a bounded surface with an identity header — the
 * seller's avatar (or a glyph for a collection/category), the heading, the
 * count — `See all →` on the right, and the row's previews below.
 *
 * The header's populations are stated in their own words — `25 products · 344
 * listings` for a seller the service counted both for, `1,234 listings` for a
 * collection or category. Unlike `CategoryRow`'s `loaded` (what this app managed
 * to read), these are the populations the service counted for the scope, and the
 * card states none of them when the service stated none. `See all →` renders
 * only when the scope has somewhere to go.
 */
export const ScopeRow: FC<ScopeRowProps> = ({ scope, title, name, picture, pubkey, count, productCount, href, onSeeAll, children, className }) => {
	const heading = name ?? title
	/**
	 * The header's population: a seller's products and listings as two labelled
	 * numbers (the service counts listing coordinates, so one number alone would
	 * state variations as products), or the single population the scope means.
	 */
	const populations = [
		productCount !== undefined ? `${productCount.toLocaleString('en-US')} products` : null,
		count !== undefined ? `${count.toLocaleString('en-US')} listings` : null,
	].filter((part): part is string => part !== null)
	const handleSeeAll: MouseEventHandler<HTMLAnchorElement> = (e) => {
		if (!onSeeAll) return
		e.preventDefault()
		onSeeAll()
	}

	return (
		<section
			data-slot="scope-card"
			data-testid={`widget-scope-row-${title}`}
			data-scope={scope}
			className={cn('rounded-xl border border-border-default bg-surface-raised p-4', className)}
		>
			<header data-slot="scope-card-header" className="flex items-center gap-3 pb-3 mb-3 border-b border-border-default">
				{scope === 'seller' ? (
					<ProfileAvatarView name={heading} picture={picture} className="size-10 shrink-0 text-base font-header" />
				) : (
					<span
						data-slot="scope-card-glyph"
						className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-sunken text-text-mid"
					>
						{scope === 'collection' ? (
							<Layers className="size-5" aria-hidden="true" />
						) : (
							<Tag className="size-5" aria-hidden="true" />
						)}
					</span>
				)}
				<div data-slot="scope-card-identity" data-pubkey={pubkey} className="flex min-w-0 flex-1 items-baseline gap-2">
					<h2 className="min-w-0 truncate font-display text-base font-medium leading-tight tracking-[-0.015em] text-text-high">
						{href ? (
							<UiLink href={href} className="hover:underline">
								{heading}
							</UiLink>
						) : (
							heading
						)}
					</h2>
					{populations.length > 0 && (
						<span data-slot="scope-card-count" className="shrink-0 text-xs tabular-nums text-text-mid">
							{populations.join(' · ')}
						</span>
					)}
				</div>
				{(onSeeAll || href) && (
					<a
						href={href ?? '#'}
						data-slot="scope-card-see-all"
						data-testid={`widget-scope-row-see-all-${title}`}
						onClick={handleSeeAll}
						className="ml-auto shrink-0 text-[11px] uppercase tracking-[0.12em] text-text-mid hover:text-text-high transition-colors cursor-pointer"
					>
						See all →
					</a>
				)}
			</header>
			<div data-slot="scope-card-previews" className="flex flex-wrap gap-3">
				{children}
			</div>
		</section>
	)
}
