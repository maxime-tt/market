/**
 * `ui/lists/list-manager-view.tsx` — the user's lists, as a shelf of cards.
 *
 * One view at the `/lists`, seller and admin hosts. The lists themselves sit side by side in a
 * horizontal, snapping shelf; inside a card the members are **rows** — a thumbnail, the item's
 * title, and the whole row is a link to the product or auction lot — so a card previews more of
 * what it holds than a cover mosaic could, and everything in it is reachable in one click.
 *
 * Presentational only: the host owns the read, the item resolution, the router link and the
 * delete confirm (see `platform/web/lists/ListsView.tsx`). A row is only ever rendered as a link
 * when the host resolved an `href`; an unresolved coordinate never becomes a clickable product.
 */
import type { ReactNode } from 'react'
import type { ListItemRejection } from '@sdk/commerce/lists'
import { Globe, ListChecks, ListPlus, Lock, Pencil, Trash2 } from 'lucide-react'
import type { ListEditorItemModel } from './list-editor-view'
import { formatUpdatedAt } from './relative-time'
import { Badge } from '../primitives/badge'
import { Media } from '../shared/media'
import { EmptyState } from '../shared/empty-state'
import { ErrorState } from '../shared/error-state'
import { LoadingState } from '../shared/loading-state'
import { Notice } from '../shared/notice'
import { Button } from '../wrappers/button'
import { cn } from '../utils/cn'

/** Public (`market_list`) or private (`market_list_private`) — the D9 marker class. */
export type ListVisibilityValue = 'public' | 'private'

/**
 * One list as the manager renders it. The host projects it from a `ListRecord`.
 *
 * `previewItems` is the same resolved model the editor shows, in list order; the card renders the
 * first {@link VISIBLE_ITEMS} as rows. `updatedAt` is the surviving event's `created_at`.
 */
export interface ListCardModel {
	id: string
	title: string
	description: string
	visibility: ListVisibilityValue
	itemCount: number
	/** False only for a private list whose payload the reading signer could not decrypt. */
	contentReadable: boolean
	/** Coordinates the read-time admission refused, each with its failing constraint (R9). */
	rejectedItems: readonly ListItemRejection[]
	/** The members the host resolved, in list order. */
	previewItems: readonly ListEditorItemModel[]
	/** Epoch seconds of the list's last publish. */
	updatedAt: number
}

/** Render one member row. The host supplies the router link so a click is client-side navigation. */
export type RenderItemLink = (item: ListEditorItemModel, className: string, children: ReactNode) => ReactNode

export interface ListManagerViewProps {
	lists: readonly ListCardModel[]
	isLoading?: boolean
	errorMessage?: string | null
	/** Create a list; rendered in the shelf's toolbar. */
	onCreate?: () => void
	onEdit?: (id: string) => void
	onDelete?: (id: string) => void
	/** Wrap a member row in a link. A row without this stays an inert row (no navigation to invent). */
	renderItemLink?: RenderItemLink
	className?: string
}

/** How many member rows a card shows before the rest collapse into a count. */
const VISIBLE_ITEMS = 4

/** Human copy for the admission parser's rejection reasons (R9). */
const REJECTION_LABEL: Record<ListItemRejection['reason'], string> = {
	'unknown-item-kind': 'unsupported item type',
	'malformed-coordinate': 'malformed address',
	'invalid-author': 'invalid author key',
	'missing-d': 'missing address id',
}

const CARD_CLASS =
	'group flex w-[21rem] shrink-0 snap-start flex-col rounded-xl border border-border-default bg-surface-raised p-4 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md'

const ROW_CLASS = 'flex items-center gap-2 rounded-md p-1.5 transition-colors hover:bg-accent'

/** The public/private pill. The class comes from the list event's `l` marker (D9), never a guess. */
function VisibilityBadge({ visibility }: { visibility: ListVisibilityValue }) {
	return (
		<Badge variant={visibility === 'private' ? 'secondary' : 'outline'} data-testid={`list-visibility-${visibility}`}>
			{visibility === 'private' ? <Lock aria-hidden /> : <Globe aria-hidden />}
			{visibility === 'private' ? 'Private' : 'Public'}
		</Badge>
	)
}

/** The per-card notice naming what the admission parser refused (R9). */
function RejectedItemsNotice({ rejectedItems }: { rejectedItems: readonly ListItemRejection[] }) {
	if (rejectedItems.length === 0) return null
	const constraints = [...new Set(rejectedItems.map((rejection) => REJECTION_LABEL[rejection.reason]))]
	const refused = rejectedItems.length === 1 ? 'One entry was refused' : `${rejectedItems.length} entries were refused`
	return (
		<Notice tone="warning" compact data-testid="list-rejected-notice" title={`${rejectedItems.length} item(s) not shown`}>
			{`${refused} (${constraints.join(', ')}). They stay on the list and are not rendered.`}
		</Notice>
	)
}

/** The unreadable-private-list note. A private list without a NIP-44 signer is not "empty". */
function UnreadableNotice() {
	return (
		<Notice tone="info" compact data-testid="list-unreadable-notice">
			Private list — sign in with a NIP-44 signer to read its contents.
		</Notice>
	)
}

/** One member row: its thumbnail, its title, and the host's link around both. */
function ItemRow({ item, renderItemLink }: { item: ListEditorItemModel; renderItemLink?: RenderItemLink }) {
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

	if (renderItemLink) return renderItemLink(item, ROW_CLASS, body)
	return <span className={ROW_CLASS}>{body}</span>
}

const itemCountLabel = (count: number) => (count === 1 ? '1 item' : `${count} items`)

export function ListManagerView({
	lists,
	isLoading = false,
	errorMessage = null,
	onCreate,
	onEdit,
	onDelete,
	renderItemLink,
	className,
}: ListManagerViewProps) {
	if (isLoading) return <LoadingState label="Loading your lists…" variant="skeleton" rows={3} className={className} />

	if (errorMessage) {
		return <ErrorState title="Could not load your lists" message={errorMessage} className={className} />
	}

	if (lists.length === 0) {
		return (
			<EmptyState
				icon={<ListPlus aria-hidden />}
				title="No lists yet"
				description="Keep products and auctions you want to find again, publicly or privately."
				action={
					onCreate ? (
						<Button onClick={onCreate} data-testid="list-manager-create">
							<ListPlus aria-hidden />
							Create a list
						</Button>
					) : undefined
				}
				className={className}
			/>
		)
	}

	return (
		<div data-slot="list-manager-view" className={cn('flex flex-col gap-3', className)}>
			<div className="flex items-center justify-between gap-3">
				<p className="text-sm text-text-mid" data-testid="list-manager-count">
					{lists.length === 1 ? '1 list' : `${lists.length} lists`}
				</p>
				{onCreate ? (
					<Button onClick={onCreate} data-testid="list-manager-create">
						<ListPlus aria-hidden />
						Create a list
					</Button>
				) : null}
			</div>

			<div data-slot="list-manager-shelf" className="-mx-1 flex snap-x snap-mandatory gap-4 overflow-x-auto px-1 pb-3 pt-1">
				{lists.map((list) => {
					const title = list.title || (list.visibility === 'private' ? 'Private list' : 'Untitled list')
					const items = list.contentReadable ? list.previewItems : []
					const visible = items.slice(0, VISIBLE_ITEMS)
					const hidden = items.length - visible.length

					return (
						<article key={list.id} data-testid={`list-card-${list.id}`} data-visibility={list.visibility} className={CARD_CLASS}>
							<div className="flex items-start justify-between gap-2">
								<div className="min-w-0">
									<h3 className="truncate text-sm font-semibold text-text-high" data-testid={`list-card-title-${list.id}`}>
										{title}
									</h3>
									{list.description ? <p className="mt-0.5 line-clamp-1 text-xs text-text-mid">{list.description}</p> : null}
								</div>
								<VisibilityBadge visibility={list.visibility} />
							</div>

							<ul className="mt-3 flex flex-col gap-0.5" data-testid={`list-card-items-${list.id}`}>
								{visible.map((item) => (
									<li key={item.coordinate}>
										<ItemRow item={item} renderItemLink={renderItemLink} />
									</li>
								))}

								{hidden > 0 ? (
									<li className="px-1.5 py-1 text-xs text-text-mid" data-testid={`list-card-more-${list.id}`}>
										{`+${hidden} more`}
									</li>
								) : null}

								{items.length === 0 ? (
									<li className="px-1.5 py-2 text-xs text-text-mid" data-testid={`list-card-empty-${list.id}`}>
										No items yet
									</li>
								) : null}
							</ul>

							{!list.contentReadable ? <UnreadableNotice /> : null}
							<RejectedItemsNotice rejectedItems={list.rejectedItems} />

							<div className="mt-auto flex items-center gap-2 pt-3">
								<span className="text-xs text-text-mid" data-testid={`list-card-count-${list.id}`}>
									{itemCountLabel(list.itemCount)}
								</span>
								<span className="text-xs text-text-mid" data-testid={`list-card-updated-${list.id}`}>
									{`· Updated ${formatUpdatedAt(list.updatedAt)}`}
								</span>
								<span className="ml-auto flex items-center gap-0.5">
									{onEdit ? (
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Edit ${title}`}
											onClick={() => onEdit(list.id)}
											data-testid={`list-card-edit-${list.id}`}
										>
											<Pencil aria-hidden />
										</Button>
									) : null}
									{onDelete ? (
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Delete ${title}`}
											onClick={() => onDelete(list.id)}
											data-testid={`list-card-delete-${list.id}`}
										>
											<Trash2 aria-hidden />
										</Button>
									) : null}
								</span>
							</div>
						</article>
					)
				})}
			</div>
		</div>
	)
}
