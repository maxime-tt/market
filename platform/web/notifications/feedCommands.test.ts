/**
 * platform/web/notifications/feedCommands.test.ts — the panel's two commands act on the order's CURRENT relay
 * state, never on the notification's snapshot (ADR-0054 §3): a step that no longer applies is refused and
 * nothing is published.
 */
import { describe, expect, test } from 'bun:test'
import { FeedCommandRefused, runFeedCommand, type FeedCommandOrder, type FeedCommandPorts } from './feedCommands'

const SELLER = 'b'.repeat(64)
const BUYER = 'c'.repeat(64)

function order({ status, shipped = false }: { status?: string; shipped?: boolean }): FeedCommandOrder {
	return {
		order: {
			id: 'order-event-id',
			pubkey: BUYER,
			tags: [
				['p', SELLER],
				['type', '1'],
				['order', 'ord-1'],
			],
		},
		latestStatus: status ? { tags: [['status', status]] } : undefined,
		shippingUpdates: shipped ? [{ tags: [['status', 'shipped']] }] : [],
	}
}

function ports(me: string, current: FeedCommandOrder | null) {
	const published: Array<{ orderEventId: string; status: string }> = []
	const fetched: string[] = []
	const value: FeedCommandPorts = {
		me,
		fetchOrder: async (ref) => {
			fetched.push(ref)
			return current
		},
		publishStatus: async (input) => {
			published.push(input)
		},
	}
	return { value, published, fetched }
}

describe('confirm-order', () => {
	test('re-reads the order and publishes `confirmed` on its creation event when it is still pending', async () => {
		const p = ports(SELLER, order({}))
		await expect(runFeedCommand('confirm-order', 'ord-1', p.value)).resolves.toEqual({ published: 'confirmed', previous: 'pending' })
		expect(p.fetched).toEqual(['ord-1'])
		expect(p.published).toEqual([{ orderEventId: 'order-event-id', status: 'confirmed' }])
	})

	test('refuses an order that moved on since the notification, publishing nothing', async () => {
		for (const status of ['confirmed', 'processing', 'completed', 'cancelled']) {
			const p = ports(SELLER, order({ status }))
			await expect(runFeedCommand('confirm-order', 'ord-1', p.value)).rejects.toThrow(`This order is already ${status}.`)
			expect(p.published).toEqual([])
		}
	})

	test('refuses anyone but the seller', async () => {
		const p = ports(BUYER, order({}))
		await expect(runFeedCommand('confirm-order', 'ord-1', p.value)).rejects.toBeInstanceOf(FeedCommandRefused)
		expect(p.published).toEqual([])
	})

	test('refuses when the order cannot be read', async () => {
		const p = ports(SELLER, null)
		await expect(runFeedCommand('confirm-order', 'ord-1', p.value)).rejects.toThrow(/could not be read/)
		expect(p.published).toEqual([])
	})
})

describe('mark-received', () => {
	test('publishes `completed` for a processing order the seller marked shipped', async () => {
		const p = ports(BUYER, order({ status: 'processing', shipped: true }))
		await expect(runFeedCommand('mark-received', 'ord-1', p.value)).resolves.toEqual({ published: 'completed', previous: 'processing' })
		expect(p.published).toEqual([{ orderEventId: 'order-event-id', status: 'completed' }])
	})

	test('refuses an order not yet shipped, or no longer processing', async () => {
		const notShipped = ports(BUYER, order({ status: 'processing' }))
		await expect(runFeedCommand('mark-received', 'ord-1', notShipped.value)).rejects.toThrow('This order has not been marked shipped yet.')
		const done = ports(BUYER, order({ status: 'completed', shipped: true }))
		await expect(runFeedCommand('mark-received', 'ord-1', done.value)).rejects.toThrow(/completed/)
		expect([...notShipped.published, ...done.published]).toEqual([])
	})

	test('refuses anyone but the buyer', async () => {
		const p = ports(SELLER, order({ status: 'processing', shipped: true }))
		await expect(runFeedCommand('mark-received', 'ord-1', p.value)).rejects.toThrow('Only the buyer')
		expect(p.published).toEqual([])
	})
})
