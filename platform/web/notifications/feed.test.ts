/**
 * platform/web/notifications/feed.test.ts — the feed vocabulary (ADR-0054): builders read only what they can
 * validate, every item files under one category and one read mark, actions keep money-moving flows as links,
 * and the merge is bounded and de-duplicated.
 */
import { describe, expect, test } from 'bun:test'
import {
	auctionBidFeedItem,
	auctionCommentFeedItem,
	auctionPhaseFeedItem,
	auctionWonFeedItem,
	categoryOf,
	formatRelativeTime,
	isFeedItemUnread,
	lastSeenFor,
	lotRefFromCoordinate,
	mergeFeedItems,
	messageFeedItem,
	notificationActionsFor,
	orderEventFeedItem,
	outbidFeedItem,
	presentFeedItem,
	safeTrackingUrl,
	unreadCountsByFilter,
	verdictFeedItem,
	type FeedReadMarks,
	type FeedSourceEvent,
	type NotificationFeedItem,
} from './feed'

const ME = 'a'.repeat(64)
const SELLER = 'b'.repeat(64)
const BUYER = 'c'.repeat(64)
const COORD = `1440:${SELLER}:lot-1`
const NOW = 1_800_000_000

const event = (overrides: Partial<FeedSourceEvent>): FeedSourceEvent => ({
	id: 'e'.repeat(64),
	pubkey: SELLER,
	kind: 16,
	created_at: NOW - 100,
	tags: [],
	content: '',
	...overrides,
})

/** Read marks where every family's mark is `at`, recording which getter was asked. */
function marksAt(at: number, calls: string[] = []): FeedReadMarks {
	const getter =
		(name: string) =>
		(key?: string): number => {
			calls.push(key ? `${name}(${key})` : name)
			return at
		}
	return {
		getLastSeenOrders: getter('orders'),
		getLastSeenForConversation: getter('conversation'),
		getLastSeenPurchases: getter('purchases'),
		getLastSeenAuctionBids: getter('auctionBids'),
		getLastSeenAuctionComments: getter('auctionComments'),
		getLastSeenAuctionEventComments: getter('auctionEventComments'),
		getLastSeenProductComments: getter('productComments'),
		getLastSeenAuctionLive: getter('auctionLive'),
		getLastSeenAuctionSettlementBegins: getter('auctionSettlement'),
		getLastSeenBidUpdates: getter('bidUpdates'),
	}
}

describe('orderEventFeedItem', () => {
	test('a new sale from a buyer carries the order tag, the buyer and the amount', () => {
		const item = orderEventFeedItem(
			event({
				pubkey: BUYER,
				tags: [
					['p', ME],
					['type', '1'],
					['order', 'ord-1'],
					['amount', '2100'],
				],
			}),
			ME,
			NOW,
		)
		expect(item).toMatchObject({ type: 'order', orderRef: 'ord-1', buyerPubkey: BUYER, amountSats: 2100 })
	})

	test('falls back to the event id when a sale has no order tag; drops an unreadable amount', () => {
		const item = orderEventFeedItem(
			event({
				pubkey: BUYER,
				tags: [
					['type', '1'],
					['amount', '12abc'],
				],
			}),
			ME,
			NOW,
		)
		expect(item).toMatchObject({ type: 'order', orderRef: 'e'.repeat(64), amountSats: null })
	})

	test('maps payment request, status and shipping updates from the seller', () => {
		expect(
			orderEventFeedItem(
				event({
					tags: [
						['type', '2'],
						['order', 'o'],
						['amount', '5'],
					],
				}),
				ME,
				NOW,
			)?.type,
		).toBe('order-payment-request')
		expect(
			orderEventFeedItem(
				event({
					tags: [
						['type', '3'],
						['order', 'o'],
						['status', 'confirmed'],
					],
				}),
				ME,
				NOW,
			),
		).toMatchObject({
			type: 'order-status',
			status: 'confirmed',
		})
		expect(
			orderEventFeedItem(
				event({
					tags: [
						['type', '4'],
						['order', 'o'],
						['status', 'shipped'],
						['tracking', 'https://track.example/1'],
						['carrier', 'DHL'],
					],
				}),
				ME,
				NOW,
			),
		).toMatchObject({ type: 'order-shipping', status: 'shipped', trackingUrl: 'https://track.example/1', carrier: 'DHL' })
	})

	test('ignores events the user authored, updates with no order tag, unknown types and other kinds', () => {
		expect(
			orderEventFeedItem(
				event({
					pubkey: ME,
					tags: [
						['type', '3'],
						['order', 'o'],
					],
				}),
				ME,
				NOW,
			),
		).toBeNull()
		expect(orderEventFeedItem(event({ tags: [['type', '3']] }), ME, NOW)).toBeNull()
		expect(
			orderEventFeedItem(
				event({
					tags: [
						['type', '9'],
						['order', 'o'],
					],
				}),
				ME,
				NOW,
			),
		).toBeNull()
		expect(orderEventFeedItem(event({ kind: 14, tags: [['type', '1']] }), ME, NOW)).toBeNull()
		expect(orderEventFeedItem(event({ id: undefined, tags: [['type', '1']] }), ME, NOW)).toBeNull()
	})
})

describe('untrusted input', () => {
	test('tracking URLs are offered only when they are http(s)', () => {
		expect(safeTrackingUrl('https://carrier.example/t?id=1')).toBe('https://carrier.example/t?id=1')
		expect(safeTrackingUrl('http://carrier.example/')).toBe('http://carrier.example/')
		expect(safeTrackingUrl('javascript:alert(1)')).toBeNull()
		expect(safeTrackingUrl('data:text/html,hi')).toBeNull()
		expect(safeTrackingUrl('not a url')).toBeNull()
		expect(safeTrackingUrl('')).toBeNull()
	})

	test('a shipping update with a hostile tracking tag gets no Track action', () => {
		const item = orderEventFeedItem(
			event({
				tags: [
					['type', '4'],
					['order', 'o'],
					['status', 'shipped'],
					['tracking', 'javascript:x'],
				],
			}),
			ME,
			NOW,
		)!
		expect(notificationActionsFor(item).map((action) => action.id)).toEqual(['received', 'view-order'])
	})

	test('lot coordinates must be 1440 with a hex seller and a d; a d may contain colons', () => {
		expect(lotRefFromCoordinate(COORD)).toEqual({ coordinate: COORD, seller: SELLER, d: 'lot-1' })
		expect(lotRefFromCoordinate(`1440:${SELLER}:a:b`)?.d).toBe('a:b')
		expect(lotRefFromCoordinate(`30402:${SELLER}:x`)).toBeNull()
		expect(lotRefFromCoordinate('1440:not-hex:x')).toBeNull()
		expect(lotRefFromCoordinate(`1440:${SELLER}:`)).toBeNull()
		expect(lotRefFromCoordinate('')).toBeNull()
	})

	test('auction builders refuse an unresolved key', () => {
		expect(auctionBidFeedItem(event({ kind: 1441 }), '', NOW)).toBeNull()
		expect(outbidFeedItem(event({ kind: 1441 }), 'garbage', NOW)).toBeNull()
		expect(verdictFeedItem(event({ kind: 1445 }), '', NOW)).toBeNull()
		expect(auctionPhaseFeedItem('auction-live', '', NOW)).toBeNull()
	})

	test('message previews are whitespace-collapsed and trimmed to 140 characters', () => {
		const long = messageFeedItem(event({ kind: 14, pubkey: BUYER, content: `  hello\n\n${'x'.repeat(300)}` }), ME, NOW)
		expect(long?.type).toBe('message')
		if (long?.type !== 'message') throw new Error('unreachable')
		expect(long.preview.startsWith('hello x')).toBe(true)
		expect(long.preview.length).toBe(140)
		expect(long.preview.endsWith('…')).toBe(true)
		expect(messageFeedItem(event({ kind: 14, pubkey: ME, content: 'mine' }), ME, NOW)).toBeNull()
	})
})

describe('categories and read marks', () => {
	const lot = lotRefFromCoordinate(COORD)!
	const cases: Array<[NotificationFeedItem, string, string]> = [
		[{ type: 'order', id: '1', createdAt: 1, orderRef: 'o', buyerPubkey: BUYER, amountSats: null }, 'orders', 'orders'],
		[{ type: 'order-status', id: '2', createdAt: 1, orderRef: 'o', sellerPubkey: SELLER, status: 'confirmed' }, 'orders', 'purchases'],
		[
			{
				type: 'order-shipping',
				id: '3',
				createdAt: 1,
				orderRef: 'o',
				sellerPubkey: SELLER,
				status: 'shipped',
				trackingUrl: null,
				carrier: null,
			},
			'shipping',
			'purchases',
		],
		[{ type: 'message', id: '4', createdAt: 1, senderPubkey: BUYER, preview: '' }, 'messages', `conversation(${BUYER})`],
		[{ type: 'bid-outbid', id: '5', createdAt: 1, lot, bidderPubkey: BUYER }, 'bids', 'bidUpdates'],
		[{ type: 'bid-verdict', id: '6', createdAt: 1, lot }, 'bids', 'bidUpdates'],
		[{ type: 'auction-bid', id: '7', createdAt: 1, lot, bidderPubkey: BUYER }, 'auctions', `auctionBids(${COORD})`],
		[{ type: 'auction-live', id: '8', createdAt: 1, lot }, 'auctions', `auctionLive(${COORD})`],
		[{ type: 'auction-settlement', id: '9', createdAt: 1, lot }, 'auctions', `auctionSettlement(${COORD})`],
		[
			{ type: 'auction-comment', id: '10', createdAt: 1, lot, authorPubkey: BUYER, channel: 'live-chat' },
			'auctions',
			`auctionComments(${COORD})`,
		],
		[
			{ type: 'auction-comment', id: '11', createdAt: 1, lot, authorPubkey: BUYER, channel: 'thread' },
			'auctions',
			`auctionEventComments(${COORD})`,
		],
		[{ type: 'product-comment', id: '12', createdAt: 1, productKey: 'pk', authorPubkey: BUYER }, 'products', 'productComments(pk)'],
	]

	test('each item files under its category and is judged against its own ledger scope', () => {
		for (const [item, category, mark] of cases) {
			const calls: string[] = []
			lastSeenFor(item, marksAt(0, calls))
			expect(categoryOf(item)).toBe(category as ReturnType<typeof categoryOf>)
			expect(calls).toEqual([mark])
		}
	})

	test('an item is unread only when it is newer than its mark', () => {
		const item = cases[0]![0]
		expect(isFeedItemUnread({ ...item, createdAt: 10 }, marksAt(9))).toBe(true)
		expect(isFeedItemUnread({ ...item, createdAt: 10 }, marksAt(10))).toBe(false)
	})

	test('a queued auction win is always unread', () => {
		const win = auctionWonFeedItem(
			'w',
			{ bidderPubkey: ME, auctionRootEventId: 'r', bidEventId: 'b', bidAmount: 1, lotD: 'lot-1', lotSeller: SELLER },
			1,
		)!
		expect(win.type).toBe('auction-won')
		expect(isFeedItemUnread(win, marksAt(Number.MAX_SAFE_INTEGER))).toBe(true)
	})

	test('unread counts per chip; All includes products, which has no chip', () => {
		const counts = unreadCountsByFilter(
			cases.map(([item]) => ({ ...item, createdAt: 5 })),
			marksAt(1),
		)
		expect(counts).toEqual({ all: 12, orders: 2, shipping: 1, messages: 1, bids: 2, auctions: 5, products: 1 })
	})
})

describe('notificationActionsFor', () => {
	const lot = lotRefFromCoordinate(COORD)!
	const ids = (item: NotificationFeedItem) => notificationActionsFor(item).map((action) => `${action.kind}:${action.id}`)

	test('only confirm-order and mark-received are commands; everything that moves money is a link', () => {
		expect(ids({ type: 'order', id: '1', createdAt: 1, orderRef: 'ord 1', buyerPubkey: BUYER, amountSats: 1 })).toEqual([
			'command:confirm',
			'navigate:view-order',
			'navigate:message',
		])
		expect(ids({ type: 'order-payment-request', id: '2', createdAt: 1, orderRef: 'o', sellerPubkey: SELLER, amountSats: 1 })).toEqual([
			'navigate:pay',
			'navigate:message',
		])
		expect(ids({ type: 'bid-outbid', id: '3', createdAt: 1, lot, bidderPubkey: BUYER })).toEqual(['navigate:bid-again'])
		expect(ids({ type: 'auction-won', id: '4', createdAt: 1, lot })).toEqual(['navigate:settle'])
		expect(ids({ type: 'auction-settlement', id: '5', createdAt: 1, lot })).toEqual(['navigate:review'])
		expect(ids({ type: 'message', id: '6', createdAt: 1, senderPubkey: BUYER, preview: '' })).toEqual(['navigate:reply'])
	})

	test('mark-received is offered only for a shipped update; otherwise View order is primary', () => {
		const base = { id: 's', createdAt: 1, orderRef: 'o', sellerPubkey: SELLER, trackingUrl: null, carrier: null } as const
		expect(ids({ ...base, type: 'order-shipping', status: 'shipped' })).toEqual(['command:received', 'navigate:view-order'])
		const processing = notificationActionsFor({ ...base, type: 'order-shipping', status: 'processing' })
		expect(processing.map((action) => action.id)).toEqual(['view-order'])
		expect(processing[0]!.primary).toBe(true)
	})

	test('exactly one primary action per item', () => {
		const items: NotificationFeedItem[] = [
			{ type: 'order', id: '1', createdAt: 1, orderRef: 'o', buyerPubkey: BUYER, amountSats: 1 },
			{
				type: 'order-shipping',
				id: '2',
				createdAt: 1,
				orderRef: 'o',
				sellerPubkey: SELLER,
				status: 'shipped',
				trackingUrl: 'https://t.example/',
				carrier: null,
			},
			{ type: 'auction-bid', id: '3', createdAt: 1, lot, bidderPubkey: BUYER },
		]
		for (const item of items) expect(notificationActionsFor(item).filter((action) => action.primary)).toHaveLength(1)
	})

	test('links address orders by reference, lots by d and seller, and encode both', () => {
		const order = notificationActionsFor({ type: 'order-status', id: '1', createdAt: 1, orderRef: 'a/b', sellerPubkey: SELLER, status: '' })
		expect(order[0]).toMatchObject({ kind: 'navigate', href: '/dashboard/orders/a%2Fb' })
		const outbid = notificationActionsFor({ type: 'bid-outbid', id: '2', createdAt: 1, lot, bidderPubkey: BUYER })
		expect(outbid[0]).toMatchObject({ href: `/auctions/lot-1?seller=${SELLER}` })
		const sellerBid = notificationActionsFor({ type: 'auction-bid', id: '3', createdAt: 1, lot, bidderPubkey: BUYER })
		expect(sellerBid[0]).toMatchObject({ href: `/dashboard/catalog/auctions/lot-1?seller=${SELLER}` })
	})
})

describe('mergeFeedItems', () => {
	const item = (id: string, createdAt: number): NotificationFeedItem => ({
		type: 'message',
		id,
		createdAt,
		senderPubkey: BUYER,
		preview: id,
	})

	test('newest first, de-duplicated by id with the incoming copy winning', () => {
		const merged = mergeFeedItems([item('a', 1), item('b', 3)], [item('a', 5), item('c', 2)])
		expect(merged.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
		expect(merged[0]!.createdAt).toBe(5)
	})

	test('is capped', () => {
		const many = Array.from({ length: 10 }, (_, index) => item(String(index), index))
		expect(mergeFeedItems([], many, 3).map((entry) => entry.id)).toEqual(['9', '8', '7'])
	})
})

describe('presentation', () => {
	test('titles and bodies are plain text built from references', () => {
		expect(presentFeedItem({ type: 'order', id: '1', createdAt: 1, orderRef: 'o', buyerPubkey: BUYER, amountSats: 21000 })).toEqual({
			title: 'New order',
			body: `From ${BUYER.slice(0, 8)}… · 21,000 sats`,
		})
		expect(presentFeedItem({ type: 'message', id: '2', createdAt: 1, senderPubkey: BUYER, preview: '<b>hi</b>' }).body).toBe('<b>hi</b>')
	})

	test('relative time', () => {
		expect(formatRelativeTime(NOW, NOW)).toBe('just now')
		expect(formatRelativeTime(NOW - 300, NOW)).toBe('5m')
		expect(formatRelativeTime(NOW - 3 * 3600, NOW)).toBe('3h')
		expect(formatRelativeTime(NOW - 2 * 86400, NOW)).toBe('2d')
		expect(formatRelativeTime(NOW + 50, NOW)).toBe('just now')
	})
})

describe('auction comment builder', () => {
	test('keeps the channel so the right read mark is used', () => {
		const item = auctionCommentFeedItem(event({ kind: 1111, pubkey: BUYER }), COORD, 'thread', NOW)
		expect(item).toMatchObject({ type: 'auction-comment', channel: 'thread', authorPubkey: BUYER })
	})
})
