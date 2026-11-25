import { describe, expect, test } from 'bun:test'
import { admitListEvent, admitListItem, admitListItems } from './listAdmission'
import { LIST_PRIVATE_MARKER } from './listConstants'

const SELLER = 'a'.repeat(64)
const PRODUCT = `30402:${SELLER}:mug-1`
const LOT = `1440:${SELLER}:lot-1`

const listTags = (items: string[], marker = 'market_list', id = 'd-1234567') => [
	['d', id],
	['l', marker],
	...items.map((item) => ['a', item]),
]

describe('admitListItem', () => {
	test('admits a product and an arena-lot coordinate (1440, not 30408)', () => {
		expect(admitListItem(PRODUCT)).toEqual({ ok: true, value: PRODUCT })
		expect(admitListItem(LOT)).toEqual({ ok: true, value: LOT })
	})

	test('names the failing constraint on every rejection', () => {
		expect(admitListItem('30402:not-hex:mug')).toEqual({ ok: false, error: { item: '30402:not-hex:mug', reason: 'invalid-author' } })
		expect(admitListItem('30402:abcdef:mug')).toEqual({ ok: false, error: { item: '30402:abcdef:mug', reason: 'invalid-author' } })
		expect(admitListItem('30405:' + 'a'.repeat(64) + ':c')).toEqual({
			ok: false,
			error: { item: `30405:${'a'.repeat(64)}:c`, reason: 'unknown-item-kind' },
		})
		expect(admitListItem(`30402:${SELLER}:`)).toEqual({ ok: false, error: { item: `30402:${SELLER}:`, reason: 'missing-d' } })
		expect(admitListItem(`30402:${SELLER}`)).toEqual({ ok: false, error: { item: `30402:${SELLER}`, reason: 'malformed-coordinate' } })
		expect(admitListItem('not-a-coordinate-at-all-x')).toEqual({
			ok: false,
			error: { item: 'not-a-coordinate-at-all-x', reason: 'malformed-coordinate' },
		})
	})

	test('partitions items without dropping the good ones (R9)', () => {
		expect(admitListItems([PRODUCT, 'bad', LOT])).toEqual({
			accepted: [PRODUCT, LOT],
			rejected: [{ item: 'bad', reason: 'malformed-coordinate' }],
		})
	})
})

describe('admitListEvent', () => {
	test('admits a public list and its items', () => {
		expect(admitListEvent({ kind: 30003, tags: listTags([PRODUCT, LOT]) })).toEqual({
			ok: true,
			value: { id: 'd-1234567', visibility: 'public', items: [PRODUCT, LOT], rejectedItems: [] },
		})
	})

	test('a zero-item list is valid', () => {
		expect(admitListEvent({ kind: 30003, tags: listTags([]) })).toEqual({
			ok: true,
			value: { id: 'd-1234567', visibility: 'public', items: [], rejectedItems: [] },
		})
	})

	test('admits a private list and classifies it', () => {
		const verdict = admitListEvent({
			kind: 30003,
			tags: [
				['d', 'd-1234567'],
				['l', LIST_PRIVATE_MARKER],
			],
		})
		expect(verdict).toEqual({ ok: true, value: { id: 'd-1234567', visibility: 'private', items: [], rejectedItems: [] } })
	})

	test('excludes a foreign 30003 bookmark set, which carries neither marker (R4)', () => {
		expect(
			admitListEvent({
				kind: 30003,
				tags: [
					['d', 'my-bookmarks'],
					['a', PRODUCT],
				],
			}),
		).toEqual({
			ok: false,
			error: { reason: 'unknown-marker', marker: undefined },
		})
	})

	test('rejects a different kind', () => {
		expect(admitListEvent({ kind: 30405, tags: listTags([]) })).toEqual({ ok: false, error: { reason: 'not-a-list', kind: 30405 } })
	})

	test('rejects an implausible or missing d', () => {
		expect(admitListEvent({ kind: 30003, tags: [['l', 'market_list']] })).toEqual({ ok: false, error: { reason: 'invalid-id', id: '' } })
		expect(
			admitListEvent({
				kind: 30003,
				tags: [
					['d', 'x'],
					['l', 'market_list'],
				],
			}),
		).toEqual({
			ok: false,
			error: { reason: 'invalid-id', id: 'x' },
		})
	})

	test('a malformed item is reported, not fatal (R9)', () => {
		expect(admitListEvent({ kind: 30003, tags: listTags([PRODUCT, 'broken']) })).toEqual({
			ok: true,
			value: {
				id: 'd-1234567',
				visibility: 'public',
				items: [PRODUCT],
				rejectedItems: [{ item: 'broken', reason: 'malformed-coordinate' }],
			},
		})
	})
})
