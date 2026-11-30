/**
 * platform/web/notifications/NotificationsView.tsx — the notification feed, one view at two depths
 * (ADR-0049 §8: a glance is a panel, an engagement is a screen; ADR-0054: the feed and its actions).
 *
 * The account menu mounts this as a panel; `/notifications` and `/dashboard/home/notifications` mount it as a
 * screen. Both render the same `NotificationFeedView` (`ui/notifications`) over the same data, so the two
 * cannot drift; `depth` only changes density. The panel is the cart drawer's size and lists every item,
 * scrolling inside the account menu (ADR-0054 §5).
 *
 * What it binds:
 * - **Items** from the feed store (`feedStore.ts`) plus queued auction wins, projected live from the active
 *   queue so the win modal and the feed cannot disagree.
 * - **Read state** from the ledger's read marks (`lastSeenFor`); the component subscribes to the ledger so a
 *   mark moving anywhere (a destination page, Mark read) re-renders it in the same tick.
 * - **Counts** — the header total is the ledger's `unseenTotal`, never a count of the feed's own (ADR-0049 §8).
 *   Chips count unread feed items per category.
 * - **Mark read** — the `readMarks` methods of the active category, through `notificationRows`.
 * - **Commands** — `confirm-order` / `mark-received`, which re-read the order before publishing
 *   (`feedCommands.ts`). The order read and publish modules load on first use.
 */
import { Link, useRouter } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { useMemo, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { AuctionWonPayload } from '@sdk/commerce/auctions/arena'
import { orderKeys } from '@sdk/core/query/queryKeyFactory'
import type { NavBadgeKey } from '@ui/nav/model'
import {
	NotificationFeedView,
	type NotificationFeedActionView,
	type NotificationFeedRowView,
} from '@ui/notifications/notification-feed-view'
import { authStore } from '@platform/web/auth/authStore'
import type { AppRouterContext } from '@platform/web/router-utils'
import { appNotificationsBinding } from './binding'
import {
	auctionWonFeedItem,
	categoryOf,
	FEED_FILTERS,
	formatRelativeTime,
	isFeedItemUnread,
	matchesFilter,
	mergeFeedItems,
	notificationActionsFor,
	presentFeedItem,
	unreadCountsByFilter,
	type FeedCategory,
	type FeedCommand,
	type FeedFilter,
	type NotificationFeedItem,
} from './feed'
import { FeedCommandRefused, runFeedCommand } from './feedCommands'
import { isMockFeedEnabled, mockFeedItems } from './devMockFeed'
import { notificationFeedStore } from './feedStore'
import { readMarks } from './readMarks'
import { appUnseenCounts, type AppUnseenCounts } from './selectors'

/** The two depths one view is mounted at. `panel` is the account menu; `screen` is `/notifications`. */
export type NotificationDepth = 'panel' | 'screen'

/**
 * One ledger family: its badge key, the destination it leads to, the derived counter it reads, the read-mark
 * action that clears it and the feed categories it belongs to. Pure data — the rows are the mapping from a
 * chip's "Mark read" to the read marks, and from a family to its screen; they are no longer rendered as a list.
 */
export interface NotificationRow {
	/** The sidebar's badge key this family feeds. */
	key: NavBadgeKey
	/** The sidebar's own label for the destination. */
	label: string
	/** Which family of the shared destination this row clears (the five auction counters). */
	description?: string
	/** The screen this counter belongs to. */
	href: string
	/** The feed categories this family's read mark covers. Purchases covers both orders and shipping (ADR-0054 §2). */
	categories: readonly FeedCategory[]
	/** Read the derived counter for this family from `appUnseenCounts`. */
	count: (counts: AppUnseenCounts) => number
	/** Zero this family's count and move its read mark — the corresponding `readMarks` method. */
	clear: () => void
}

/** The ten ledger families, one per badge key feeding the sidebar. */
export const notificationRows: readonly NotificationRow[] = [
	{
		key: 'unseenOrders',
		label: 'Sales',
		href: '/dashboard/home/sales',
		categories: ['orders'],
		count: (counts) => counts.unseenOrders,
		clear: () => readMarks.markOrdersSeen(),
	},
	{
		key: 'unseenMessages',
		label: 'Messages',
		href: '/messages',
		categories: ['messages'],
		count: (counts) => counts.unseenMessages,
		clear: () => readMarks.markMessagesSeen(),
	},
	{
		key: 'unseenPurchases',
		label: 'Your Purchases',
		href: '/purchases',
		categories: ['orders', 'shipping'],
		count: (counts) => counts.unseenPurchases,
		clear: () => readMarks.markPurchasesSeen(),
	},
	{
		key: 'unseenProductThreadComments',
		label: 'Products',
		href: '/dashboard/catalog/products',
		categories: ['products'],
		count: (counts) => counts.unseenProductComments,
		clear: () => readMarks.markProductCommentsSeen(),
	},
	{
		key: 'unseenBidUpdates',
		label: 'Bids',
		href: '/bids',
		categories: ['bids'],
		count: (counts) => counts.unseenBidUpdates,
		clear: () => readMarks.markBidUpdatesSeen(),
	},
	{
		key: 'unseenAuctionBids',
		label: 'Auctions',
		description: 'New bids',
		href: '/dashboard/catalog/auctions',
		categories: ['auctions'],
		count: (counts) => counts.unseenAuctionBids,
		clear: () => readMarks.markAuctionBidsSeen(),
	},
	{
		key: 'unseenAuctionLiveChatComments',
		label: 'Auctions',
		description: 'Live chat',
		href: '/dashboard/catalog/auctions',
		categories: ['auctions'],
		count: (counts) => counts.unseenAuctionComments,
		clear: () => readMarks.markAuctionCommentsSeen(),
	},
	{
		key: 'unseenAuctionThreadComments',
		label: 'Auctions',
		description: 'Comments',
		href: '/dashboard/catalog/auctions',
		categories: ['auctions'],
		count: (counts) => counts.unseenAuctionEventComments,
		clear: () => readMarks.markAuctionEventCommentsSeen(),
	},
	{
		key: 'unseenScheduledAuctionsNowLive',
		label: 'Auctions',
		description: 'Now live',
		href: '/dashboard/catalog/auctions',
		categories: ['auctions'],
		count: (counts) => counts.unseenAuctionLive,
		clear: () => readMarks.markAuctionLiveSeen(),
	},
	{
		key: 'unseenAuctionSettlementBegins',
		label: 'Auctions',
		description: 'Settlement begins',
		href: '/dashboard/catalog/auctions',
		categories: ['auctions'],
		count: (counts) => counts.unseenAuctionSettlementBegins,
		clear: () => readMarks.markAuctionSettlementBeginsSeen(),
	},
]

/** The ledger families a chip's "Mark read" clears. `all` clears every family. */
export function rowsForFilter(filter: FeedFilter): readonly NotificationRow[] {
	return filter === 'all' ? notificationRows : notificationRows.filter((row) => row.categories.includes(filter))
}

/** Render an in-app href through the router, carrying its query string as `search`. */
function renderRouterLink(href: string, children: ReactNode, className: string): ReactNode {
	const [path, query] = href.split('?')
	const search = query ? Object.fromEntries(new URLSearchParams(query)) : undefined
	return (
		<Link to={path} search={search as never} className={className}>
			{children}
		</Link>
	)
}

export interface NotificationsViewProps {
	/** Which depth to render: the account-menu panel, or the `/notifications` screen. */
	depth: NotificationDepth
	/** Layout classes from the mount point (the account menu stretches the feed to fill its scroll area). */
	className?: string
}

export function NotificationsView({ depth, className }: NotificationsViewProps) {
	const isPanel = depth === 'panel'
	const router = useRouter()
	const me = useStore(authStore, (state) => state.user?.pubkey ?? '')
	const feedItems = useStore(notificationFeedStore, (state) => state.items)
	const queue = useStore(appNotificationsBinding.store, (snapshot) => snapshot.active)
	// Subscribing to the ledger is what re-renders the feed when a read mark moves; the getters below read it.
	const ledger = useStore(appNotificationsBinding.store, (snapshot) => snapshot.ledger)
	const [filter, setFilter] = useState<FeedFilter>('all')
	const [pendingItemId, setPendingItemId] = useState<string | null>(null)
	const [mockFeed] = useState(isMockFeedEnabled)

	const items = useMemo(() => {
		const extra: NotificationFeedItem[] = []
		for (const notification of queue) {
			if (notification.type !== 'auction-won') continue
			const win = auctionWonFeedItem(notification.id, notification.payload as AuctionWonPayload, notification.createdAt)
			if (win) extra.push(win)
		}
		if (mockFeed) extra.push(...mockFeedItems(Math.floor(Date.now() / 1000)))
		return mergeFeedItems(feedItems, extra)
	}, [feedItems, queue, mockFeed])

	const ledgerCounts = appUnseenCounts(ledger.counts)
	const chipCounts = unreadCountsByFilter(items, readMarks)
	const visible = items.filter((item) => matchesFilter(item, filter))
	const familyCount = rowsForFilter(filter).reduce((sum, row) => sum + row.count(ledgerCounts), 0)
	const now = Math.floor(Date.now() / 1000)

	const runCommand = async (itemId: string, command: FeedCommand, orderRef: string) => {
		if (!me) {
			toast.error('Sign in to act on this order.')
			return
		}
		setPendingItemId(itemId)
		try {
			const [{ fetchOrderById }, { updateOrderStatus }] = await Promise.all([
				import('@platform/web/orders/ordersQuery'),
				import('@platform/web/orders/orderPublish'),
			])
			const result = await runFeedCommand(command, orderRef, {
				me,
				fetchOrder: (ref) => fetchOrderById(ref),
				publishStatus: ({ orderEventId, status }) => updateOrderStatus({ orderEventId, status }),
			})
			toast.success(result.published === 'confirmed' ? 'Order confirmed' : 'Order marked received')
			void (router.options.context as AppRouterContext | undefined)?.queryClient?.invalidateQueries({ queryKey: orderKeys.all })
		} catch (error) {
			if (error instanceof FeedCommandRefused) toast.error(error.message)
			else toast.error(`Could not update the order: ${error instanceof Error ? error.message : String(error)}`)
		} finally {
			setPendingItemId(null)
		}
	}

	const rows: NotificationFeedRowView[] = visible.map((item) => {
		const { title, body } = presentFeedItem(item)
		const actions: NotificationFeedActionView[] = notificationActionsFor(item).map((action) => {
			if (action.kind === 'command') {
				return {
					id: action.id,
					label: action.label,
					primary: action.primary,
					kind: 'button',
					pending: pendingItemId === item.id,
					disabled: pendingItemId !== null && pendingItemId !== item.id,
					onSelect: () => void runCommand(item.id, action.command, action.orderRef),
				}
			}
			return {
				id: action.id,
				label: action.label,
				primary: action.primary,
				kind: action.kind === 'external' ? 'external' : 'link',
				href: action.href,
			}
		})
		return {
			id: item.id,
			category: categoryOf(item),
			title,
			body: body || undefined,
			timeLabel: formatRelativeTime(item.createdAt, now),
			unread: isFeedItemUnread(item, readMarks),
			actions,
		}
	})

	return (
		<NotificationFeedView
			depth={depth}
			filters={FEED_FILTERS.map(({ id, label }) => ({ id, label, count: chipCounts[id] }))}
			activeFilter={filter}
			onFilterChange={(id) => setFilter(id as FeedFilter)}
			rows={rows}
			totalUnseen={isPanel ? undefined : ledgerCounts.unseenTotal}
			onMarkRead={() => rowsForFilter(filter).forEach((row) => row.clear())}
			markReadDisabled={chipCounts[filter] === 0 && familyCount === 0}
			renderLink={renderRouterLink}
			className={className}
		/>
	)
}
