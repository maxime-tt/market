import { describe, expect, test } from 'bun:test'
import { DEFAULT_NIP46_RELAYS, DEFAULT_PUBLIC_RELAYS, ZAP_RELAYS } from './constants'
import { isNaughtyRelay, NAUGHTY_RELAYS, normalizeRelayUrl, RELIABLE_RELAYS, withoutNaughtyRelays } from './relayHealth'

describe('relay health lists (ADR-0032)', () => {
	test('normalizes case and trailing slashes', () => {
		expect(normalizeRelayUrl('wss://Relay.Damus.io/')).toBe('wss://relay.damus.io')
		expect(normalizeRelayUrl('wss://bugs.plebeian.market/')).toBe('wss://bugs.plebeian.market')
		expect(isNaughtyRelay('WSS://relay.damus.io/')).toBe(true)
	})

	test('no relay is both reliable and naughty', () => {
		const naughty = new Set(NAUGHTY_RELAYS.map((r) => normalizeRelayUrl(r.url)))
		for (const r of RELIABLE_RELAYS) expect(naughty.has(normalizeRelayUrl(r.url))).toBe(false)
	})

	test('shipped defaults contain no naughty relay', () => {
		for (const url of [...DEFAULT_PUBLIC_RELAYS, ...ZAP_RELAYS, ...DEFAULT_NIP46_RELAYS.map((r) => r.value)]) {
			expect(isNaughtyRelay(url)).toBe(false)
		}
	})

	test('drops naughty relays and duplicates but keeps the app relay', () => {
		expect(withoutNaughtyRelays(['wss://relay.damus.io', 'wss://nos.lol', 'wss://nos.lol/', 'wss://relay.nostr.net'])).toEqual([
			'wss://nos.lol',
		])
		expect(withoutNaughtyRelays(['wss://relay.damus.io', 'wss://nos.lol'], 'wss://relay.damus.io/')).toEqual([
			'wss://relay.damus.io',
			'wss://nos.lol',
		])
	})
})
