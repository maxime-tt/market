/**
 * platform/web/notifications/NotificationsView.test.tsx — the ten ledger rows, and the one view mounted at
 * two depths (ADR-0049 §8).
 *
 * `readMarks` is replaced with a recorder: the unit under test is the row table's mapping (counter → screen →
 * read mark), and the real read-state layer reaches localStorage, which is I/O. The binding's ledger store is
 * the real one — a test writes counts into it, exactly as the live ledger does — so the render exercises the
 * same live read the account menu and `/notifications` use.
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
	},
}))

afterAll(() => {
	mock.restore()
})

// Dynamic on purpose: the `mock.module` registration must be in place before `./NotificationsView` resolves
// its imports, and static imports are hoisted above it (the repository's established pattern).
const { notificationRows, NotificationsView } = await import('./NotificationsView')
const { appNotificationsBinding } = await import('./binding')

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
	['unseenOrders', 1, 'markOrdersSeen', '/dashboard/sales/sales'],
	['unseenMessages', 2, 'markMessagesSeen', '/messages'],
	['unseenPurchases', 3, 'markPurchasesSeen', '/purchases'],
	['unseenProductThreadComments', 7, 'markProductCommentsSeen', '/dashboard/products/products'],
	['unseenBidUpdates', 10, 'markBidUpdatesSeen', '/bids'],
	['unseenAuctionBids', 4, 'markAuctionBidsSeen', '/dashboard/products/auctions'],
	['unseenAuctionLiveChatComments', 5, 'markAuctionCommentsSeen', '/dashboard/products/auctions'],
	['unseenAuctionThreadComments', 6, 'markAuctionEventCommentsSeen', '/dashboard/products/auctions'],
	['unseenScheduledAuctionsNowLive', 8, 'markAuctionLiveSeen', '/dashboard/products/auctions'],
	['unseenAuctionSettlementBegins', 9, 'markAuctionSettlementBeginsSeen', '/dashboard/products/auctions'],
]

function rowFor(key: string) {
	const row = notificationRows.find((candidate) => candidate.key === key)
	if (!row) throw new Error(`no notification row for key "${key}"`)
	return row
}

beforeEach(() => {
	readMarkCalls.length = 0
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

	test('uses the sidebar labels, disambiguating the five auction counters by description', () => {
		expect(rowFor('unseenOrders').label).toBe('Sales')
		expect(rowFor('unseenMessages').label).toBe('Messages')
		expect(rowFor('unseenPurchases').label).toBe('Your Purchases')
		expect(rowFor('unseenProductThreadComments').label).toBe('Products')
		expect(rowFor('unseenBidUpdates').label).toBe('Bids')
		const auctions = notificationRows.filter((row) => row.href === '/dashboard/products/auctions')
		expect(auctions).toHaveLength(5)
		expect(auctions.every((row) => row.label === 'Auctions')).toBe(true)
		expect(auctions.map((row) => row.description)).toEqual(['New bids', 'Live chat', 'Comments', 'Now live', 'Settlement begins'])
	})
})

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

/** The routes the notification rows link to, so every link resolves in the test router. */
const ROW_ROUTES = [
	'/dashboard/sales/sales',
	'/messages',
	'/purchases',
	'/dashboard/products/products',
	'/bids',
	'/dashboard/products/auctions',
] as const

async function renderView(depth: 'panel' | 'screen'): Promise<string> {
	const rootRoute = createRootRoute({ component: () => createElement(NotificationsView, { depth }) })
	rootRoute.addChildren([
		createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null }),
		...ROW_ROUTES.map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null })),
	])
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) })
	await router.load()
	return renderToStaticMarkup(createElement(RouterProvider, { router }))
}

/** Write counts into the live ledger store, as the mechanism does when a score arrives. */
function seedLedger(counts: Record<string, number>): void {
	appNotificationsBinding.store.setState((snapshot) => ({ ...snapshot, ledger: { ...snapshot.ledger, counts } }))
}

/** The `<button>` tag carrying this Clear testid, so its `disabled` state can be read. */
function clearButton(markup: string, key: string): string {
	const at = markup.indexOf(`data-testid="notification-clear-${key}"`)
	if (at === -1) throw new Error(`no Clear button for "${key}"`)
	const start = markup.lastIndexOf('<button', at)
	const end = markup.indexOf('>', at)
	return markup.slice(start, end + 1)
}

/** Whether that Clear button carries the `disabled` attribute (its class also contains `disabled:`). */
function clearDisabled(markup: string, key: string): boolean {
	return /\sdisabled(?:="")?(?=[\s>])/.test(clearButton(markup, key))
}

describe('NotificationsView', () => {
	test('renders every one of the ten labels', async () => {
		seedLedger({ orders: 3, 'messages:abc': 2 })
		const markup = await renderView('screen')

		for (const label of ['Sales', 'Messages', 'Your Purchases', 'Products', 'Bids']) {
			expect(markup).toContain(label)
		}
		expect(markup.split('>Auctions<').length - 1).toBe(5)
		expect(markup).toContain('data-testid="notification-row-unseenOrders"')
		expect(markup).toContain('data-testid="notification-row-unseenAuctionSettlementBegins"')
	})

	test('enables a non-zero row\u2019s Clear and disables a zero row\u2019s', async () => {
		seedLedger({ orders: 3, 'messages:abc': 2 })
		const markup = await renderView('screen')

		expect(clearDisabled(markup, 'unseenOrders')).toBe(false)
		expect(clearDisabled(markup, 'unseenMessages')).toBe(false)
		// Purchases has no count, so it renders dimmed and its Clear is disabled.
		expect(markup).toContain('data-empty="true"')
		expect(clearDisabled(markup, 'unseenPurchases')).toBe(true)
	})

	test('shows the ledger total (unseenTotal), not a count of its own', async () => {
		seedLedger({ orders: 3, 'messages:abc': 2, 'bid-updates': 1 })
		const markup = await renderView('screen')

		expect(markup).toContain('data-testid="notifications-total"')
		expect(markup.split('>6<').length - 1).toBeGreaterThanOrEqual(1)
	})

	test('mounts the same rows at panel depth, with the density the only difference', async () => {
		seedLedger({ orders: 3 })
		const panel = await renderView('panel')

		expect(panel).toContain('data-depth="panel"')
		// The rows and counts are identical at both depths; only the screen shows the aggregate header.
		expect(panel).toContain('data-testid="notification-row-unseenOrders"')
		expect(panel).toContain('data-testid="notification-row-unseenAuctionSettlementBegins"')
		expect(clearDisabled(panel, 'unseenOrders')).toBe(false)
		expect(panel).not.toContain('data-testid="notifications-total"')
	})
})
