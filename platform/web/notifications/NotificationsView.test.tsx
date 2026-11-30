/**
 * platform/web/notifications/NotificationsView.test.tsx — the notification feed mounted at two depths
 * (ADR-0049 §8, ADR-0054), and the ledger-family table its "Mark read" clears through.
 *
 * `readMarks` is replaced with a recorder whose getters return one controllable mark: the unit under test is
 * the mapping (family → screen → read mark → feed category) and the feed's rendering, and the real read-state
 * layer reaches localStorage, which is I/O. The binding's ledger store and the feed store are the real ones —
 * a test writes into them exactly as the monitor does — so the render exercises the same live read the
 * account menu and `/notifications` use.
 */

import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { NavBadgeKey } from '@ui/nav/model'
import type { AppUnseenCounts } from './selectors'

// ---------------------------------------------------------------------------
// The read-state seam
// ---------------------------------------------------------------------------

/** The read-mark methods, in call order. */
const readMarkCalls: string[] = []
/** The one mark every getter returns: items newer than this are unread. */
let markAt = 0

mock.module('./readMarks', () => ({
	readMarks: {
		markOrdersSeen: () => readMarkCalls.push('markOrdersSeen'),
		markMessagesSeen: () => readMarkCalls.push('markMessagesSeen'),
		markPurchasesSeen: () => readMarkCalls.push('markPurchasesSeen'),
		markAuctionBidsSeen: () => readMarkCalls.push('markAuctionBidsSeen'),
		markAuctionCommentsSeen: () => readMarkCalls.push('markAuctionCommentsSeen'),
		markAuctionEventCommentsSeen: () => readMarkCalls.push('markAuctionEventCommentsSeen'),
		markProductCommentsSeen: () => readMarkCalls.push('markProductCommentsSeen'),
		markAuctionLiveSeen: () => readMarkCalls.push('markAuctionLiveSeen'),
		markAuctionSettlementBeginsSeen: () => readMarkCalls.push('markAuctionSettlementBeginsSeen'),
		markBidUpdatesSeen: () => readMarkCalls.push('markBidUpdatesSeen'),
		getLastSeenOrders: () => markAt,
		getLastSeenForConversation: () => markAt,
		getLastSeenPurchases: () => markAt,
		getLastSeenAuctionBids: () => markAt,
		getLastSeenAuctionComments: () => markAt,
		getLastSeenAuctionEventComments: () => markAt,
		getLastSeenProductComments: () => markAt,
		getLastSeenAuctionLive: () => markAt,
		getLastSeenAuctionSettlementBegins: () => markAt,
		getLastSeenBidUpdates: () => markAt,
	},
}))

afterAll(() => {
	mock.restore()
})

// Dynamic on purpose: the `mock.module` registration must be in place before `./NotificationsView` resolves
// its imports, and static imports are hoisted above it (the repository's established pattern).
const { notificationRows, NotificationsView, rowsForFilter } = await import('./NotificationsView')
const { appNotificationsBinding } = await import('./binding')
const { notificationFeedActions } = await import('./feedStore')
type NotificationFeedItem = import('./feed').NotificationFeedItem

/** Every counter distinct, so a row reading the wrong field cannot pass. */
const distinctCounts: AppUnseenCounts = {
	unseenOrders: 1,
	unseenMessages: 2,
	unseenPurchases: 3,
	unseenAuctionBids: 4,
	unseenAuctionComments: 5,
	unseenAuctionEventComments: 6,
	unseenProductComments: 7,
	unseenAuctionLive: 8,
	unseenAuctionSettlementBegins: 9,
	unseenBidUpdates: 10,
	unseenByConversation: {},
	unseenTotal: 55,
}

/** key, the derived counter it must read, the readMarks method it must clear with, its screen. */
type ExpectedRow = readonly [rowKey: NavBadgeKey, count: number, clear: string, href: string]

const EXPECTED_ROWS: ReadonlyArray<ExpectedRow> = [
	['unseenOrders', 1, 'markOrdersSeen', '/dashboard/home/sales'],
	['unseenMessages', 2, 'markMessagesSeen', '/messages'],
	['unseenPurchases', 3, 'markPurchasesSeen', '/purchases'],
	['unseenProductThreadComments', 7, 'markProductCommentsSeen', '/dashboard/catalog/products'],
	['unseenBidUpdates', 10, 'markBidUpdatesSeen', '/bids'],
	['unseenAuctionBids', 4, 'markAuctionBidsSeen', '/dashboard/catalog/auctions'],
	['unseenAuctionLiveChatComments', 5, 'markAuctionCommentsSeen', '/dashboard/catalog/auctions'],
	['unseenAuctionThreadComments', 6, 'markAuctionEventCommentsSeen', '/dashboard/catalog/auctions'],
	['unseenScheduledAuctionsNowLive', 8, 'markAuctionLiveSeen', '/dashboard/catalog/auctions'],
	['unseenAuctionSettlementBegins', 9, 'markAuctionSettlementBeginsSeen', '/dashboard/catalog/auctions'],
]

function rowFor(key: string) {
	const row = notificationRows.find((candidate) => candidate.key === key)
	if (!row) throw new Error(`no notification row for key "${key}"`)
	return row
}

beforeEach(() => {
	readMarkCalls.length = 0
	markAt = 0
	notificationFeedActions.clear()
})

// ---------------------------------------------------------------------------
// The row table
// ---------------------------------------------------------------------------

describe('notificationRows', () => {
	test('is exactly ten rows, one per badge key feeding the sidebar', () => {
		expect(notificationRows).toHaveLength(10)
		expect(notificationRows.map((row) => row.key)).toEqual(EXPECTED_ROWS.map(([key]) => key))
	})

	test('each row reads its own derived counter', () => {
		for (const [key, count] of EXPECTED_ROWS) {
			expect(rowFor(key).count(distinctCounts)).toBe(count)
		}
	})

	test('each row clears through its matching readMarks method', () => {
		for (const [key, , method] of EXPECTED_ROWS) {
			rowFor(key).clear()
			expect(readMarkCalls.at(-1)).toBe(method)
		}
		expect(readMarkCalls).toHaveLength(EXPECTED_ROWS.length)
	})

	test('each row points at the screen its counter belongs to', () => {
		for (const [key, , , href] of EXPECTED_ROWS) {
			expect(rowFor(key).href).toBe(href)
		}
	})

	test('each family names the feed categories its read mark covers; purchases covers orders and shipping', () => {
		expect(rowFor('unseenOrders').categories).toEqual(['orders'])
		expect(rowFor('unseenPurchases').categories).toEqual(['orders', 'shipping'])
		expect(rowFor('unseenMessages').categories).toEqual(['messages'])
		expect(rowFor('unseenBidUpdates').categories).toEqual(['bids'])
		expect(rowFor('unseenProductThreadComments').categories).toEqual(['products'])
		expect(notificationRows.filter((row) => row.categories.includes('auctions'))).toHaveLength(5)
	})

	test('a chip clears exactly its families; All clears every family', () => {
		expect(rowsForFilter('all')).toHaveLength(10)
		expect(rowsForFilter('shipping').map((row) => row.key)).toEqual(['unseenPurchases'])
		expect(rowsForFilter('orders').map((row) => row.key)).toEqual(['unseenOrders', 'unseenPurchases'])
		expect(rowsForFilter('auctions')).toHaveLength(5)
	})

	test('uses the sidebar labels, disambiguating the five auction counters by description', () => {
		expect(rowFor('unseenOrders').label).toBe('Sales')
		expect(rowFor('unseenMessages').label).toBe('Messages')
		expect(rowFor('unseenPurchases').label).toBe('Your Purchases')
		expect(rowFor('unseenProductThreadComments').label).toBe('Products')
		expect(rowFor('unseenBidUpdates').label).toBe('Bids')
		const auctions = notificationRows.filter((row) => row.href === '/dashboard/catalog/auctions')
		expect(auctions).toHaveLength(5)
		expect(auctions.every((row) => row.label === 'Auctions')).toBe(true)
		expect(auctions.map((row) => row.description)).toEqual(['New bids', 'Live chat', 'Comments', 'Now live', 'Settlement begins'])
	})
})

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

const SELLER = 'b'.repeat(64)
const BUYER = 'c'.repeat(64)
const NOW = Math.floor(Date.now() / 1000)

async function renderView(depth: 'panel' | 'screen'): Promise<string> {
	const rootRoute = createRootRoute({ component: () => createElement(NotificationsView, { depth }) })
	rootRoute.addChildren([
		createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '$', component: () => null }),
	])
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) })
	await router.load()
	return renderToStaticMarkup(createElement(RouterProvider, { router }))
}

/** Write counts into the live ledger store, as the mechanism does when a score arrives. */
function seedLedger(counts: Record<string, number>): void {
	appNotificationsBinding.store.setState((snapshot) => ({ ...snapshot, ledger: { ...snapshot.ledger, counts } }))
}

const sale: NotificationFeedItem = {
	type: 'order',
	id: 'sale-1',
	createdAt: NOW - 60,
	orderRef: 'ord-1',
	buyerPubkey: BUYER,
	amountSats: 5000,
}
const shipped: NotificationFeedItem = {
	type: 'order-shipping',
	id: 'ship-1',
	createdAt: NOW - 120,
	orderRef: 'ord-2',
	sellerPubkey: SELLER,
	status: 'shipped',
	trackingUrl: 'https://track.example/abc',
	carrier: 'DHL',
}
const message: NotificationFeedItem = {
	type: 'message',
	id: 'msg-1',
	createdAt: NOW - 30,
	senderPubkey: BUYER,
	preview: 'Is this still available?',
}

/** The opening tag of the element carrying `testid`. */
function tagOf(markup: string, testid: string): string {
	const at = markup.indexOf(`data-testid="${testid}"`)
	if (at === -1) throw new Error(`no element "${testid}"`)
	return markup.slice(markup.lastIndexOf('<', at), markup.indexOf('>', at) + 1)
}

describe('NotificationsView', () => {
	test('renders one row per feed item, newest first, with its actions', async () => {
		notificationFeedActions.upsert(sale, shipped, message)
		const markup = await renderView('screen')

		const order = ['msg-1', 'sale-1', 'ship-1'].map((id) => markup.indexOf(`data-testid="notification-item-${id}"`))
		expect(order.every((at) => at >= 0)).toBe(true)
		expect(order).toEqual([...order].sort((a, b) => a - b))

		expect(markup).toContain('New order')
		expect(markup).toContain('Is this still available?')
		// The sale's primary step is a command button; its links resolve through the router.
		expect(tagOf(markup, 'notification-action-confirm')).toStartWith('<button')
		expect(markup).toContain('href="/dashboard/orders/ord-1"')
		expect(markup).toContain(`href="/messages/${BUYER}"`)
		// Tracking is external and isolated from the opener.
		expect(markup).toContain('href="https://track.example/abc"')
		expect(markup).toContain('rel="noopener noreferrer"')
	})

	test('marks rows unread against the read marks, and counts unread items per chip', async () => {
		notificationFeedActions.upsert(sale, shipped, message)
		markAt = NOW - 90 // sale and message are newer; the shipment is older
		const markup = await renderView('screen')

		expect(tagOf(markup, 'notification-item-sale-1')).toContain('data-unread="true"')
		expect(tagOf(markup, 'notification-item-ship-1')).toContain('data-unread="false"')
		expect(markup).toContain('data-testid="notification-filter-count-all"')
		expect(markup).toContain('data-testid="notification-filter-count-orders"')
		expect(markup).not.toContain('data-testid="notification-filter-count-shipping"')
	})

	test('the screen header shows the ledger total, not a count of the feed’s own', async () => {
		seedLedger({ orders: 3, 'messages:abc': 2, 'bid-updates': 1 })
		notificationFeedActions.upsert(sale)
		const markup = await renderView('screen')

		expect(markup).toContain('data-testid="notifications-total"')
		expect(markup.slice(markup.indexOf('data-testid="notifications-total"'))).toStartWith('data-testid="notifications-total">6<')
	})

	test('Mark read is disabled only when neither the feed nor the ledger has anything unseen', async () => {
		seedLedger({})
		markAt = NOW
		notificationFeedActions.upsert(sale)
		expect(tagOf(await renderView('screen'), 'notifications-mark-read')).toMatch(/\sdisabled(?:="")?(?=[\s>])/)

		seedLedger({ orders: 1 })
		expect(tagOf(await renderView('screen'), 'notifications-mark-read')).not.toMatch(/\sdisabled(?:="")?(?=[\s>])/)
	})

	test('the panel lists every item (it scrolls at cart size), with no header total', async () => {
		const many = Array.from(
			{ length: 9 },
			(_, index): NotificationFeedItem => ({
				type: 'message',
				id: `m-${index}`,
				createdAt: NOW - index,
				senderPubkey: BUYER,
				preview: `#${index}`,
			}),
		)
		notificationFeedActions.upsert(...many)
		const panel = await renderView('panel')

		expect(panel).toContain('data-depth="panel"')
		expect(panel.split('data-testid="notification-item-').length - 1).toBe(9)
		expect(panel).not.toContain('data-testid="notifications-hidden-count"')
		expect(panel).not.toContain('data-testid="notifications-total"')
	})

	test('an empty feed renders the empty state', async () => {
		const markup = await renderView('panel')
		expect(markup).toContain('data-testid="notifications-empty"')
		expect(markup).toContain('Nothing new')
	})
})
