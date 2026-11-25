/**
 * `ui/lists/list-detail-view.tsx` — every member of one list, as rows, for the list's full view.
 *
 * The shelf card shows the first few members; this view is the whole list. It is presented inside a
 * dialog whose header (title, description, count, last-modified) is the dialog's own, so the body
 * here is only the scroll region's content: the error, the two notices, then the rows. There is no
 * cap — the dialog's scroll region grows with the list, so a long list is read by scrolling it.
 *
 * Membership is managed here and only here: when the host passes `onMoveItem`/`onRemoveItem`, each
 * row carries up/down/remove buttons beside its link. Controls render for `missing`/`loading` rows
 * too — the coordinate is still removable, even when its product could not be read.
 */
import type { ListItemRejection } from '@sdk/commerce/lists'
import { ChevronDown, ChevronUp, ListChecks, Trash2 } from 'lucide-react'
import { ListItemRow, type ListEditorItemModel, type RenderItemLink } from './list-item-row'
import { Notice } from '../shared/notice'

export interface ListDetailViewProps {
	items: readonly ListEditorItemModel[]
	contentReadable: boolean
	rejectedItems: readonly ListItemRejection[]
	renderItemLink?: RenderItemLink
	onMoveItem?: (from: number, to: number) => void
	onRemoveItem?: (coordinate: string) => void
	/** A membership update is in flight; move buttons are disabled while it settles. */
	busy?: boolean
	errorMessage?: string | null
	className?: string
}

/** Human copy for the admission parser's rejection reasons (R9); mirrors the card's notice. */
const REJECTION_LABEL: Record<ListItemRejection['reason'], string> = {
	'unknown-item-kind': 'unsupported item type',
	'malformed-coordinate': 'malformed address',
	'invalid-author': 'invalid author key',
	'missing-d': 'missing address id',
}

const ICON_BUTTON_CLASS = 'shrink-0 rounded-sm p-1 text-text-mid hover:text-text-high disabled:opacity-30'
const REMOVE_BUTTON_CLASS = 'shrink-0 rounded-sm p-1 text-text-mid hover:text-error'

export function ListDetailView({
	items,
	contentReadable,
	rejectedItems,
	renderItemLink,
	onMoveItem,
	onRemoveItem,
	busy = false,
	errorMessage = null,
	className,
}: ListDetailViewProps) {
	const constraints = [...new Set(rejectedItems.map((rejection) => REJECTION_LABEL[rejection.reason]))]
	const canReorder = onMoveItem !== undefined && items.length > 1

	return (
		<div data-slot="list-detail-view" className={className}>
			{errorMessage ? (
				<Notice tone="error" compact data-testid="list-detail-error" className="mb-3">
					{errorMessage}
				</Notice>
			) : null}

			{!contentReadable ? (
				<Notice tone="info" compact data-testid="list-detail-unreadable" className="mb-3">
					Private list — sign in with a NIP-44 signer to read its contents.
				</Notice>
			) : null}

			{rejectedItems.length > 0 ? (
				<Notice
					tone="warning"
					compact
					className="mb-3"
					data-testid="list-detail-rejected"
					title={`${rejectedItems.length} item(s) not shown`}
				>
					{`${rejectedItems.length === 1 ? 'One entry was refused' : `${rejectedItems.length} entries were refused`} (${constraints.join(', ')}). They stay on the list and are not rendered.`}
				</Notice>
			) : null}

			{items.length === 0 ? (
				<p className="py-6 text-center text-sm text-text-mid" data-testid="list-detail-empty">
					{contentReadable ? 'No items in this list yet.' : 'Nothing can be shown until the list is readable.'}
				</p>
			) : (
				<ul className="flex flex-col gap-0.5" data-testid="list-detail-items">
					{items.map((item, index) => {
						// The same label the row paints, so the controls' aria-labels name what they act on.
						const label = item.status === 'missing' ? 'Unavailable item' : item.title || 'Untitled item'
						const actions =
							canReorder || onRemoveItem ? (
								<>
									{canReorder ? (
										<>
											<button
												type="button"
												data-testid={`list-detail-item-up-${index}`}
												aria-label={`Move ${label} up`}
												disabled={busy || index === 0}
												onClick={() => onMoveItem?.(index, index - 1)}
												className={ICON_BUTTON_CLASS}
											>
												<ChevronUp className="size-4" />
											</button>
											<button
												type="button"
												data-testid={`list-detail-item-down-${index}`}
												aria-label={`Move ${label} down`}
												disabled={busy || index === items.length - 1}
												onClick={() => onMoveItem?.(index, index + 1)}
												className={ICON_BUTTON_CLASS}
											>
												<ChevronDown className="size-4" />
											</button>
										</>
									) : null}
									{onRemoveItem ? (
										<button
											type="button"
											data-testid={`list-detail-item-remove-${index}`}
											aria-label={`Remove ${label} from the list`}
											onClick={() => onRemoveItem(item.coordinate)}
											className={REMOVE_BUTTON_CLASS}
										>
											<Trash2 className="size-4" />
										</button>
									) : null}
								</>
							) : undefined

						return (
							<li key={item.coordinate}>
								<ListItemRow item={item} renderItemLink={renderItemLink} actions={actions} />
							</li>
						)
					})}
				</ul>
			)}

			{items.length === 0 && contentReadable ? (
				<p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-text-mid">
					<ListChecks className="size-3.5" aria-hidden />
					Add products or auctions from their pages.
				</p>
			) : null}
		</div>
	)
}
