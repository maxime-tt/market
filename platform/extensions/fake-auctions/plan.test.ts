import { describe, expect, test } from 'bun:test'
import { FAKE_LOT_ITEMS } from './lots'
import { buildPlan, DEFAULT_SETTINGS, mixDurations, parseSettings, planSummary, startTimes } from './plan'

/** A repeatable stand-in for Math.random. */
function seeded(seed = 1) {
	let x = seed
	return () => {
		x = (x * 16807) % 2147483647
		return (x - 1) / 2147483646
	}
}
const NOW = 1_800_000_000

describe('parseSettings', () => {
	test('accepts the defaults', () => {
		expect(parseSettings(DEFAULT_SETTINGS)).toEqual({ ok: true, settings: DEFAULT_SETTINGS })
	})
	test('refuses bad counts, durations and spans', () => {
		expect(parseSettings({ ...DEFAULT_SETTINGS, count: 0 }).ok).toBe(false)
		expect(parseSettings({ ...DEFAULT_SETTINGS, count: 101 }).ok).toBe(false)
		expect(parseSettings({ ...DEFAULT_SETTINGS, count: 2.5 }).ok).toBe(false)
		expect(parseSettings({ ...DEFAULT_SETTINGS, durations: [] }).ok).toBe(false)
		expect(parseSettings({ ...DEFAULT_SETTINGS, durations: [61] }).ok).toBe(false)
		expect(parseSettings({ ...DEFAULT_SETTINGS, spanSec: 42 }).ok).toBe(false)
		expect(parseSettings(null).ok).toBe(false)
	})
})

describe('mixDurations', () => {
	test('spreads the durations evenly, in a shuffled order', () => {
		const mix = mixDurations([300, 420, 900, 3600, 172800], 21, seeded())
		expect(mix).toHaveLength(21)
		const counts = new Map<number, number>()
		for (const d of mix) counts.set(d, (counts.get(d) ?? 0) + 1)
		expect([...counts.values()].every((n) => n === 4 || n === 5)).toBe(true)
		expect(counts.size).toBe(5)
	})
})

describe('startTimes', () => {
	test('first now, last at the end of the span, evenly between', () => {
		const t = startTimes(4, 9 * 3600, NOW)
		expect(t).toEqual([NOW, NOW + 3 * 3600, NOW + 6 * 3600, NOW + 9 * 3600])
	})
	test('a span of 0 still leaves a short gap', () => {
		const t = startTimes(3, 0, NOW)
		expect(t[0]).toBe(NOW)
		expect(t[2] - t[0]).toBeLessThan(30)
	})
})

describe('buildPlan', () => {
	test('unique ids, every lot titled, repeats numbered', () => {
		const lots = buildPlan({ ...DEFAULT_SETTINGS, count: FAKE_LOT_ITEMS.length + 3 }, NOW, seeded())
		expect(new Set(lots.map((l) => l.d)).size).toBe(lots.length)
		expect(lots.filter((l) => l.title.endsWith('No. 2'))).toHaveLength(3)
		for (const lot of lots) {
			expect(lot.startPrice).toBeGreaterThanOrEqual(21)
			expect(lot.minIncrement).toBeGreaterThanOrEqual(1)
			expect(DEFAULT_SETTINGS.durations).toContain(lot.durationSec)
		}
	})
})

describe('planSummary', () => {
	test('gap, last start, finish and mix', () => {
		const s = planSummary(DEFAULT_SETTINGS, NOW)
		expect(s.gapSec).toBe(Math.round((9 * 3600) / 20))
		expect(s.lastStartAt).toBe(NOW + 9 * 3600)
		expect(s.doneBy).toBe(NOW + 9 * 3600 + 48 * 3600)
		expect(s.mix.reduce((n, row) => n + row.count, 0)).toBe(21)
	})
})
