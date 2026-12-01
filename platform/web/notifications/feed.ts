/**
 * platform/web/notifications/feed.ts — the notification feed's vocabulary (ADR-0054): one item per source event,
 * the category it files under, the read mark it is judged against, and the actions it offers.
 *
 * Pure: no store, no React, no relay. The monitor builds items from the raw events it already holds
 * (`*FeedItem` builders), the feed store keeps them (`feedStore.ts`), and the view presents them
 * (`presentFeedItem`, `notificationActionsFor`). The ledger stays the authority on counts; this module never
 * counts.
 *
 * Relay data is untrusted: every builder returns `null` for an event it cannot read, tracking URLs are offered
 * only when they parse as http(s), and lot links are built only from a parsed `1440:<seller>:<d>` coordinate.
 */
import { ORDER_MESSAGE_TYPE, ORDER_PROCESS_KIND } from '@sdk/commerce/orders/orderEvents'
import type { AuctionWonPayload } from '@sdk/commerce/auctions/arena'
import { ARENA_AUCTION_CREATE_KIND } from '@sdk/commerce/auctions/constants'
import type { ReadMarks } from './readMarks'
import { notificationScopes } from './types'

// ---------------------------------------------------------------------------
// The item
// ---------------------------------------------------------------------------

/** The structural event shape the builders read (an `NDKEvent` satisfies it). */
export interface FeedSourceEvent {
	readonly id?: string
	readonly pubkey: string
	readonly kind?: number
	readonly created_at?: number
	readonly tags: readonly (readonly string[])[]
	readonly content: string
}

/** A lot, addressed the way its pages are: by seller and `d` (ADR-0050). */
export interface LotRef {
	/** `1440:<seller>:<d>`. */
	readonly coordinate: string
	readonly seller: string
	readonly d: string
}

interface FeedItemBase {
	/** De-duplication key: the source event id (or a stable synthetic key for phase and win items). */
	readonly id: string
	/** Seconds — the unit the read marks use. */
	readonly createdAt: number
}

export type NotificationFeedItem =
	| (FeedItemBase & { readonly type: 'order'; readonly orderRef: string; readonly buyerPubkey: string; readonly amountSats: number | null })
	| (FeedItemBase & {
			readonly type: 'order-payment-request'
			readonly orderRef: string
			readonly sellerPubkey: string
			readonly amountSats: number | null
	  })
	| (FeedItemBase & { readonly type: 'order-status'; readonly orderRef: string; readonly sellerPubkey: string; readonly status: string })
	| (FeedItemBase & {
			readonly type: 'order-shipping'
			readonly orderRef: string
			readonly sellerPubkey: string
			readonly status: string
			readonly trackingUrl: string | null
			readonly carrier: string | null
	  })
	| (FeedItemBase & { readonly type: 'message'; readonly senderPubkey: string; readonly preview: string })
	| (FeedItemBase & { readonly type: 'auction-bid'; readonly lot: LotRef; readonly bidderPubkey: string })
	| (FeedItemBase & { readonly type: 'auction-live'; readonly lot: LotRef })
	| (FeedItemBase & { readonly type: 'auction-settlement'; readonly lot: LotRef })
	| (FeedItemBase & {
			readonly type: 'auction-comment'
			readonly lot: LotRef
			readonly authorPubkey: string
			readonly channel: 'live-chat' | 'thread'
	  })
	| (FeedItemBase & { readonly type: 'product-comment'; readonly productKey: string; readonly authorPubkey: string })
	| (FeedItemBase & { readonly type: 'bid-outbid'; readonly lot: LotRef; readonly bidderPubkey: string })
	| (FeedItemBase & { readonly type: 'bid-refunded'; readonly lot: LotRef; readonly sats: number })
	| (FeedItemBase & { readonly type: 'bid-verdict'; readonly lot: LotRef })
	| (FeedItemBase & { readonly type: 'auction-won'; readonly lot: LotRef })

export type NotificationFeedItemType = NotificationFeedItem['type']

// ---------------------------------------------------------------------------
// Categories (the filter chips)
// ---------------------------------------------------------------------------

/** The categories an item files under. `products` has no chip of its own; its items show under All. */
export type FeedCategory = 'orders' | 'shipping' | 'messages' | 'bids' | 'auctions' | 'products'

/** A chip: a category, or everything. */
export type FeedFilter = 'all' | FeedCategory

/** The chips the panel shows, in order (ADR-0054 §5). */
export const FEED_FILTERS: readonly { readonly id: FeedFilter; readonly label: string }[] = [
	{ id: 'all', label: 'All' },
	{ id: 'orders', label: 'Orders' },
	{ id: 'shipping', label: 'Shipping' },
	{ id: 'messages', label: 'Messages' },
	{ id: 'bids', label: 'Bids' },
	{ id: 'auctions', label: 'Auctions' },
]

const CATEGORY_BY_TYPE: Record<NotificationFeedItemType, FeedCategory> = {
	order: 'orders',
	'order-payment-request': 'orders',
	'order-status': 'orders',
	'order-shipping': 'shipping',
	message: 'messages',
	'bid-outbid': 'bids',
	'bid-refunded': 'bids',
	'bid-verdict': 'bids',
	'auction-won': 'bids',
	'auction-bid': 'auctions',
	'auction-live': 'auctions',
	'auction-settlement': 'auctions',
	'auction-comment': 'auctions',
	'product-comment': 'products',
}

export function categoryOf(item: NotificationFeedItem): FeedCategory {
	return CATEGORY_BY_TYPE[item.type]
}

export function matchesFilter(item: NotificationFeedItem, filter: FeedFilter): boolean {
	return filter === 'all' || categoryOf(item) === filter
}

// ---------------------------------------------------------------------------
// Read state — judged against the ledger's existing marks, never stored here
// ---------------------------------------------------------------------------

/** The read-mark getters the feed judges against (a subset of `ReadMarks`, so a test can pass a stub). */
export type FeedReadMarks = Pick<
	ReadMarks,
	| 'getLastSeenOrders'
	| 'getLastSeenForConversation'
	| 'getLastSeenPurchases'
	| 'getLastSeenAuctionBids'
	| 'getLastSeenAuctionComments'
	| 'getLastSeenAuctionEventComments'
	| 'getLastSeenProductComments'
	| 'getLastSeenAuctionLive'
	| 'getLastSeenAuctionSettlementBegins'
	| 'getLastSeenBidUpdates'
>

/**
 * The last-seen mark of the ledger scope this item's type counts under. Shipping and buyer order updates
 * share the `purchases` scope (ADR-0054 §2), so marking one read marks both.
 */
export function lastSeenFor(item: NotificationFeedItem, marks: FeedReadMarks): number {
	switch (item.type) {
		case 'order':
			return marks.getLastSeenOrders()
		case 'order-payment-request':
		case 'order-status':
		case 'order-shipping':
			return marks.getLastSeenPurchases()
		case 'message':
			return marks.getLastSeenForConversation(item.senderPubkey)
		case 'auction-bid':
			return marks.getLastSeenAuctionBids(item.lot.coordinate)
		case 'auction-comment':
			return item.channel === 'live-chat'
				? marks.getLastSeenAuctionComments(item.lot.coordinate)
				: marks.getLastSeenAuctionEventComments(item.lot.coordinate)
		case 'product-comment':
			return marks.getLastSeenProductComments(item.productKey)
		case 'auction-live':
			return marks.getLastSeenAuctionLive(item.lot.coordinate)
		case 'auction-settlement':
			return marks.getLastSeenAuctionSettlementBegins(item.lot.coordinate)
		case 'bid-outbid':
		case 'bid-refunded':
		case 'bid-verdict':
			return marks.getLastSeenBidUpdates()
		case 'auction-won':
			// A queued win is unread until it is settled or dismissed: it leaves the queue, and so the feed.
			return Number.NEGATIVE_INFINITY
	}
}

/**
 * The read-mark stream an item counts under (ADR-0073): the key the shared read marks use, and the one the
 * Plebeian Signer records on its own items. `null` for a queued win, which no mark clears.
 */
export function streamOfFeedItem(item: NotificationFeedItem): string | null {
	switch (item.type) {
		case 'order':
			return notificationScopes.orders
		case 'order-payment-request':
		case 'order-status':
		case 'order-shipping':
			return notificationScopes.purchases
		case 'message':
			return notificationScopes.messages(item.senderPubkey)
		case 'auction-bid':
			return notificationScopes.auctionBids(item.lot.coordinate)
		case 'auction-comment':
			return item.channel === 'live-chat'
				? notificationScopes.auctionComments(item.lot.coordinate)
				: notificationScopes.auctionThreadComments(item.lot.coordinate)
		case 'product-comment':
			return notificationScopes.productComments(item.productKey)
		case 'auction-live':
			return notificationScopes.auctionLive(item.lot.coordinate)
		case 'auction-settlement':
			return notificationScopes.auctionSettlement(item.lot.coordinate)
		case 'bid-outbid':
		case 'bid-refunded':
		case 'bid-verdict':
			return notificationScopes.bidUpdates
		case 'auction-won':
			return null
	}
}

export function isFeedItemUnread(item: NotificationFeedItem, marks: FeedReadMarks): boolean {
	return item.createdAt > lastSeenFor(item, marks)
}

/** Unread items per chip. `all` counts every unread item, including `products`, which has no chip. */
export function unreadCountsByFilter(items: readonly NotificationFeedItem[], marks: FeedReadMarks): Record<FeedFilter, number> {
	const counts: Record<FeedFilter, number> = { all: 0, orders: 0, shipping: 0, messages: 0, bids: 0, auctions: 0, products: 0 }
	for (const item of items) {
		if (!isFeedItemUnread(item, marks)) continue
		counts.all++
		counts[categoryOf(item)]++
	}
	return counts
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

/** How many items the feed keeps (ADR-0054 §1). */
export const FEED_CAPACITY = 200

/** Merge `incoming` into `existing`: de-duplicated by id (incoming wins), newest first, capped. */
export function mergeFeedItems(
	existing: readonly NotificationFeedItem[],
	incoming: readonly NotificationFeedItem[],
	capacity: number = FEED_CAPACITY,
): NotificationFeedItem[] {
	if (incoming.length === 0) return existing.slice(0, capacity)
	const byId = new Map<string, NotificationFeedItem>()
	for (const item of existing) byId.set(item.id, item)
	for (const item of incoming) byId.set(item.id, item)
	return Array.from(byId.values())
		.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
		.slice(0, capacity)
}

// ---------------------------------------------------------------------------
// Builders — from the raw events the monitor already holds
// ---------------------------------------------------------------------------

const tagValue = (event: FeedSourceEvent, name: string): string => event.tags.find((tag) => tag[0] === name)?.[1]?.trim() ?? ''

const createdAtOf = (event: FeedSourceEvent, fallback: number): number => event.created_at || fallback

const parseSats = (value: string): number | null => {
	if (!/^\d+$/.test(value)) return null
	const sats = Number(value)
	return Number.isSafeInteger(sats) ? sats : null
}

/** A tracking URL from a seller-signed tag: offered only when it parses as http(s). */
export function safeTrackingUrl(value: string): string | null {
	if (!value) return null
	try {
		const url = new URL(value)
		return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
	} catch {
		return null
	}
}

/** Parse a `1440:<seller>:<d>` coordinate. A `d` may itself contain `:`, so the tail is rejoined. */
export function lotRefFromCoordinate(coordinate: string): LotRef | null {
	const [kind, seller, ...rest] = coordinate.split(':')
	const d = rest.join(':')
	if (kind !== String(ARENA_AUCTION_CREATE_KIND) || !/^[0-9a-f]{64}$/.test(seller ?? '') || !d) return null
	return { coordinate, seller: seller!, d }
}

const MESSAGE_PREVIEW_LENGTH = 140

/**
 * A kind-16 order event addressed to `me`, from someone else: a new sale (type 1) or a buyer update
 * (types 2, 3, 4). `null` for anything else, including events `me` authored.
 */
export function orderEventFeedItem(event: FeedSourceEvent, me: string, now: number): NotificationFeedItem | null {
	if (!event.id || event.pubkey === me) return null
	if (event.kind !== undefined && event.kind !== ORDER_PROCESS_KIND) return null
	const type = tagValue(event, 'type')
	const orderTag = tagValue(event, 'order')
	const createdAt = createdAtOf(event, now)

	switch (type) {
		case ORDER_MESSAGE_TYPE.ORDER_CREATION:
			return {
				type: 'order',
				id: event.id,
				createdAt,
				orderRef: orderTag || event.id,
				buyerPubkey: event.pubkey,
				amountSats: parseSats(tagValue(event, 'amount')),
			}
		case ORDER_MESSAGE_TYPE.PAYMENT_REQUEST:
			if (!orderTag) return null
			return {
				type: 'order-payment-request',
				id: event.id,
				createdAt,
				orderRef: orderTag,
				sellerPubkey: event.pubkey,
				amountSats: parseSats(tagValue(event, 'amount')),
			}
		case ORDER_MESSAGE_TYPE.STATUS_UPDATE:
			if (!orderTag) return null
			return {
				type: 'order-status',
				id: event.id,
				createdAt,
				orderRef: orderTag,
				sellerPubkey: event.pubkey,
				status: tagValue(event, 'status'),
			}
		case ORDER_MESSAGE_TYPE.SHIPPING_UPDATE:
			if (!orderTag) return null
			return {
				type: 'order-shipping',
				id: event.id,
				createdAt,
				orderRef: orderTag,
				sellerPubkey: event.pubkey,
				status: tagValue(event, 'status'),
				trackingUrl: safeTrackingUrl(tagValue(event, 'tracking')),
				carrier: tagValue(event, 'carrier') || null,
			}
		default:
			return null
	}
}

/** A kind-14 message to `me` from someone else. The preview is plain text, trimmed and whitespace-collapsed. */
export function messageFeedItem(event: FeedSourceEvent, me: string, now: number): NotificationFeedItem | null {
	if (!event.id || event.pubkey === me) return null
	const text = event.content.replace(/\s+/g, ' ').trim()
	const preview = text.length > MESSAGE_PREVIEW_LENGTH ? `${text.slice(0, MESSAGE_PREVIEW_LENGTH - 1)}…` : text
	return { type: 'message', id: event.id, createdAt: createdAtOf(event, now), senderPubkey: event.pubkey, preview }
}

/** A bid on one of `me`'s lots. `auctionKey` is the lot coordinate the monitor resolved. */
export function auctionBidFeedItem(event: FeedSourceEvent, auctionKey: string, now: number): NotificationFeedItem | null {
	const lot = lotRefFromCoordinate(auctionKey)
	if (!event.id || !lot) return null
	return { type: 'auction-bid', id: event.id, createdAt: createdAtOf(event, now), lot, bidderPubkey: event.pubkey }
}

/** A live-chat message or NIP-22 comment on one of `me`'s lots. */
export function auctionCommentFeedItem(
	event: FeedSourceEvent,
	auctionKey: string,
	channel: 'live-chat' | 'thread',
	now: number,
): NotificationFeedItem | null {
	const lot = lotRefFromCoordinate(auctionKey)
	if (!event.id || !lot) return null
	return { type: 'auction-comment', id: event.id, createdAt: createdAtOf(event, now), lot, authorPubkey: event.pubkey, channel }
}

/** A NIP-22 comment on one of `me`'s products. */
export function productCommentFeedItem(event: FeedSourceEvent, productKey: string, now: number): NotificationFeedItem | null {
	if (!event.id || !productKey) return null
	return { type: 'product-comment', id: event.id, createdAt: createdAtOf(event, now), productKey, authorPubkey: event.pubkey }
}

/** A lot phase transition (went live / entered settlement). One item per lot and phase. */
export function auctionPhaseFeedItem(
	phase: 'auction-live' | 'auction-settlement',
	auctionKey: string,
	createdAt: number,
): NotificationFeedItem | null {
	const lot = lotRefFromCoordinate(auctionKey)
	if (!lot) return null
	return { type: phase, id: `${phase}:${auctionKey}`, createdAt, lot }
}

/** Someone outbid `me` on a lot `me` bid on. */
export function outbidFeedItem(event: FeedSourceEvent, coordinate: string, now: number): NotificationFeedItem | null {
	const lot = lotRefFromCoordinate(coordinate)
	if (!event.id || !lot) return null
	return { type: 'bid-outbid', id: event.id, createdAt: createdAtOf(event, now), lot, bidderPubkey: event.pubkey }
}

/**
 * An outbid leg's sats are back in `me`'s wallet (ADR-0072): the validators refunded it and the
 * wallet claimed it, with no click. One item per refunded bid.
 */
export function refundFeedItem(bidEventId: string, coordinate: string, sats: number, createdAt: number): NotificationFeedItem | null {
	const lot = lotRefFromCoordinate(coordinate)
	if (!bidEventId || !lot || !(sats > 0)) return null
	return { type: 'bid-refunded', id: `bid-refunded:${bidEventId}`, createdAt, lot, sats }
}

/** A verdict on a lot `me` bid on. */
export function verdictFeedItem(event: FeedSourceEvent, coordinate: string, now: number): NotificationFeedItem | null {
	const lot = lotRefFromCoordinate(coordinate)
	if (!event.id || !lot) return null
	return { type: 'bid-verdict', id: event.id, createdAt: createdAtOf(event, now), lot }
}

/** A queued auction win, projected live from the active queue (never copied into the feed store). */
export function auctionWonFeedItem(id: string, payload: AuctionWonPayload, createdAt: number): NotificationFeedItem | null {
	const coordinate = `${ARENA_AUCTION_CREATE_KIND}:${payload.lotSeller}:${payload.lotD}`
	const lot = lotRefFromCoordinate(coordinate)
	if (!lot) return null
	return { type: 'auction-won', id, createdAt, lot }
}

// ---------------------------------------------------------------------------
// Actions (ADR-0054 §3)
// ---------------------------------------------------------------------------

/** The only actions the panel executes itself. Both publish one kind-16 status update; neither moves funds. */
export type FeedCommand = 'confirm-order' | 'mark-received'

export type NotificationAction =
	| { readonly id: string; readonly label: string; readonly primary: boolean; readonly kind: 'navigate'; readonly href: string }
	| { readonly id: string; readonly label: string; readonly primary: boolean; readonly kind: 'external'; readonly href: string }
	| {
			readonly id: string
			readonly label: string
			readonly primary: boolean
			readonly kind: 'command'
			readonly command: FeedCommand
			readonly orderRef: string
	  }

export const feedPaths = {
	order: (orderRef: string) => `/dashboard/orders/${encodeURIComponent(orderRef)}`,
	conversation: (pubkey: string) => `/messages/${encodeURIComponent(pubkey)}`,
	lot: (lot: LotRef) => `/auctions/${encodeURIComponent(lot.d)}?seller=${encodeURIComponent(lot.seller)}`,
	sellerLot: (lot: LotRef) => `/dashboard/catalog/auctions/${encodeURIComponent(lot.d)}?seller=${encodeURIComponent(lot.seller)}`,
	products: () => '/dashboard/catalog/products',
} as const

const nav = (id: string, label: string, href: string, primary = false): NotificationAction => ({
	id,
	label,
	href,
	primary,
	kind: 'navigate',
})

/**
 * The actions one item offers, primary first. Paying, shipping, bidding and settling stay links to the pages
 * that own those flows; only `confirm-order` and `mark-received` run from the panel, and the host re-reads the
 * order before either publishes.
 */
export function notificationActionsFor(item: NotificationFeedItem): NotificationAction[] {
	switch (item.type) {
		case 'order':
			return [
				{ id: 'confirm', label: 'Confirm', primary: true, kind: 'command', command: 'confirm-order', orderRef: item.orderRef },
				nav('view-order', 'View order', feedPaths.order(item.orderRef)),
				nav('message', 'Message buyer', feedPaths.conversation(item.buyerPubkey)),
			]
		case 'order-payment-request':
			return [
				nav('pay', 'Pay', feedPaths.order(item.orderRef), true),
				nav('message', 'Message seller', feedPaths.conversation(item.sellerPubkey)),
			]
		case 'order-status':
			return [
				nav('view-order', 'View order', feedPaths.order(item.orderRef), true),
				nav('message', 'Message seller', feedPaths.conversation(item.sellerPubkey)),
			]
		case 'order-shipping': {
			const actions: NotificationAction[] = []
			if (item.status === 'shipped') {
				actions.push({
					id: 'received',
					label: 'Mark received',
					primary: true,
					kind: 'command',
					command: 'mark-received',
					orderRef: item.orderRef,
				})
			}
			if (item.trackingUrl) actions.push({ id: 'track', label: 'Track', primary: false, kind: 'external', href: item.trackingUrl })
			actions.push(nav('view-order', 'View order', feedPaths.order(item.orderRef), actions.length === 0))
			return actions
		}
		case 'message':
			return [nav('reply', 'Reply', feedPaths.conversation(item.senderPubkey), true)]
		case 'bid-outbid':
		case 'bid-refunded':
			return [nav('bid-again', 'Bid again', feedPaths.lot(item.lot), true)]
		case 'bid-verdict':
			return [nav('view-result', 'View result', feedPaths.lot(item.lot), true)]
		case 'auction-won':
			return [nav('settle', 'Settle', feedPaths.lot(item.lot), true)]
		case 'auction-bid':
			return [
				nav('view-lot', 'View lot', feedPaths.sellerLot(item.lot), true),
				nav('message', 'Message bidder', feedPaths.conversation(item.bidderPubkey)),
			]
		case 'auction-live':
			return [nav('view-lot', 'View lot', feedPaths.lot(item.lot), true)]
		case 'auction-settlement':
			return [nav('review', 'Review settlement', feedPaths.sellerLot(item.lot), true)]
		case 'auction-comment':
			return [nav('view', 'View', feedPaths.lot(item.lot), true)]
		case 'product-comment':
			return [nav('view', 'View products', feedPaths.products(), true)]
	}
}

// ---------------------------------------------------------------------------
// Presentation text
// ---------------------------------------------------------------------------

export const shortPubkey = (pubkey: string): string => (pubkey.length > 12 ? `${pubkey.slice(0, 8)}…` : pubkey)

const shortRef = (ref: string): string => (ref.length > 12 ? `${ref.slice(0, 8)}…` : ref)

const sats = (amount: number | null): string | null => (amount === null ? null : `${amount.toLocaleString('en-US')} sats`)

const capitalise = (value: string): string => (value ? value[0]!.toUpperCase() + value.slice(1) : value)

const joinParts = (...parts: (string | null | undefined)[]): string => parts.filter(Boolean).join(' · ')

/** The row's title and supporting line. Every value is plain text; the view renders it as text. */
export function presentFeedItem(item: NotificationFeedItem): { title: string; body: string } {
	switch (item.type) {
		case 'order':
			return { title: 'New order', body: joinParts(`From ${shortPubkey(item.buyerPubkey)}`, sats(item.amountSats)) }
		case 'order-payment-request':
			return { title: 'Payment requested', body: joinParts(sats(item.amountSats), `Order ${shortRef(item.orderRef)}`) }
		case 'order-status':
			return { title: item.status ? `Order ${item.status}` : 'Order updated', body: `Order ${shortRef(item.orderRef)}` }
		case 'order-shipping':
			return {
				title: item.status ? `Shipment ${item.status}` : 'Shipping update',
				body: joinParts(item.carrier, `Order ${shortRef(item.orderRef)}`),
			}
		case 'message':
			return { title: `Message from ${shortPubkey(item.senderPubkey)}`, body: item.preview }
		case 'auction-bid':
			return { title: `New bid on ${item.lot.d}`, body: `From ${shortPubkey(item.bidderPubkey)}` }
		case 'auction-live':
			return { title: `${capitalise(item.lot.d)} is live`, body: 'Your auction is taking bids' }
		case 'auction-settlement':
			return { title: `${capitalise(item.lot.d)} entered settlement`, body: 'Bidding has closed' }
		case 'auction-comment':
			return {
				title: `${item.channel === 'live-chat' ? 'Live chat' : 'Comment'} on ${item.lot.d}`,
				body: `From ${shortPubkey(item.authorPubkey)}`,
			}
		case 'product-comment':
			return { title: 'Comment on your product', body: `From ${shortPubkey(item.authorPubkey)}` }
		case 'bid-outbid':
			return { title: `You were outbid on ${item.lot.d}`, body: `By ${shortPubkey(item.bidderPubkey)}` }
		case 'bid-refunded':
			return {
				title: `${item.sats.toLocaleString('en-GB')} sats back in your wallet`,
				body: `Refunded from ${item.lot.d}, ready to bid again`,
			}
		case 'bid-verdict':
			return { title: `Result posted for ${item.lot.d}`, body: 'See whether your bid won' }
		case 'auction-won':
			return { title: `You won ${item.lot.d}`, body: 'Settle to complete the purchase' }
	}
}

/** "just now", "5m", "3h", "2d", then a short date. `now` and `createdAt` are seconds. */
export function formatRelativeTime(createdAt: number, now: number): string {
	const elapsed = Math.max(0, now - createdAt)
	if (elapsed < 60) return 'just now'
	if (elapsed < 3600) return `${Math.floor(elapsed / 60)}m`
	if (elapsed < 86400) return `${Math.floor(elapsed / 3600)}h`
	if (elapsed < 7 * 86400) return `${Math.floor(elapsed / 86400)}d`
	return new Date(createdAt * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
