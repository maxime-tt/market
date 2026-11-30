import { describe, expect, test } from 'bun:test'
import { productRowListSource } from './StorefrontBlockSlots'

/**
 * The list source of a `ProductRow` turns a list's admitted coordinates into
 * what its two reads need: the relay filter (`authors` + `d` tags) and the whole
 * coordinates the products index resolves by address. These are pure and
 * network-free: the reads themselves are the integrations the live tests cover;
 * what can break silently here is the coordinate parsing — a `1440:` auction
 * item leaking into a product row, or a `d` tag sliced in half.
 */
describe('productRowListSource', () => {
	const author = 'a'.repeat(64)
	const other = 'b'.repeat(64)

	test('keeps product coordinates in list order and drops auction items', () => {
		const items = [`30402:${author}:tee`, `1440:${author}:lot-1`, `30402:${other}:mug`]
		expect(productRowListSource(items)).toEqual({
			authors: [author, other],
			dTags: ['tee', 'mug'],
			coordinates: [`30402:${author}:tee`, `30402:${other}:mug`],
		})
	})

	test('dedupes repeated authors and d tags, preserving list order', () => {
		const items = [`30402:${author}:tee`, `30402:${author}:tee`, `30402:${author}:mug`]
		expect(productRowListSource(items)).toEqual({
			authors: [author],
			dTags: ['tee', 'mug'],
			coordinates: [`30402:${author}:tee`, `30402:${author}:mug`],
		})
	})

	test('ignores malformed coordinates and an empty list', () => {
		expect(productRowListSource([])).toEqual({ authors: [], dTags: [], coordinates: [] })
		expect(productRowListSource(undefined)).toEqual({ authors: [], dTags: [], coordinates: [] })
		expect(productRowListSource(['30402:only-two-parts', '1440', 'not-a-coordinate'])).toEqual({
			authors: [],
			dTags: [],
			coordinates: [],
		})
	})

	test('a d tag that contains a colon survives intact', () => {
		expect(productRowListSource([`30402:${author}:weird:d`])).toEqual({
			authors: [author],
			dTags: ['weird:d'],
			coordinates: [`30402:${author}:weird:d`],
		})
	})

	// The index resolves by address, so the coordinate is handed over verbatim —
	// not rebuilt from the parts, which would drop a colon from a `d` tag.
	test('the coordinates are the list items themselves', () => {
		const coordinate = `30402:${author}:weird:d`
		expect(productRowListSource([coordinate]).coordinates).toEqual([coordinate])
	})
})
