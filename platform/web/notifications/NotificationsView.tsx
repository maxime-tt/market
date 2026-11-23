/**
 * platform/web/notifications/NotificationsView.tsx — the notifications ledger, one view at two depths
 * (ADR-0049 §8: a glance is a panel, an engagement is a screen).
 *
 * The account menu opens this as a panel; `/notifications` mounts the same component as a screen. The rows,
 * the counts and the clear behaviour are identical at both depths — `depth` only changes the density — so the
 * two surfaces cannot drift into two lists. Every count is the derived counter the sidebar badge already
 * reads (`appUnseenCounts`), and every Clear is the `readMarks` method that family already pairs with; this
 * view adds no counter of its own.
 *
 * It is data-bound (`platform/web/`): the ledger is read live through the shared binding, so a Clear updates
 * the sidebar's badge in the same tick. The row table and the `count` functions are pure data so they can be
 * unit-tested without React or a store.
 *
 * The row labels are the sidebar's own item titles, so the two surfaces name the same destination the same
 * way. The five auction counters share one destination ("Auctions"), so each carries a `description` naming
 * the family it clears.
 */
import { Link } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import type { NavBadgeKey } from '@ui/nav/model'
import { cn } from '@ui/utils/cn'
import { appNotificationsBinding } from './binding'
import { readMarks } from './readMarks'
import { appUnseenCounts, type AppUnseenCounts } from './selectors'

/** The two depths one view is mounted at. `panel` is the account menu; `screen` is `/notifications`. */
export type NotificationDepth = 'panel' | 'screen'

/**
 * One ledger row: a badge key, the destination it leads to, the derived counter it reads and the read-mark
 * action that clears it. Pure data — `count` takes the derived counters so it never touches React or a store.
 */
export interface NotificationRow {
	/** The sidebar's badge key this row surfaces. */
	key: NavBadgeKey
	/** The sidebar's own label for the destination, so the two surfaces name it the same way. */
	label: string
	/** Which family of the shared destination this row clears (the five auction counters). */
	description?: string
	/** The screen this counter belongs to. */
	href: string
	/** Read the derived counter for this family from `appUnseenCounts`. */
	count: (counts: AppUnseenCounts) => number
	/** Zero this family's count and move its read mark — the corresponding `readMarks` method. */
	clear: () => void
}

/**
 * The ten ledger rows, one per badge key feeding the sidebar. Exported so the mapping (counter → screen →
 * read mark) can be asserted directly, without rendering.
 */
export const notificationRows: readonly NotificationRow[] = [
	{
		key: 'unseenOrders',
		label: 'Sales',
		href: '/dashboard/sales/sales',
		count: (counts) => counts.unseenOrders,
		clear: () => readMarks.markOrdersSeen(),
	},
	{
		key: 'unseenMessages',
		label: 'Messages',
		href: '/messages',
		count: (counts) => counts.unseenMessages,
		clear: () => readMarks.markMessagesSeen(),
	},
	{
		key: 'unseenPurchases',
		label: 'Your Purchases',
		href: '/purchases',
		count: (counts) => counts.unseenPurchases,
		clear: () => readMarks.markPurchasesSeen(),
	},
	{
		key: 'unseenProductThreadComments',
		label: 'Products',
		href: '/dashboard/products/products',
		count: (counts) => counts.unseenProductComments,
		clear: () => readMarks.markProductCommentsSeen(),
	},
	{
		key: 'unseenBidUpdates',
		label: 'Bids',
		href: '/bids',
		count: (counts) => counts.unseenBidUpdates,
		clear: () => readMarks.markBidUpdatesSeen(),
	},
	{
		key: 'unseenAuctionBids',
		label: 'Auctions',
		description: 'New bids',
		href: '/dashboard/products/auctions',
		count: (counts) => counts.unseenAuctionBids,
		clear: () => readMarks.markAuctionBidsSeen(),
	},
	{
		key: 'unseenAuctionLiveChatComments',
		label: 'Auctions',
		description: 'Live chat',
		href: '/dashboard/products/auctions',
		count: (counts) => counts.unseenAuctionComments,
		clear: () => readMarks.markAuctionCommentsSeen(),
	},
	{
		key: 'unseenAuctionThreadComments',
		label: 'Auctions',
		description: 'Comments',
		href: '/dashboard/products/auctions',
		count: (counts) => counts.unseenAuctionEventComments,
		clear: () => readMarks.markAuctionEventCommentsSeen(),
	},
	{
		key: 'unseenScheduledAuctionsNowLive',
		label: 'Auctions',
		description: 'Now live',
		href: '/dashboard/products/auctions',
		count: (counts) => counts.unseenAuctionLive,
		clear: () => readMarks.markAuctionLiveSeen(),
	},
	{
		key: 'unseenAuctionSettlementBegins',
		label: 'Auctions',
		description: 'Settlement begins',
		href: '/dashboard/products/auctions',
		count: (counts) => counts.unseenAuctionSettlementBegins,
		clear: () => readMarks.markAuctionSettlementBeginsSeen(),
	},
]

export interface NotificationsViewProps {
	/** Which depth to render: the account-menu panel, or the `/notifications` screen. */
	depth: NotificationDepth
}

/**
 * The ten ledger rows. Reads the shared ledger live; renders every row, dims a zero row and disables its
 * Clear. `unseenTotal` is the only aggregate shown, and only on the screen.
 */
export function NotificationsView({ depth }: NotificationsViewProps) {
	const ledgerCounts = useStore(appNotificationsBinding.store, (snapshot) => snapshot.ledger.counts)
	const counts = appUnseenCounts(ledgerCounts)
	const isPanel = depth === 'panel'

	return (
		<div data-slot="notifications-view" data-depth={depth} className={cn('w-full', isPanel ? 'flex flex-col gap-0.5' : 'flex flex-col')}>
			{!isPanel && (
				<div className="flex items-center justify-between border-b border-border-default px-3 py-2 text-xs uppercase tracking-wide text-text-mid">
					<span>Unseen</span>
					<span className="tabular-nums" data-testid="notifications-total">
						{counts.unseenTotal}
					</span>
				</div>
			)}
			{notificationRows.map((row) => {
				const value = row.count(counts)
				const empty = value <= 0
				return (
					<div
						key={row.key}
						data-testid={`notification-row-${row.key}`}
						data-empty={empty ? 'true' : 'false'}
						className={cn(
							'flex items-center gap-2',
							isPanel ? 'rounded-md px-2 py-1.5' : 'border-b border-border-default px-3 py-2.5 last:border-b-0',
							empty && 'opacity-50',
						)}
					>
						<Link
							to={row.href}
							data-testid={`notification-link-${row.key}`}
							className="min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
						>
							<span className={cn('block truncate text-text-high', isPanel ? 'text-xs' : 'text-sm')}>{row.label}</span>
							{row.description && <span className="block truncate text-xs text-text-mid">{row.description}</span>}
						</Link>
						<span
							className={cn('shrink-0 tabular-nums text-text-mid', isPanel ? 'text-xs' : 'text-sm')}
							data-testid={`notification-count-${row.key}`}
						>
							{value}
						</span>
						<button
							type="button"
							disabled={empty}
							onClick={row.clear}
							data-testid={`notification-clear-${row.key}`}
							className={cn(
								'shrink-0 rounded-md border border-border-default px-2 py-0.5 text-xs text-text-mid transition-colors hover:bg-fill-ink hover:text-on-fill-ink disabled:cursor-not-allowed disabled:opacity-40',
								isPanel && 'px-1.5 text-[10px]',
							)}
						>
							Clear
						</button>
					</div>
				)
			})}
		</div>
	)
}
