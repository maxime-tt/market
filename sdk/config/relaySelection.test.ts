import { describe, expect, test } from 'bun:test'
import {
	DEFAULT_RELAY_SELECTION,
	RELAY_SELECTION_CAP,
	isRelayHealthFresh,
	rankRelays,
	relayProbeCandidates,
	selectRelays,
	summarizeSamples,
	type RelayProbeSample,
	type RelaySelectionSettings,
	type RelayStat,
} from './relaySelection'

const NOW = 1_800_000_000

function stat(url: string, uptime: number, eose = 300, samples = 96): RelayStat {
	return {
		url,
		samples24h: samples,
		uptime24h: uptime,
		samples7d: samples * 7,
		uptime7d: uptime,
		medianOpenMs: 100,
		medianEoseMs: eose,
		lastAt: NOW,
		lastOk: true,
	}
}

const settings = (over: Partial<RelaySelectionSettings>): RelaySelectionSettings => ({ ...DEFAULT_RELAY_SELECTION, ...over })

describe('summarizeSamples', () => {
	test('uptime over 24 h and 7 days, medians from successful probes only', () => {
		const samples: RelayProbeSample[] = [
			{ url: 'wss://A.example/', at: NOW - 3 * 86400, ok: false, openMs: null, eoseMs: null, error: 'connect timeout' },
			{ url: 'wss://a.example', at: NOW - 600, ok: true, openMs: 100, eoseMs: 200 },
			{ url: 'wss://a.example', at: NOW - 300, ok: true, openMs: 300, eoseMs: 400 },
			{ url: 'wss://a.example', at: NOW - 60, ok: false, openMs: 50, eoseMs: null, error: 'no EOSE in time' },
			{ url: 'wss://old.example', at: NOW - 8 * 86400, ok: true, openMs: 1, eoseMs: 1 },
		]
		const [a, ...rest] = summarizeSamples(samples, NOW)
		expect(rest).toEqual([])
		expect(a.url).toBe('wss://a.example')
		expect(a.samples24h).toBe(3)
		expect(a.uptime24h).toBeCloseTo(2 / 3)
		expect(a.uptime7d).toBeCloseTo(2 / 4)
		expect(a.medianOpenMs).toBe(200)
		expect(a.medianEoseMs).toBe(300)
		expect(a.lastOk).toBe(false)
		expect(a.lastError).toBe('no EOSE in time')
	})

	test('ranks by uptime, then answer time', () => {
		const ranked = rankRelays([stat('wss://slow', 1, 900), stat('wss://flaky', 0.9, 100), stat('wss://fast', 1, 200)])
		expect(ranked.map((s) => s.url)).toEqual(['wss://fast', 'wss://slow', 'wss://flaky'])
	})
})

describe('selectRelays', () => {
	const stats = [
		stat('wss://a', 1, 100),
		stat('wss://b', 1, 200),
		stat('wss://c', 0.99, 100),
		stat('wss://d', 0.98, 100),
		stat('wss://e', 0.96, 100),
		stat('wss://f', 0.95, 100),
		stat('wss://g', 0.94, 100),
		stat('wss://h', 0.93, 100),
	]

	test('manual picks nothing, so the manual list is used', () => {
		expect(selectRelays({ stats, settings: settings({ mode: 'manual' }) }).urls).toEqual([])
	})

	test('top N picks the best N', () => {
		expect(selectRelays({ stats, settings: settings({ mode: 'top', topN: 3 }) }).urls).toEqual(['wss://a', 'wss://b', 'wss://c'])
	})

	test('top N keeps a relay in use while it ranks within N + 2', () => {
		const result = selectRelays({ stats, settings: settings({ mode: 'top', topN: 3 }), previous: ['wss://e'] })
		expect(result.urls).toEqual(['wss://a', 'wss://b', 'wss://e'])
		expect(result.reasons['wss://e']).toBe('kept')
		// Rank 7 is outside 3 + 2: it goes.
		expect(selectRelays({ stats, settings: settings({ mode: 'top', topN: 3 }), previous: ['wss://h'] }).urls).not.toContain('wss://h')
	})

	test('uptime threshold, with 2 points of slack for relays already in use', () => {
		expect(selectRelays({ stats, settings: settings({ mode: 'uptime', minUptime: 97 }) }).urls).toEqual([
			'wss://a',
			'wss://b',
			'wss://c',
			'wss://d',
		])
		const kept = selectRelays({ stats, settings: settings({ mode: 'uptime', minUptime: 97 }), previous: ['wss://f', 'wss://g'] })
		expect(kept.urls).toContain('wss://f')
		expect(kept.urls).not.toContain('wss://g')
	})

	test('single-purpose relays are never picked automatically, but can be pinned', () => {
		const result = selectRelays({
			stats: [stat('wss://nwc.primal.net', 1, 1), stat('wss://relay.contextvm.org', 1, 1), stat('wss://purplepag.es', 1, 1), ...stats],
			settings: settings({ mode: 'uptime', minUptime: 97, pinned: ['wss://relay.coinos.io'] }),
		})
		expect(result.urls).toEqual(['wss://relay.coinos.io', 'wss://a', 'wss://b', 'wss://c', 'wss://d'])
	})

	test('never more than the cap, pins included and first', () => {
		const result = selectRelays({ stats, settings: settings({ mode: 'uptime', minUptime: 50, pinned: ['wss://pin1', 'wss://pin2'] }) })
		expect(result.urls).toHaveLength(RELAY_SELECTION_CAP)
		expect(result.urls.slice(0, 2)).toEqual(['wss://pin1', 'wss://pin2'])
		expect(result.reasons['wss://pin1']).toBe('pinned')
	})

	test('banned, naughty-list and under-sampled relays are never picked', () => {
		const result = selectRelays({
			stats: [...stats, stat('wss://relay.damus.io', 1, 1), stat('wss://brand-new', 1, 1, 3)],
			settings: settings({ mode: 'top', topN: 6, banned: ['wss://a'], pinned: ['wss://relay.damus.io'] }),
		})
		expect(result.urls).not.toContain('wss://a')
		expect(result.urls).not.toContain('wss://relay.damus.io')
		expect(result.urls).not.toContain('wss://brand-new')
	})

	test('nothing qualifies: empty, so the manual list is used', () => {
		expect(selectRelays({ stats, settings: settings({ mode: 'uptime', minUptime: 100, banned: ['wss://a', 'wss://b'] }) }).urls).toEqual([])
	})
})

test('candidates are deduplicated and normalised, non-relay URLs dropped', () => {
	expect(relayProbeCandidates([['wss://Nos.lol/', 'https://nope'], undefined, ['wss://nos.lol', 'wss://x']])).toEqual([
		'wss://nos.lol',
		'wss://x',
	])
})

test('a report older than 2 hours is stale', () => {
	expect(isRelayHealthFresh({ generatedAt: NOW - 3600 }, NOW)).toBe(true)
	expect(isRelayHealthFresh({ generatedAt: NOW - 3 * 3600 }, NOW)).toBe(false)
	expect(isRelayHealthFresh(null, NOW)).toBe(false)
})
