/**
 * `ui/lists/list-manager-view.tsx` — the user's lists, as a shelf of cards.
 *
 * One view at the `/lists`, seller and admin hosts. The lists sit side by side in a horizontal,
 * snapping shelf rather than a vertical grid: a list is a cover plus a count, and a row of covers
 * reads at a glance where a stacked grid reads like a table. Each card's cover is a mosaic of the
 * item images the host resolved, so the shelf previews what is inside without opening anything.
 *
 * Presentational only: the host owns the read, the editor and the delete confirm (see
 * `platform/web/lists/ListsView.tsx`). Cards never render an unresolved coordinate as a product —
 * a coordinate the host could not place contributes no image.
 */
import type { ListItemRejection } from '@sdk/commerce/lists'
import { Globe, ListChecks, ListPlus, Lock, Pencil, Trash2 } from 'lucide-react'
import type { ListEditorItemModel } from './list-editor-view'
import { Badge } from '../primitives/badge'
import { EmptyState } from '../shared/empty-state'
import { ErrorState } from '../shared/error-state'
import { LoadingState } from '../shared/loading-state'
import { Notice } from '../shared/notice'
import { Button } from '../wrappers/button'
import { cn } from '../utils/cn'

/** Public (`market_list`) or private (`market_list_private`) — the D9 marker class. */
export type ListVisibilityValue = 'public' | 'private'

/** One list as the manager renders it. The host projects it from a `ListRecord`. */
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
	/** The members the host resolved, in list order; the cover uses their images. */
	previewItems: readonly ListEditorItemModel[]
}

export interface ListManagerViewProps {
	lists: readonly ListCardModel[]
	isLoading?: boolean
	errorMessage?: string | null
	/** Create a list; rendered in the shelf's toolbar. */
	onCreate?: () => void
	onEdit?: (id: string) => void
	onDelete?: (id: string) => void
	className?: string
}

/** How many images a card's cover shows before the count carries the rest. */
const COVER_TILES = 4

/** Human copy for the admission parser's rejection reasons (R9). */
const REJECTION_LABEL: Record<ListItemRejection['reason'], string> = {
	'unknown-item-kind': 'unsupported item type',
	'malformed-coordinate': 'malformed address',
	'invalid-author': 'invalid author key',
	'missing-d': 'missing address id',
}

const CARD_CLASS =
	'group flex w-[19rem] shrink-0 snap-start flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md'

/** The public/private pill. The class comes from the list event's `l` marker (D9), never a guess. */
function VisibilityBadge({ visibility }: { visibility: ListVisibilityValue }) {
	return (
		<Badge variant={visibility === 'private' ? 'secondary' : 'outline'} data-testid={`list-visibility-${visibility}`}>
			{visibility === 'private' ? <Lock aria-hidden /> : <Globe aria-hidden />}
			{visibility === 'private' ? 'Private' : 'Public'}
		</Badge>
	)
}

/**
 * The cover: one image full-bleed, two side by side, three or four in a 2×2 mosaic (an empty cell
 * stays surface). No images at all is a placeholder, not a broken tile.
 */
function CoverMosaic({ images }: { images: readonly string[] }) {
	if (images.length === 0) {
		return (
			<div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-surface-sunken via-surface-raised to-surface-sunken">
				<ListChecks className="size-8 text-text-mid opacity-60" aria-hidden />
			</div>
		)
	}

	const tiles = images.slice(0, COVER_TILES)
	const tileImage = (src: string, index: number) => (
		<img
			key={`${index}-${src}`}
			src={src}
			alt=""
			loading="lazy"
			decoding="async"
			data-testid="list-card-cover-image"
			className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
		/>
	)

	if (tiles.length === 1) return tileImage(tiles[0], 0)

	// Two images share the width; three or four fill a 2×2 grid (three leaves one surface cell).
	const blanks = tiles.length === 3 ? 1 : 0

	return (
		<div className={cn('grid h-full w-full gap-px bg-border-default', tiles.length === 2 ? 'grid-cols-2' : 'grid-cols-2 grid-rows-2')}>
			{tiles.map(tileImage)}
			{Array.from({ length: blanks }, (_, index) => (
				<span key={`blank-${index}`} className="bg-surface-sunken" aria-hidden />
			))}
		</div>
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
					const images = list.contentReadable
						? list.previewItems.flatMap((item) => (item.status === 'ready' && item.imageUrl ? [item.imageUrl] : []))
						: []

					return (
						<article key={list.id} data-testid={`list-card-${list.id}`} data-visibility={list.visibility} className={CARD_CLASS}>
							<div className="relative aspect-[4/3] w-full overflow-hidden bg-surface-sunken">
								<CoverMosaic images={images} />
								<div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-black/0 to-black/0" />
							</div>

							<div className="flex flex-1 flex-col gap-3 p-4">
								<div className="min-w-0">
									<h3 className="truncate text-sm font-semibold text-text-high" data-testid={`list-card-title-${list.id}`}>
										{title}
									</h3>
									{list.description ? <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-text-mid">{list.description}</p> : null}
								</div>

								{!list.contentReadable ? <UnreadableNotice /> : null}
								<RejectedItemsNotice rejectedItems={list.rejectedItems} />

								<div className="mt-auto flex items-center gap-2">
									<VisibilityBadge visibility={list.visibility} />
									<span className="text-xs text-text-mid" data-testid={`list-card-count-${list.id}`}>
										{itemCountLabel(list.itemCount)}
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
							</div>
						</article>
					)
				})}
			</div>
		</div>
	)
}
