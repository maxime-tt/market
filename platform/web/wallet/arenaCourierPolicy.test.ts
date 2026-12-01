import { describe, expect, test } from 'bun:test'
import { ARENA_CLAIM_RETRY_DELAYS_MS, arenaClaimRetryDelay, arenaMovesToSweep, highestArenaCommitment } from './arenaCourierPolicy'

describe('arena courier policy (ADR-0071)', () => {
	test('the first follow-up comes well inside the old 15 s hold, and the ladder ends', () => {
		expect(arenaClaimRetryDelay(0)).toBeLessThan(15_000)
		expect(ARENA_CLAIM_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(15_000)
		expect(arenaClaimRetryDelay(ARENA_CLAIM_RETRY_DELAYS_MS.length)).toBeNull()
	})

	test('a sweep skips claimed and in-flight moves', () => {
		const hints: [string, string][] = [
			['a', 'move-a'],
			['b', 'move-b'],
			['c', 'move-c'],
		]
		expect(arenaMovesToSweep(hints, new Set(['a']), new Set(['c']))).toEqual(['move-b'])
		expect(arenaMovesToSweep(hints, new Set(), new Set())).toEqual(['move-a', 'move-b', 'move-c'])
	})

	test('the head is the highest roster height, not the newest event', () => {
		// Live order seen on 2026-12-01: a lagging validator published 23825 after the others had 23826.
		const events = [
			{ pubkey: 'v3', height: 23825 },
			{ pubkey: 'v1', height: 23826 },
			{ pubkey: 'v2', height: 23826 },
			{ pubkey: 'v4', height: 23824 },
		]
		const parse = (event: { height: number }) => ({ height: event.height, time: event.height })
		expect(highestArenaCommitment(events, parse, ['v1', 'v2', 'v3', 'v4'])?.height).toBe(23826)
	})

	test('a commitment from outside the roster cannot raise the head', () => {
		const events = [
			{ pubkey: 'stranger', height: 99_999 },
			{ pubkey: 'v1', height: 10 },
		]
		const parse = (event: { height: number }) => ({ height: event.height })
		expect(highestArenaCommitment(events, parse, ['v1'])?.height).toBe(10)
		expect(highestArenaCommitment(events, parse, null)?.height).toBe(99_999)
	})

	test('an unanchored commitment is skipped, and none at all is null', () => {
		const parse = (event: { pubkey: string; bad?: boolean; height: number }) => {
			if (event.bad === true) throw new Error('unanchored')
			return { height: event.height }
		}
		expect(
			highestArenaCommitment(
				[
					{ pubkey: 'v1', bad: true, height: 50 },
					{ pubkey: 'v1', height: 7 },
				],
				parse,
				['v1'],
			)?.height,
		).toBe(7)
		expect(highestArenaCommitment([], parse, ['v1'])).toBeNull()
	})
})
