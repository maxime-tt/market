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
import type { ListItemRejection } from '@sdk/commerce/lists'
import { ChevronRight, Globe, ListPlus, Lock, Pencil, Trash2 } from 'lucide-react'
import type { ListEditorItemModel } from './list-editor-view'
import { ListItemRow, type RenderItemLink } from './list-item-row'
import { formatUpdatedAt } from './relative-time'
import { Badge } from '../primitives/badge'
import { EmptyState } from '../shared/empty-state'
import { ErrorState } from '../shared/error-state'
import { LoadingState } from '../shared/loading-state'
import { Notice } from '../shared/notice'
import { Button } from '../wrappers/button'
import { cn } from '../utils/cn'

export type { RenderItemLink } from './list-item-row'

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

export interface ListManagerViewProps {
	lists: readonly ListCardModel[]
	isLoading?: boolean
	errorMessage?: string | null
	/** Create a list; rendered in the shelf's toolbar. */
	onCreate?: () => void
	onEdit?: (id: string) => void
	onDelete?: (id: string) => void
	/** Open a list's full view (every member, scrollable). The card title and "+N more" call it. */
	onOpen?: (id: string) => void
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

const itemCountLabel = (count: number) => (count === 1 ? '1 item' : `${count} items`)

export function ListManagerView({
	lists,
	isLoading = false,
	errorMessage = null,
	onCreate,
	onEdit,
	onDelete,
	onOpen,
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
								{onOpen ? (
									<button
										type="button"
										onClick={() => onOpen(list.id)}
										data-testid={`list-card-open-${list.id}`}
										aria-label={`View all items in ${title}`}
										className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
									>
										<h3
											className="truncate text-sm font-semibold text-text-high group-hover:underline"
											data-testid={`list-card-title-${list.id}`}
										>
											{title}
										</h3>
										{list.description ? <p className="mt-0.5 line-clamp-1 text-xs text-text-mid">{list.description}</p> : null}
									</button>
								) : (
									<div className="min-w-0">
										<h3 className="truncate text-sm font-semibold text-text-high" data-testid={`list-card-title-${list.id}`}>
											{title}
										</h3>
										{list.description ? <p className="mt-0.5 line-clamp-1 text-xs text-text-mid">{list.description}</p> : null}
									</div>
								)}
								<VisibilityBadge visibility={list.visibility} />
							</div>

							<ul className="mt-3 flex flex-col gap-0.5" data-testid={`list-card-items-${list.id}`}>
								{visible.map((item) => (
									<li key={item.coordinate}>
										<ListItemRow item={item} renderItemLink={renderItemLink} />
									</li>
								))}

								{hidden > 0 ? (
									<li>
										{onOpen ? (
											<button
												type="button"
												onClick={() => onOpen(list.id)}
												data-testid={`list-card-more-${list.id}`}
												className="w-full rounded-md px-1.5 py-1 text-left text-xs font-medium text-text-mid transition-colors hover:bg-accent hover:text-text-high"
											>
												{`+${hidden} more`}
											</button>
										) : (
											<p className="px-1.5 py-1 text-xs text-text-mid" data-testid={`list-card-more-${list.id}`}>
												{`+${hidden} more`}
											</p>
										)}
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
								{onOpen ? (
									<button
										type="button"
										onClick={() => onOpen(list.id)}
										data-testid={`list-card-count-${list.id}`}
										className="flex items-center gap-0.5 rounded-sm text-xs text-text-mid transition-colors hover:text-text-high"
										aria-label={`View all items in ${title}`}
									>
										{itemCountLabel(list.itemCount)}
										<ChevronRight className="size-3" aria-hidden />
									</button>
								) : (
									<span className="text-xs text-text-mid" data-testid={`list-card-count-${list.id}`}>
										{itemCountLabel(list.itemCount)}
									</span>
								)}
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
