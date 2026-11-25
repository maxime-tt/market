/**
 * `ui/lists/list-item-row.tsx` — one member of a list, as a row.
 *
 * Shared by the shelf card and the list's full-view dialog so a member looks and behaves the same
 * wherever it is shown: an 11-unit thumbnail (with the shared `Media` error fallback), the resolved
 * title, its kind or seller, and — when the host supplies one — a router link around the whole row.
 *
 * An unresolved member (`missing`) is shown as such and never paints its image or becomes a link:
 * the list points at a coordinate, not at a product it could not read.
 */
import type { ReactNode } from 'react'
import { ListChecks } from 'lucide-react'
import type { ListEditorItemModel } from './list-editor-view'
import { Media } from '../shared/media'
import { cn } from '../utils/cn'

/** The row's own classes; the host's link wrapper gets exactly these, so the hit area matches. */
export const LIST_ITEM_ROW_CLASS = 'flex items-center gap-2 rounded-md p-1.5 transition-colors hover:bg-accent'

/** Render one member row. The host supplies the router link so a click is client-side navigation. */
export type RenderItemLink = (item: ListEditorItemModel, className: string, children: ReactNode) => ReactNode

export interface ListItemRowProps {
	item: ListEditorItemModel
	renderItemLink?: RenderItemLink
	className?: string
}

export function ListItemRow({ item, renderItemLink, className }: ListItemRowProps) {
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

	const rowClassName = cn(LIST_ITEM_ROW_CLASS, className)
	if (renderItemLink) return renderItemLink(item, rowClassName, body)
	return <span className={rowClassName}>{body}</span>
}
