/**
 * Tests for the arena chain clock (`arenaClock.ts`).
 *
 * Pure and deterministic: the wall clock is an argument, so fresh/stale and the
 * monotonic guard are pinned exactly. No network, no relay.
 */
import { describe, expect, test } from 'bun:test'

import { ARENA_CHAIN_CLOCK_STALE_AFTER_SEC, arenaChainClock, arenaChainClockStoodStillSec, type ArenaChainClockCommitment } from './arenaClock'
import type { ArenaChainClockModel } from './view'

const NOW = 1_700_000_000

function commitment(over: Partial<ArenaChainClockCommitment> = {}): ArenaChainClockCommitment {
	return { height: 10, appHash: 'aaaa', time: NOW - 5, validatorPubkey: 'validator-1', relays: ['wss://a'], ...over }
}

describe('arenaChainClock — the anchored reading', () => {
	test('no commitment is honestly unknown: no time, no height, no age, never a zero', () => {
		const clock = arenaChainClock({ stateCommitments: [], commitmentForks: [], now: NOW })
		expect(clock.time).toBeNull()
		expect(clock.height).toBeNull()
		expect(clock.ageSec).toBeNull()
		expect(clock.freshness).toBe('unknown')
		expect(clock.rulesTime).toBeNull()
		expect(clock.rulesHeight).toBeNull()
		expect(clock.refusedHeights).toEqual([])
		expect(clock.regressionRefused).toBe(false)
	})

	test('a commitment anchors the clock: time, height, validator and relays, with an age and a fresh state', () => {
		const clock = arenaChainClock({
			stateCommitments: [commitment({ height: 42, time: NOW - 30, validatorPubkey: 'validator-9', relays: ['wss://a', 'wss://b'] })],
			commitmentForks: [],
			now: NOW,
		})
		expect(clock.time).toBe(NOW - 30)
		expect(clock.height).toBe(42)
		expect(clock.validatorPubkey).toBe('validator-9')
		expect(clock.relays).toEqual(['wss://a', 'wss://b'])
		expect(clock.ageSec).toBe(30)
		expect(clock.freshness).toBe('fresh')
		// The rules clock is the same anchored instant, named for the rules consumer.
		expect(clock.rulesTime).toBe(NOW - 30)
		expect(clock.rulesHeight).toBe(42)
	})

	test('the highest height wins, and the newest time at that height wins', () => {
		const clock = arenaChainClock({
			stateCommitments: [
				commitment({ height: 10, appHash: 'aaaa', time: NOW - 5 }),
				commitment({ height: 20, appHash: 'bbbb', time: NOW - 40 }),
				commitment({ height: 20, appHash: 'bbbb', time: NOW - 1 }),
			],
			commitmentForks: [],
			now: NOW,
		})
		expect(clock.height).toBe(20)
		expect(clock.time).toBe(NOW - 1)
		expect(clock.ageSec).toBe(1)
	})

	test('a commitment that states no time is unknown freshness but keeps its height, and the rules time is null', () => {
		const clock = arenaChainClock({ stateCommitments: [commitment({ height: 7, time: null })], commitmentForks: [], now: NOW })
		expect(clock.height).toBe(7)
		expect(clock.time).toBeNull()
		expect(clock.ageSec).toBeNull()
		expect(clock.freshness).toBe('unknown')
		expect(clock.rulesTime).toBeNull()
	})
})

describe('arenaChainClock — freshness thresholds', () => {
	test('at exactly the threshold the clock is still fresh', () => {
		const clock = arenaChainClock({
			stateCommitments: [commitment({ time: NOW - ARENA_CHAIN_CLOCK_STALE_AFTER_SEC })],
			commitmentForks: [],
			now: NOW,
		})
		expect(clock.ageSec).toBe(ARENA_CHAIN_CLOCK_STALE_AFTER_SEC)
		expect(clock.freshness).toBe('fresh')
	})

	test('past the threshold the clock is stale', () => {
		const clock = arenaChainClock({
			stateCommitments: [commitment({ time: NOW - ARENA_CHAIN_CLOCK_STALE_AFTER_SEC - 1 })],
			commitmentForks: [],
			now: NOW,
		})
		expect(clock.freshness).toBe('stale')
	})
})

describe('arenaChainClock — the fork refusal', () => {
	test('a forked height does not advance the rules clock; the next agreed height is used and the fork is named', () => {
		const clock = arenaChainClock({
			stateCommitments: [
				commitment({ height: 30, appHash: 'forked', time: NOW - 1 }),
				commitment({ height: 20, appHash: 'agreed', time: NOW - 10 }),
			],
			commitmentForks: [{ height: 30 }],
			now: NOW,
		})
		expect(clock.height).toBe(20)
		expect(clock.time).toBe(NOW - 10)
		expect(clock.refusedHeights).toEqual([30])
	})

	test('when every commitment is forked there is no agreed anchor, and the forks are named', () => {
		const clock = arenaChainClock({
			stateCommitments: [commitment({ height: 30, appHash: 'forked', time: NOW - 1 })],
			commitmentForks: [{ height: 30 }],
			now: NOW,
		})
		expect(clock.time).toBeNull()
		expect(clock.height).toBeNull()
		expect(clock.freshness).toBe('unknown')
		expect(clock.refusedHeights).toEqual([30])
	})
})

describe('arenaChainClock — the monotonic guard', () => {
	test('a later reading at a lower height is refused: the clock keeps the earlier reading and says so', () => {
		const previous = arenaChainClock({ stateCommitments: [commitment({ height: 50, time: NOW - 5 })], commitmentForks: [], now: NOW })
		const next = arenaChainClock({
			stateCommitments: [commitment({ height: 40, time: NOW + 1 })],
			commitmentForks: [],
			now: NOW + 10,
			previous,
		})
		expect(next.height).toBe(50)
		expect(next.time).toBe(NOW - 5)
		expect(next.ageSec).toBe(15)
		expect(next.regressionRefused).toBe(true)
	})

	test('a later reading at the same height with an older time is refused', () => {
		const previous = arenaChainClock({ stateCommitments: [commitment({ height: 50, time: NOW - 1 })], commitmentForks: [], now: NOW })
		const next = arenaChainClock({
			stateCommitments: [commitment({ height: 50, time: NOW - 5 })],
			commitmentForks: [],
			now: NOW,
			previous,
		})
		expect(next.time).toBe(NOW - 1)
		expect(next.regressionRefused).toBe(true)
	})

	test('a later reading at the same height with a newer time advances (the heartbeat case)', () => {
		const previous = arenaChainClock({ stateCommitments: [commitment({ height: 50, time: NOW - 5 })], commitmentForks: [], now: NOW })
		const next = arenaChainClock({
			stateCommitments: [commitment({ height: 50, time: NOW - 1 })],
			commitmentForks: [],
			now: NOW,
			previous,
		})
		expect(next.time).toBe(NOW - 1)
		expect(next.regressionRefused).toBe(false)
	})

	test('a later reading at a higher height advances', () => {
		const previous = arenaChainClock({ stateCommitments: [commitment({ height: 50, time: NOW - 5 })], commitmentForks: [], now: NOW })
		const next = arenaChainClock({
			stateCommitments: [commitment({ height: 60, time: NOW + 1 })],
			commitmentForks: [],
			now: NOW + 1,
			previous,
		})
		expect(next.height).toBe(60)
		expect(next.regressionRefused).toBe(false)
	})

	test('a reading with no agreed commitment holds the last known anchor rather than blanking it', () => {
		const previous = arenaChainClock({ stateCommitments: [commitment({ height: 50, time: NOW - 5 })], commitmentForks: [], now: NOW })
		const next = arenaChainClock({ stateCommitments: [], commitmentForks: [], now: NOW + 20, previous })
		expect(next.height).toBe(50)
		expect(next.time).toBe(NOW - 5)
		expect(next.ageSec).toBe(25)
		expect(next.regressionRefused).toBe(false)
	})
})

// =========================================================================
// Staleness and a standstill are different facts
//
// `freshness: 'stale'` is the age of the anchored time and cannot say *why* it
// is old: a chain that stopped producing blocks and a read that stopped
// delivering them age it identically. `stoodStillSec` is the window the app
// itself watched — it grows only while a reading is taken and the anchor does
// not move — which is what a surface may state as "the chain has not advanced".
// =========================================================================

const S = ARENA_CHAIN_CLOCK_STALE_AFTER_SEC

describe('arenaChainClock — the standstill window', () => {
	test('an anchor this reading moved starts the window at zero', () => {
		const previous = arenaChainClock({ stateCommitments: [commitment({ height: 10, time: NOW - 60 })], commitmentForks: [], now: NOW })
		expect(previous.stoodStillSec).toBe(0)
		expect(previous.standingSince).toBe(NOW)

		const next = arenaChainClock({ stateCommitments: [commitment({ height: 11, time: NOW })], commitmentForks: [], now: NOW + 30, previous })
		expect(next.observedAt).toBe(NOW + 30)
		expect(next.standingSince).toBe(NOW + 30)
		expect(next.stoodStillSec).toBe(0)
	})

	test('a stale reading that nothing has been watched on yet is not a standstill', () => {
		// The page opens on a chain whose newest committed time is already past the
		// threshold: the age is stale, and the app has witnessed nothing about the
		// chain — the window is zero, never the age in disguise.
		const stale = arenaChainClock({
			stateCommitments: [commitment({ height: 90, time: NOW - S - 5 })],
			commitmentForks: [],
			now: NOW,
		})
		expect(stale.freshness).toBe('stale')
		expect(stale.stoodStillSec).toBe(0)
	})

	test('the same anchor across readings grows the window, while the age grows with it', () => {
		const held = [commitment({ height: 90, appHash: 'aaaa', time: NOW - S - 5 })]
		const first = arenaChainClock({ stateCommitments: held, commitmentForks: [], now: NOW })
		// Fifteen minutes of the page re-reading the chain's committed state, and the
		// anchor has not moved: the window says so — the one fact that names the
		// chain, where the age alone says only that the time is old.
		const watched = arenaChainClock({ stateCommitments: held, commitmentForks: [], now: NOW + 900, previous: first })
		expect(watched.freshness).toBe('stale')
		expect(watched.ageSec).toBe(S + 905)
		expect(watched.stoodStillSec).toBe(900)
		expect(watched.standingSince).toBe(NOW)

		// A chain that moved in the meantime is not a standstill, however old the
		// anchor it moved to is: the window restarts at that reading.
		const moved = arenaChainClock({
			stateCommitments: [commitment({ height: 91, appHash: 'bbbb', time: NOW + 890 })],
			commitmentForks: [],
			now: NOW + 900,
			previous: watched,
		})
		expect(moved.regressionRefused).toBe(false)
		expect(moved.stoodStillSec).toBe(0)
		expect(moved.standingSince).toBe(NOW + 900)
	})

	test('a reading with no anchor states no window at all, never a zero', () => {
		const none = arenaChainClock({ stateCommitments: [], commitmentForks: [], now: NOW })
		expect(none.observedAt).toBe(NOW)
		expect(none.standingSince).toBeNull()
		expect(none.stoodStillSec).toBeNull()
		// Every commitment forked: still no agreed anchor, so still no window.
		const forked = arenaChainClock({ stateCommitments: [commitment({ height: 30 })], commitmentForks: [{ height: 30 }], now: NOW })
		expect(forked.stoodStillSec).toBeNull()
	})

	test('re-deriving a reading with a fresher wall clock keeps measuring one window', () => {
		// The page's own ticking clock re-derives the reading every render; the window
		// must not restart on each derivation, or it could never pass the threshold.
		const held = [commitment({ height: 90, time: NOW - S - 5 })]
		const first = arenaChainClock({ stateCommitments: held, commitmentForks: [], now: NOW })
		const again = arenaChainClock({ stateCommitments: held, commitmentForks: [], now: NOW + 120, previous: first })
		const later = arenaChainClock({ stateCommitments: held, commitmentForks: [], now: NOW + 300, previous: again })
		expect(again.stoodStillSec).toBe(120)
		expect(later.standingSince).toBe(NOW)
		expect(later.stoodStillSec).toBe(300)
	})

	test('a plain model as previous starts a window rather than inventing one', () => {
		// A model from a source that kept only the base shape carries no instant to
		// start from: the window begins here, honestly, instead of claiming the time
		// since a reading it cannot see.
		const model: ArenaChainClockModel = {
			time: NOW - 5,
			height: 50,
			validatorPubkey: null,
			relays: [],
			ageSec: 5,
			freshness: 'fresh',
			rulesTime: NOW - 5,
			rulesHeight: 50,
			refusedHeights: [],
			regressionRefused: false,
		}
		const next = arenaChainClock({ stateCommitments: [commitment({ height: 50, time: NOW - 5 })], commitmentForks: [], now: NOW + 30, previous: model })
		expect(next.standingSince).toBe(NOW + 30)
		expect(next.stoodStillSec).toBe(0)
	})
})

describe('arenaChainClockStoodStillSec', () => {
	test('reads the window off a reading and nothing off a plain model', () => {
		const reading = arenaChainClock({ stateCommitments: [commitment({ height: 10 })], commitmentForks: [], now: NOW })
		expect(arenaChainClockStoodStillSec(reading)).toBe(0)
		expect(arenaChainClockStoodStillSec(null)).toBeNull()
		// A clock that carries only the base model states no window: `null`, never
		// `0` — "this clock cannot state a window" and "the anchor just moved" are
		// different claims, and a surface must not render the second from the first.
		const plain: ArenaChainClockModel = {
			time: NOW - 5,
			height: 10,
			validatorPubkey: null,
			relays: [],
			ageSec: 5,
			freshness: 'fresh',
			rulesTime: NOW - 5,
			rulesHeight: 10,
			refusedHeights: [],
			regressionRefused: false,
		}
		expect(arenaChainClockStoodStillSec(plain)).toBeNull()
	})
})
