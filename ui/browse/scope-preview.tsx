/**
 * browse/scope-preview.tsx — one sample listing inside a search scope card.
 *
 * A scope row (a seller, a collection, a category) is a *bucket* the service
 * matched, not a result: its sample listings are there to say what the bucket
 * holds. They must therefore read as previews, never as results — this tile is
 * deliberately a fraction of the results grid's product card: a small square
 * shot, a two-line title and, when the listing states one, a muted price. No
 * seller line, no row menu, no add-to-cart, no stock note, no card chrome.
 *
 * The width is FIXED (`w-[120px]`, well under the results grid's 320px track),
 * so the strip of previews cannot stretch — a scope card therefore never looks
 * like it added columns to the results grid. Measured live: a 1000px card's
 * strip is 966px wide; at 120px it fits seven tiles (7 × 120 + 6 × 12 = 912),
 * the intended six products plus the scope's closing `+N` tile.
 *
 * Props only: the host resolves the profile and the price display, exactly as
 * it does for a result card.
 */

import type { FC } from 'react'
import { cn } from '../utils/cn'
import type { MaterialClass } from './art'
import { ProductArt } from './art'

export interface ScopePreviewProps {
	/** The listing's canonical product path — the whole tile is this anchor. */
	href: string
	/** The listing's title, clamped to two lines. */
	title: string
	/** The listing's first `image` tag. The deterministic art tile is the fallback, as on the card. */
	image?: string
	/** The amount as the app's display path resolved it. Omit it and no price renders. */
	priceLabel?: string
	/** The unit for `priceLabel` (e.g. `sats`, `USD`). */
	priceUnit?: string
	/** Material gradient class for the fallback tile — the listing's own deterministic material. */
	material?: MaterialClass
	/** Extra classes for the anchor. */
	className?: string
}

/**
 * One sample listing as a preview: square shot, two-line title, muted price.
 * Everything on it is a link target, so the whole tile opens the listing.
 */
export const ScopePreview: FC<ScopePreviewProps> = ({ href, title, image, priceLabel, priceUnit, material = 'm1', className }) => (
	<a
		data-slot="scope-preview"
		href={href}
		className={cn('group flex w-[120px] shrink-0 flex-col gap-1.5', className)}
	>
		<span
			data-slot="scope-preview-shot"
			className="block aspect-square w-full overflow-hidden rounded-md border border-border-default bg-surface-sunken"
		>
			{image ? (
				<img src={image} alt="" loading="lazy" className="size-full object-cover" />
			) : (
				<ProductArt material={material} ratio="1/1" className="size-full rounded-none border-0" />
			)}
		</span>
		<span data-slot="scope-preview-title" className="line-clamp-2 text-xs leading-snug text-text-high group-hover:underline">
			{title}
		</span>
		{priceLabel !== undefined && (
			<span data-slot="scope-preview-price" className="text-[11px] tabular-nums text-text-mid">
				{priceLabel}
				{priceUnit ? ` ${priceUnit}` : ''}
			</span>
		)}
	</a>
)
