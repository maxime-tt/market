import { beforeEach, describe, expect, test } from 'bun:test'
import {
	arenaReturningStore,
	arenaReturningTotal,
	clearArenaReturning,
	markArenaReturning,
	resetArenaReturning,
} from './arenaReturningStore'

describe('arenaReturningStore (ADR-0066)', () => {
	beforeEach(() => resetArenaReturning())
	test('sums signed, unclaimed refunds by bid', () => {
		markArenaReturning('a', 500)
		markArenaReturning('b', 250)
		markArenaReturning('a', 500)
		expect(arenaReturningTotal(arenaReturningStore.state)).toBe(750)
	})
	test('a claimed refund leaves the total', () => {
		markArenaReturning('a', 500)
		markArenaReturning('b', 250)
		clearArenaReturning(['a'])
		expect(arenaReturningTotal(arenaReturningStore.state)).toBe(250)
	})
	test('ignores non-positive amounts', () => {
		markArenaReturning('a', 0)
		markArenaReturning('b', Number.NaN)
		expect(arenaReturningTotal(arenaReturningStore.state)).toBe(0)
	})
})
