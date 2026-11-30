import { describe, expect, test } from 'bun:test'
import { categoryOf, FEED_FILTERS, notificationActionsFor, type NotificationFeedItemType } from './feed'
import { isMockFeedEnabled, mockFeedItems } from './devMockFeed'

const ALL_TYPES: readonly NotificationFeedItemType[] = [
	'order',
	'order-payment-request',
	'order-status',
	'order-shipping',
	'message',
	'auction-bid',
	'auction-live',
	'auction-settlement',
	'auction-comment',
	'product-comment',
	'bid-outbid',
	'bid-verdict',
	'auction-won',
]

describe('devMockFeed', () => {
	test('samples every item type and fills every chip, each with a primary action', () => {
		const items = mockFeedItems(1_800_000_000)
		expect(new Set(items.map((item) => item.type))).toEqual(new Set(ALL_TYPES))
		const categories = new Set(items.map(categoryOf))
		for (const { id } of FEED_FILTERS) if (id !== 'all') expect(categories.has(id)).toBe(true)
		for (const item of items) expect(notificationActionsFor(item).some((action) => action.primary)).toBe(true)
	})

	test('is off outside development builds', () => {
		expect(process.env.NODE_ENV).not.toBe('development')
		expect(isMockFeedEnabled()).toBe(false)
	})
})
