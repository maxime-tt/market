/**
 * `ui/lists/list-item-row.tsx` — one member of a list, as a row.
 *
 * Shared by the shelf card and the list's full-view dialog so a member looks and behaves the same
 * wherever it is shown: an 11-unit thumbnail (with the shared `Media` error fallback), the resolved
 * title, its kind or seller, and — when the host supplies one — a router link around the row body.
 *
 * The row is a wrapper (the host's `className` applies there) holding the link/span and, optionally,
 * a sibling `actions` slot. Link and actions are siblings, never nested, so the full-view dialog can
 * put move/remove buttons next to the row without nesting interactive elements.
 *
 * An unresolved member (`missing`) is shown as such and never paints its image or becomes a link:
 * the list points at a coordinate, not at a product it could not read.
 */
import type { ReactNode } from 'react'
import { ListChecks } from 'lucide-react'
import { Media } from '../shared/media'
import { cn } from '../utils/cn'

/** How well the host could resolve one listed coordinate for display. */
export type ListEditorItemStatus = 'ready' | 'loading' | 'missing'

/** One membership row. `title` is the host's resolved label; `coordinate` is the address itself. */
export interface ListEditorItemModel {
	coordinate: string
	title: string
	subtitle?: string
	status: ListEditorItemStatus
	/** The item's first image, when the host resolved one; rows show it as a thumbnail. */
	imageUrl?: string
	/** Where the item lives, when the host resolved it; a row without it is not a link. */
	href?: string
}

/**
 * The row's own classes; the host's link wrapper gets exactly these. `flex-1` is load-bearing in the
 * full view: the row body must take the whole width it can, so the trailing controls sit on the
 * row's right edge instead of trailing the text at whatever width that text happens to have.
 */
export const LIST_ITEM_ROW_CLASS = 'flex min-w-0 flex-1 items-center gap-2 rounded-md p-1.5 transition-colors hover:bg-accent'

/** Render one member row. The host supplies the router link so a click is client-side navigation. */
export type RenderItemLink = (item: ListEditorItemModel, className: string, children: ReactNode) => ReactNode

export interface ListItemRowProps {
	item: ListEditorItemModel
	renderItemLink?: RenderItemLink
	/** Trailing controls (move/remove), rendered beside the row body — never inside its link. */
	actions?: ReactNode
	className?: string
}

export function ListItemRow({ item, renderItemLink, actions, className }: ListItemRowProps) {
	const imageUrl = item.status === 'ready' ? item.imageUrl : undefined
	const body = (
		<>
			<span className="size-11 shrink-0 overflow-hidden rounded-md border border-border-default bg-surface-sunken">
				{imageUrl ? (
					<Media src={imageUrl} alt="" className="h-full w-full object-cover" fallbackClassName="bg-surface-sunken" />
				) : (
					<span className="flex h-full w-full items-center justify-center" aria-hidden>
						<ListChecks className="size-4 text-text-mid opacity-60" />
					</span>
				)}
			</span>
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm text-text-high">
					{item.status === 'missing' ? 'Unavailable item' : item.title || 'Untitled item'}
				</span>
				{item.subtitle ? <span className="block truncate text-[11px] text-text-mid">{item.subtitle}</span> : null}
			</span>
		</>
	)

	const bodyElement = renderItemLink ? renderItemLink(item, LIST_ITEM_ROW_CLASS, body) : <span className={LIST_ITEM_ROW_CLASS}>{body}</span>

	return (
		<div className={cn('flex min-w-0 items-center gap-1', className)}>
			{bodyElement}
			{actions ? <span className="flex shrink-0 items-center">{actions}</span> : null}
		</div>
	)
}
