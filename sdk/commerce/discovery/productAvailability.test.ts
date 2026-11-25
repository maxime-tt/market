import { describe, expect, test } from 'bun:test'
import { isProductInStock, productStockState } from './productAvailability'

describe('productStockState', () => {
	test('reads the three claims and the absence of a claim', () => {
		expect(productStockState({ tags: [['visibility', 'pre-order']] })).toEqual({ kind: 'pre-order' })
		expect(productStockState({ tags: [['stock', '3']] })).toEqual({ kind: 'in-stock', quantity: 3 })
		expect(productStockState({ tags: [['stock', '0']] })).toEqual({ kind: 'out-of-stock' })
		expect(productStockState({ tags: [] })).toEqual({ kind: 'not-stated' })
	})

	test('unusable stock text is no claim, not zero', () => {
		expect(productStockState({ tags: [['stock', 'unknown']] })).toEqual({ kind: 'not-stated' })
		expect(productStockState({ tags: [['stock', '']] })).toEqual({ kind: 'not-stated' })
	})
})

describe('isProductInStock', () => {
	test('treats preorder as available even without stock', () => {
		expect(isProductInStock({ tags: [['visibility', 'pre-order']] })).toBe(true)
	})

	test('requires a positive parseable stock tag for on-sale items', () => {
		expect(
			isProductInStock({
				tags: [
					['visibility', 'on-sale'],
					['stock', '3'],
				],
			}),
		).toBe(true)
		expect(isProductInStock({ tags: [['stock', '0']] })).toBe(false)
	})

	test('missing or unusable stock is not a sold-out claim', () => {
		expect(isProductInStock({ tags: [] })).toBe(true)
		expect(isProductInStock({ tags: [['stock', 'unknown']] })).toBe(true)
	})
})