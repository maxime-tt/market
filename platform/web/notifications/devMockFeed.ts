/**
 * platform/web/notifications/devMockFeed.ts — sample feed items for designing the notifications panel and
 * screen without relay traffic. Development builds only: `build.ts` defines `process.env.NODE_ENV` as
 * `'production'`, so `isMockFeedEnabled` is constant-false there and the samples are never shown.
 *
 * Turn on with `?mockNotifications=1`, off with `?mockNotifications=0`; the choice is kept in localStorage so it
 * survives navigation. The samples are merged into what `NotificationsView` renders, not into the feed store,
 * which the monitor clears on every start. They are display-only: nothing is published or signed, and the
 * panel's commands re-read the (non-existent) order and refuse.
 */
import { lotRefFromCoordinate, type LotRef, type NotificationFeedItem } from './feed'

export const MOCK_FEED_PARAM = 'mockNotifications'
const STORAGE_KEY = 'plebeian:dev-mock-notifications'

const BUYER = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
const SELLER = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f'
const BIDDER = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

const lot = (seller: string, d: string): LotRef => lotRefFromCoordinate(`1440:${seller}:${d}`)!

/** Whether to show the samples: development only, toggled by the URL param and remembered in localStorage. */
export function isMockFeedEnabled(): boolean {
	if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') return false
	try {
		const param = new URLSearchParams(window.location.search).get(MOCK_FEED_PARAM)
		if (param === '1') window.localStorage.setItem(STORAGE_KEY, '1')
		else if (param === '0') window.localStorage.removeItem(STORAGE_KEY)
		return window.localStorage.getItem(STORAGE_KEY) === '1'
	} catch {
		return false
	}
}

/** One sample per item type, spread over the last week so every time label and chip is exercised. */
export function mockFeedItems(now: number): NotificationFeedItem[] {
	const ago = (seconds: number) => now - seconds
	const myLot = lot(SELLER, 'vintage-film-camera')
	const theirLot = lot(BIDDER, 'handmade-leather-wallet')
	return [
		{ type: 'order', id: 'mock-order', createdAt: ago(30), orderRef: 'mock-order-1001', buyerPubkey: BUYER, amountSats: 42000 },
		{
			type: 'message',
			id: 'mock-message',
			createdAt: ago(4 * 60),
			senderPubkey: BUYER,
			preview: 'Hi! Is the camera still available? Could you ship to Nairobi?',
		},
		{ type: 'bid-outbid', id: 'mock-outbid', createdAt: ago(12 * 60), lot: theirLot, bidderPubkey: BUYER },
		{ type: 'auction-bid', id: 'mock-auction-bid', createdAt: ago(25 * 60), lot: myLot, bidderPubkey: BIDDER },
		{
			type: 'order-shipping',
			id: 'mock-shipping',
			createdAt: ago(2 * 3600),
			orderRef: 'mock-order-0998',
			sellerPubkey: SELLER,
			status: 'shipped',
			trackingUrl: 'https://example.com/track/MOCK123',
			carrier: 'DHL',
		},
		{
			type: 'order-payment-request',
			id: 'mock-payment-request',
			createdAt: ago(3 * 3600),
			orderRef: 'mock-order-0999',
			sellerPubkey: SELLER,
			amountSats: 15500,
		},
		{ type: 'auction-won', id: 'mock-won', createdAt: ago(5 * 3600), lot: theirLot },
		{ type: 'auction-comment', id: 'mock-live-chat', createdAt: ago(7 * 3600), lot: myLot, authorPubkey: BUYER, channel: 'live-chat' },
		{
			type: 'order-status',
			id: 'mock-status',
			createdAt: ago(20 * 3600),
			orderRef: 'mock-order-0997',
			sellerPubkey: SELLER,
			status: 'confirmed',
		},
		{ type: 'auction-live', id: 'mock-live', createdAt: ago(26 * 3600), lot: myLot },
		{ type: 'bid-verdict', id: 'mock-verdict', createdAt: ago(2 * 86400), lot: theirLot },
		{ type: 'auction-comment', id: 'mock-thread', createdAt: ago(3 * 86400), lot: myLot, authorPubkey: BIDDER, channel: 'thread' },
		{
			type: 'product-comment',
			id: 'mock-product-comment',
			createdAt: ago(4 * 86400),
			productKey: `30402:${SELLER}:mock-product`,
			authorPubkey: BUYER,
		},
		{ type: 'auction-settlement', id: 'mock-settlement', createdAt: ago(10 * 86400), lot: myLot },
	]
}
