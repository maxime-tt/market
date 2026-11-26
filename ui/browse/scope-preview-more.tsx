/**
 * browse/scope-preview-more.tsx — the final tile of a scope card's preview strip.
 *
 * A scope card states a population far larger than the handful of sample
 * listings it can show. The strip therefore ends with one props-only tile that
 * says how many more the scope holds, so the card never implies it showed the
 * whole bucket. It is deliberately NOT a link: it is a statement about the
 * population, not another destination — the card's `See all →` is the way in.
 *
 * Its footprint is the preview's: 120px wide and a square, shaded block on the
 * same surface tokens the preview's shot uses, so the strip reads as one row of
 * equal tiles rather than a row of products plus a stray badge. At 120px, a
 * 1000px card's 966px strip fits seven tiles (7 × 120 + 6 × 12 = 912), the
 * intended six products plus this tile.
 */

import type { FC } from 'react'
import { cn } from '../utils/cn'

export interface ScopePreviewMoreProps {
	/** How many more items the scope states than the previews shown beside this tile. */
	more: number
	/** Extra classes for the tile. */
	className?: string
}

/**
 * The strip's closing tile: a shaded square at the preview's width that states
 * how many more the scope holds, with thousands separators. Props only, and
 * never a link.
 */
export const ScopePreviewMore: FC<ScopePreviewMoreProps> = ({ more, className }) => (
	<div
		data-slot="scope-preview-more"
		className={cn(
			'flex aspect-square w-[120px] shrink-0 items-center justify-center rounded-md border border-border-default bg-surface-sunken px-2 text-center text-xs leading-snug text-text-mid',
			className,
		)}
	>
		{`+${more.toLocaleString('en-US')} more products`}
	</div>
)
