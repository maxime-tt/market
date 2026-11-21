import { describe, expect, test } from 'bun:test'
import type { RelayHealthReport, RelayStat } from '@sdk/config/relaySelection'
import { resolvePublicRelays } from './relayHealth'

const NOW = 1_800_000_000
const stat = (url: string, uptime: number): RelayStat => ({
	url,
	samples24h: 96,
	uptime24h: uptime,
	samples7d: 600,
	uptime7d: uptime,
	medianOpenMs: 100,
	medianEoseMs: 200,
	lastAt: NOW,
	lastOk: true,
})
const report = (generatedAt = NOW): RelayHealthReport => ({
	version: 1,
	generatedAt,
	intervalSec: 900,
	relays: [stat('wss://a', 1), stat('wss://b', 0.99), stat('wss://c', 0.5)],
	selected: [],
})
const manual = ['wss://manual']
const top = { relaySelection: { mode: 'top' as const, topN: 2, minUptime: 97, pinned: [], banned: [] } }

describe('resolvePublicRelays', () => {
	test('manual mode, or no settings: the manual list', () => {
		expect(resolvePublicRelays(manual, null, report(), NOW)).toMatchObject({ relays: manual, source: 'manual' })
	})

	test('automatic mode with a fresh report: the selection', () => {
		expect(resolvePublicRelays(manual, top, report(), NOW)).toMatchObject({ relays: ['wss://a', 'wss://b'], source: 'auto' })
	})

	test('falls back to the manual list without a usable report', () => {
		expect(resolvePublicRelays(manual, top, null, NOW)).toMatchObject({ relays: manual, fallback: 'no-report' })
		expect(resolvePublicRelays(manual, top, report(NOW - 3 * 3600), NOW)).toMatchObject({ relays: manual, fallback: 'stale-report' })
		const strict = { relaySelection: { ...top.relaySelection, mode: 'uptime' as const, minUptime: 100, banned: ['wss://a'] } }
		expect(resolvePublicRelays(manual, strict, report(), NOW)).toMatchObject({ relays: manual, fallback: 'nothing-qualifies' })
	})
})
