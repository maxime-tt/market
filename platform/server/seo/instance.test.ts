import { describe, expect, test } from 'bun:test'
import { browserPublicRelays } from './instance'

describe('browserPublicRelays: the server reads what the browser reads', () => {
	test('production: the configured public relays', () => {
		expect(browserPublicRelays('production', 'wss://app', ['wss://a', 'wss://b'])).toEqual(['wss://a', 'wss://b'])
	})
	test('development: the app relay only, so no public relays', () => {
		expect(browserPublicRelays('development', 'ws://localhost:10547', ['wss://a'])).toEqual([])
	})
	test('the app relay is never listed twice', () => {
		expect(browserPublicRelays('production', 'wss://app', ['wss://app', 'wss://a'])).toEqual(['wss://a'])
	})
})
