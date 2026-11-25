import { describe, expect, test } from 'bun:test'
import { addItem, removeItem, reorderItems } from './listMembership'

const A = '30402:aa:a'
const B = '30402:bb:b'
const C = '30402:cc:c'

describe('list membership', () => {
	test('add is append-preserving and dedup', () => {
		expect(addItem([A, B], C)).toEqual({ ok: true, value: [A, B, C] })
		expect(addItem([A, B], A)).toEqual({ ok: false, error: 'already-listed' })
	})

	test('remove drops the coordinate, or reports it was not there', () => {
		expect(removeItem([A, B, C], B)).toEqual({ ok: true, value: [A, C] })
		expect(removeItem([A, B], C)).toEqual({ ok: false, error: 'not-listed' })
	})

	test('reorder moves one item and keeps the rest in order', () => {
		expect(reorderItems([A, B, C], 2, 0)).toEqual({ ok: true, value: [C, A, B] })
		expect(reorderItems([A, B, C], 0, 2)).toEqual({ ok: true, value: [B, C, A] })
		expect(reorderItems([A, B], 5, 0)).toEqual({ ok: false, error: 'out-of-range' })
	})
})
