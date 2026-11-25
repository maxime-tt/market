/**
 * `ui/lists/list-manager-view.tsx` — the user-lists manager, one view at two depths.
 *
 * The account menu mounts this as a `panel` (a compact glance under the "My Lists" row) and
 * `/lists`, the seller dashboard and the admin console mount the same component as a `screen`
 * (the management surface). The data, the mutations and the dialog wiring are the host's; this
 * component is a pure function of its props (`ui/AGENTS.md`), so the three experiences cannot
 * drift into three managers.
 *
 * Rejected items are surfaced, never silently dropped (R9): a list whose read-time admission
 * refused a coordinate carries the refusals, and the card names both the count and each failing
 * constraint. A private list the reading signer could not decrypt is labelled as unreadable
 * rather than shown as empty.
 */
import type { ListItemRejection } from '@sdk/commerce/lists'
import { Globe, ListPlus, Lock, Pencil, Trash2 } from 'lucide-react'
import { Badge } from '../primitives/badge'
import { EmptyState } from '../shared/empty-state'
import { ErrorState } from '../shared/error-state'
import { LoadingState } from '../shared/loading-state'
import { Notice } from '../shared/notice'
import { Button } from '../wrappers/button'
import { cn } from '../utils/cn'

/** The two depths the one view is mounted at: the account-menu panel, or the management screen. */
export type ListDepth = 'panel' | 'screen'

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
}

export interface ListManagerViewProps {
	lists: readonly ListCardModel[]
	depth: ListDepth
	isLoading?: boolean
	errorMessage?: string | null
	/** Create a list; the action is only rendered at `screen` depth. */
	onCreate?: () => void
	/** Edit one list; the action is only rendered at `screen` depth. */
	onEdit?: (id: string) => void
	/** Delete one list; the action is only rendered at `screen` depth. */
	onDelete?: (id: string) => void
	className?: string
}

/** Human copy for the admission parser's rejection reasons (R9). */
const REJECTION_LABEL: Record<ListItemRejection['reason'], string> = {
	'unknown-item-kind': 'unsupported item type',
	'malformed-coordinate': 'malformed address',
	'invalid-author': 'invalid author key',
	'missing-d': 'missing address id',
}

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

export function ListManagerView({
	lists,
	depth,
	isLoading = false,
	errorMessage = null,
	onCreate,
	onEdit,
	onDelete,
	className,
}: ListManagerViewProps) {
	const isPanel = depth === 'panel'
	const showActions = !isPanel && (onCreate !== undefined || onEdit !== undefined || onDelete !== undefined)

	if (isLoading) {
		return (
			<LoadingState
				label="Loading your lists…"
				variant={isPanel ? 'spinner' : 'skeleton'}
				rows={3}
				compact={isPanel}
				className={className}
			/>
		)
	}

	if (errorMessage) {
		return <ErrorState title="Could not load your lists" message={errorMessage} compact={isPanel} className={className} />
	}

	if (lists.length === 0) {
		return (
			<EmptyState
				icon={<ListPlus aria-hidden />}
				title="No lists yet"
				description="Keep products and auctions you want to find again, publicly or privately."
				action={
					!isPanel && onCreate ? (
						<Button onClick={onCreate} data-testid="list-manager-create">
							<ListPlus aria-hidden />
							Create a list
						</Button>
					) : undefined
				}
				compact={isPanel}
				className={className}
			/>
		)
	}

	return (
		<div
			data-slot="list-manager-view"
			data-depth={depth}
			className={cn(isPanel ? 'flex flex-col gap-0.5' : 'flex flex-col gap-4', className)}
		>
			{showActions && onCreate ? (
				<div className="flex items-center justify-end">
					<Button onClick={onCreate} data-testid="list-manager-create">
						<ListPlus aria-hidden />
						Create a list
					</Button>
				</div>
			) : null}

			<div className={cn(isPanel ? 'flex flex-col gap-0.5' : 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3')}>
				{lists.map((list) => (
					<div
						key={list.id}
						data-testid={`list-card-${list.id}`}
						data-visibility={list.visibility}
						className={cn(
							'flex flex-col gap-2',
							isPanel ? 'rounded-md px-2 py-1.5' : 'rounded-lg border border-border-default bg-surface-raised p-4 shadow-sm',
						)}
					>
						<div className="flex items-start justify-between gap-2">
							<div className="min-w-0">
								<p className={cn('truncate font-medium', isPanel ? 'text-xs' : 'text-sm')} data-testid={`list-card-title-${list.id}`}>
									{list.title || (list.visibility === 'private' ? 'Private list' : 'Untitled list')}
								</p>
								{!isPanel && list.description ? <p className="mt-0.5 line-clamp-2 text-xs text-text-mid">{list.description}</p> : null}
							</div>
							<VisibilityBadge visibility={list.visibility} />
						</div>

						<p className={cn('text-text-mid', isPanel ? 'text-xs' : 'text-xs')} data-testid={`list-card-count-${list.id}`}>
							{list.itemCount === 1 ? '1 item' : `${list.itemCount} items`}
						</p>

						{!list.contentReadable ? <UnreadableNotice /> : null}
						<RejectedItemsNotice rejectedItems={list.rejectedItems} />

						{showActions ? (
							<div className="flex items-center gap-2 pt-1">
								{onEdit ? (
									<Button variant="outline" size="sm" onClick={() => onEdit(list.id)} data-testid={`list-card-edit-${list.id}`}>
										<Pencil aria-hidden />
										Edit
									</Button>
								) : null}
								{onDelete ? (
									<Button variant="outline" size="sm" onClick={() => onDelete(list.id)} data-testid={`list-card-delete-${list.id}`}>
										<Trash2 aria-hidden />
										Delete
									</Button>
								) : null}
							</div>
						) : null}
					</div>
				))}
			</div>
		</div>
	)
}
