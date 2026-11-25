import { describe, expect, test } from 'bun:test'
import type { HistoryEntry } from '@cashu/coco-core'
import { projectWalletHistoryEntry } from './walletHistory'

/**
 * The pure projection from the engine's `HistoryEntry` to the view's row. The direction mapping and
 * the defensive amount read are the two things a wrong change here would silently corrupt on the
 * wallet surface, so they are pinned.
 */

const entry = (overrides: Record<string, unknown>): HistoryEntry =>
	({
		id: 'op:mint:abc',
		source: 'operation',
		operationId: 'abc',
		type: 'mint',
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_000_000,
		mintUrl: 'https://mint.example.com',
		unit: 'sat',
		state: 'finalized',
		amount: 21,
		...overrides,
	}) as unknown as HistoryEntry

describe('projectWalletHistoryEntry', () => {
	test('mint and receive are money in; melt and send are money out', () => {
		expect(projectWalletHistoryEntry(entry({ type: 'mint' })).direction).toBe('in')
		expect(projectWalletHistoryEntry(entry({ type: 'receive' })).direction).toBe('in')
		expect(projectWalletHistoryEntry(entry({ type: 'melt' })).direction).toBe('out')
		expect(projectWalletHistoryEntry(entry({ type: 'send' })).direction).toBe('out')
	})

	test('reads an Amount value object through toNumber()', () => {
		const row = projectWalletHistoryEntry(entry({ amount: { toNumber: () => 1234 } }))
		expect(row.amount).toBe(1234)
	})

	test('reads plain number, bigint and numeric string amounts', () => {
		expect(projectWalletHistoryEntry(entry({ amount: 42 })).amount).toBe(42)
		expect(projectWalletHistoryEntry(entry({ amount: 42n })).amount).toBe(42)
		expect(projectWalletHistoryEntry(entry({ amount: '42' })).amount).toBe(42)
	})

	test('an unreadable amount is 0, never a throw', () => {
		expect(projectWalletHistoryEntry(entry({ amount: undefined })).amount).toBe(0)
		expect(projectWalletHistoryEntry(entry({ amount: 'not-a-number' })).amount).toBe(0)
		expect(
			projectWalletHistoryEntry(
				entry({
					amount: {
						toNumber: () => {
							throw new Error('overflow')
						},
					},
				}),
			).amount,
		).toBe(0)
	})

	test('carries the lifecycle state verbatim and the error through', () => {
		const row = projectWalletHistoryEntry(entry({ state: 'rolled_back', error: 'mint unreachable' }))
		expect(row.state).toBe('rolled_back')
		expect(row.error).toBe('mint unreachable')
	})

	test('a missing state reads as unknown, not as a crash or a success', () => {
		expect(projectWalletHistoryEntry(entry({ state: undefined })).state).toBe('unknown')
	})
})
