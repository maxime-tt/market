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
 * The card's body is ONE measured row of previews. The card measures its own
 * strip width and renders only as many 120px tiles as fit, never wrapping. When
 * the scope states more than the strip shows, the last slot goes to a
 * `+N more products` tile (`ScopePreviewMore`), so the card never implies it
 * showed the whole bucket. With no measurement yet — server render, static
 * render, first paint — the card assumes the widest strip (7 tiles), so the
 * server-rendered card states the full row and the client only ever narrows it.
 *
 * It is layout-agnostic: the host makes the row full-width (this component sets
 * no `col-span`, so it is the host's grid that decides), and the host hands in
 * every sample preview it already mapped; the card slices that list to its
 * measured strip. Props only — the profile and price reads live in the host.
 */

import { useEffect, useLayoutEffect, useRef, useState, type FC, type MouseEventHandler, type ReactNode } from 'react'
import { Layers, Tag } from 'lucide-react'
import { cn } from '../utils/cn'
import { UiLink } from '../provider/UiProvider'
import { ProfileAvatarView } from '../nostr/identity'
import { ScopePreviewMore } from './scope-preview-more'

/**
 * The preview tile's fixed width, in px — the same `w-[120px]` `ScopePreview` uses.
 *
 * Measured live: a 1000px card's strip is 966px wide. At 132px that fits only
 * six tiles — five products plus the closing `+N` tile; at 120px it fits seven
 * (7 × 120 + 6 × 12 = 912 ≤ 966), which is the intended six products plus the
 * `+N more products` tile.
 */
const TILE = 120
/** The strip's gap between tiles, in px — the same `gap-3` the strip applies. */
const GAP = 12
/** The strip's widest row: six product previews plus the final `+N` tile. */
const SCOPE_PREVIEW_MAX_TILES = 7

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
	/**
	 * How many listings the scope holds, when the service stated one. Omit and no count renders.
	 * It is also the placeholder's population for a collection/category and for a seller
	 * without a `productCount`.
	 */
	count?: number
	/**
	 * The seller's DISTINCT PRODUCTS, when the service stated them. Sellers only:
	 * a seller's `count` counts listing coordinates, and a shop that publishes one
	 * listing per size inflates it (measured live: 344 listings, 25 products), so
	 * the header states both numbers, each in its own word, and never lets the
	 * listing count stand alone as if it were a product count. It is also the
	 * placeholder's population for a seller, so its `+N more products` matches
	 * the header's product count.
	 */
	productCount?: number
	/** The scope's own destination, rendered as the heading link and by `See all →`. */
	href?: string
	/** Fired by `See all →` when the caller owns the navigation instead of a link. */
	onSeeAll?: () => void
	/**
	 * The row's sample previews, in the order the host wants them shown. The card
	 * slices this list to its measured strip width and spends the last slot on
	 * the `+N more products` tile when the scope states more than the strip
	 * shows, so the host hands in every sample it has and lets the card decide
	 * how many fit. The placeholder's total is `productCount ?? count`, so a
	 * seller's product population drives it while a collection's or category's
	 * single count does.
	 */
	previews: ReactNode[]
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
 *
 * The body is one measured row of at most `SCOPE_PREVIEW_MAX_TILES` tiles. The
 * card measures the strip's own width with a `ResizeObserver`; with no
 * measurement yet it assumes the widest row, so the server's markup states the
 * full strip and a static render needs no layout to be deterministic. When the
 * scope states more than the row shows, the closing tile states the remainder
 * of the same population the header named: `productCount ?? count`.
 */
export const ScopeRow: FC<ScopeRowProps> = ({
	scope,
	title,
	name,
	picture,
	pubkey,
	count,
	productCount,
	href,
	onSeeAll,
	previews,
	className,
}) => {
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

	const stripRef = useRef<HTMLDivElement | null>(null)
	// Infinity means "not measured yet": the fit formula then falls back to the
	// widest row, so a server render and a static render state the full strip.
	const [stripWidth, setStripWidth] = useState(Number.POSITIVE_INFINITY)

	// Measure before paint so a client never flashes the widest row on a narrow
	// card; the effect observes later resizes. Both bail on the server, where
	// there is no window and no ResizeObserver.
	useLayoutEffect(() => {
		if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return
		const strip = stripRef.current
		if (!strip) return
		setStripWidth(strip.clientWidth)
	}, [])

	useEffect(() => {
		if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return
		const strip = stripRef.current
		if (!strip) return
		const observer = new ResizeObserver(() => setStripWidth(strip.clientWidth))
		observer.observe(strip)
		return () => observer.disconnect()
	}, [])

	const fit = Number.isFinite(stripWidth)
		? Math.min(Math.max(Math.floor((stripWidth + GAP) / (TILE + GAP)), 2), SCOPE_PREVIEW_MAX_TILES)
		: SCOPE_PREVIEW_MAX_TILES
	// The placeholder's population must match the header's: a seller's
	// `productCount` when the service stated it (its `count` counts listing
	// coordinates), or the scope's single `count` for a collection/category.
	const total = productCount ?? count
	// A population larger than the row spends the last slot on the `+N` tile;
	// otherwise the strip shows every preview it has, up to the fit.
	const shown = total !== undefined && total > fit ? fit - 1 : Math.min(previews.length, fit)
	const shownPreviews = previews.slice(0, shown)
	const more = total !== undefined && total > shown ? total - shown : undefined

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
					href ? (
						<span
							data-slot="scope-card-see-all"
							data-testid={`widget-scope-row-see-all-${title}`}
							className="ml-auto shrink-0"
						>
							<UiLink
								href={href}
								onClick={handleSeeAll}
								className="text-[11px] uppercase tracking-[0.12em] text-text-mid hover:text-text-high transition-colors cursor-pointer"
							>
								See all →
							</UiLink>
						</span>
					) : (
						<a
							href="#"
							data-slot="scope-card-see-all"
							data-testid={`widget-scope-row-see-all-${title}`}
							onClick={handleSeeAll}
							className="ml-auto shrink-0 text-[11px] uppercase tracking-[0.12em] text-text-mid hover:text-text-high transition-colors cursor-pointer"
						>
							See all →
						</a>
					)
				)}
			</header>
			<div
				ref={stripRef}
				data-slot="scope-card-previews"
				className="flex gap-3 overflow-hidden"
			>
				{shownPreviews}
				{more !== undefined && <ScopePreviewMore more={more} />}
			</div>
		</section>
	)
}
