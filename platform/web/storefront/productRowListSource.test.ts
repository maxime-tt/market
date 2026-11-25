import { describe, expect, test } from 'bun:test'
import { productRowListSource } from './StorefrontBlockSlots'

/**
 * The list source of a `ProductRow` turns a list's admitted coordinates into
 * the filter its read uses. These are pure and network-free: the read against a
 * relay is the integration the live test covers; what can break silently here
 * is the coordinate parsing — a `1440:` auction item leaking into a product
 * row, or a `d` tag sliced in half.
 */
describe('productRowListSource', () => {
	const author = 'a'.repeat(64)
	const other = 'b'.repeat(64)

	test('keeps product coordinates in list order and drops auction items', () => {
		const items = [`30402:${author}:tee`, `1440:${author}:lot-1`, `30402:${other}:mug`]
		expect(productRowListSource(items)).toEqual({ authors: [author, other], dTags: ['tee', 'mug'] })
	})

	test('dedupes repeated authors and d tags, preserving list order', () => {
		const items = [`30402:${author}:tee`, `30402:${author}:tee`, `30402:${author}:mug`]
		expect(productRowListSource(items)).toEqual({ authors: [author], dTags: ['tee', 'mug'] })
	})

	test('ignores malformed coordinates and an empty list', () => {
		expect(productRowListSource([])).toEqual({ authors: [], dTags: [] })
		expect(productRowListSource(undefined)).toEqual({ authors: [], dTags: [] })
		expect(productRowListSource(['30402:only-two-parts', '1440', 'not-a-coordinate'])).toEqual({ authors: [], dTags: [] })
	})

	test('a d tag that contains a colon survives intact', () => {
		expect(productRowListSource([`30402:${author}:weird:d`])).toEqual({ authors: [author], dTags: ['weird:d'] })
	})
})
