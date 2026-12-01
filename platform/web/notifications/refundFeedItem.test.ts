import { describe, expect, test } from 'bun:test'
import { categoryOf, notificationActionsFor, presentFeedItem, refundFeedItem } from './feed'

const seller = 'a'.repeat(64)
const coordinate = `1440:${seller}:red-hat`

describe('refundFeedItem (ADR-0070)', () => {
	test('names the sats back in the wallet and offers Bid again', () => {
		const item = refundFeedItem('b'.repeat(64), coordinate, 25000, 1_796_000_000)
		expect(item).not.toBeNull()
		if (!item) return
		expect(item.type).toBe('bid-refunded')
		expect(categoryOf(item)).toBe('bids')
		expect(presentFeedItem(item).title).toBe('25,000 sats back in your wallet')
		expect(presentFeedItem(item).body).toContain('red-hat')
		expect(notificationActionsFor(item)[0]?.label).toBe('Bid again')
	})

	test('one item per bid, and nothing for an unreadable lot or zero sats', () => {
		expect(refundFeedItem('b'.repeat(64), coordinate, 10, 1)?.id).toBe(`bid-refunded:${'b'.repeat(64)}`)
		expect(refundFeedItem('b'.repeat(64), 'not-a-lot', 10, 1)).toBeNull()
		expect(refundFeedItem('b'.repeat(64), coordinate, 0, 1)).toBeNull()
	})
})
