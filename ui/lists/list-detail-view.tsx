/**
 * `ui/lists/list-detail-view.tsx` — every member of one list, as rows, for the list's full view.
 *
 * The shelf card shows the first few members; this view is the whole list. It is presented inside a
 * dialog whose header (title, description, count, last-modified) is the dialog's own, so the body
 * here is only the scroll region's content: the two notices, then the rows. There is no cap — the
 * dialog's scroll region grows with the list, so a long list is read by scrolling it.
 */
import type { ListItemRejection } from '@sdk/commerce/lists'
import { ListChecks } from 'lucide-react'
import type { ListEditorItemModel } from './list-editor-view'
import { ListItemRow, type RenderItemLink } from './list-item-row'
import { Notice } from '../shared/notice'

export interface ListDetailViewProps {
	items: readonly ListEditorItemModel[]
	contentReadable: boolean
	rejectedItems: readonly ListItemRejection[]
	renderItemLink?: RenderItemLink
	className?: string
}

/** Human copy for the admission parser's rejection reasons (R9); mirrors the card's notice. */
const REJECTION_LABEL: Record<ListItemRejection['reason'], string> = {
	'unknown-item-kind': 'unsupported item type',
	'malformed-coordinate': 'malformed address',
	'invalid-author': 'invalid author key',
	'missing-d': 'missing address id',
}

export function ListDetailView({ items, contentReadable, rejectedItems, renderItemLink, className }: ListDetailViewProps) {
	const constraints = [...new Set(rejectedItems.map((rejection) => REJECTION_LABEL[rejection.reason]))]

	return (
		<div data-slot="list-detail-view" className={className}>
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
					{items.map((item) => (
						<li key={item.coordinate}>
							<ListItemRow item={item} renderItemLink={renderItemLink} />
						</li>
					))}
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
