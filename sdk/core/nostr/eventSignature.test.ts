import { describe, expect, test } from 'bun:test'
import { finalizeEvent, generateSecretKey } from 'nostr-tools'
import { verifyNostrEventSignature } from './eventSignature'

const signed = () =>
	JSON.parse(JSON.stringify(finalizeEvent({ kind: 1, created_at: 1_700_000_000, tags: [], content: 'hello' }, generateSecretKey())))

describe('verifyNostrEventSignature', () => {
	test('accepts a good event, again from the cache', () => {
		const event = signed()
		expect(verifyNostrEventSignature({ ...event })).toBe(true)
		expect(verifyNostrEventSignature({ ...event })).toBe(true)
	})

	test('rejects tampered content even after the original passed', () => {
		const event = signed()
		expect(verifyNostrEventSignature({ ...event })).toBe(true)
		expect(verifyNostrEventSignature({ ...event, content: 'tampered' })).toBe(false)
	})

	test('rejects a bad signature', () => {
		const event = signed()
		const sig = event.sig.slice(0, -2) + (event.sig.endsWith('00') ? '11' : '00')
		expect(verifyNostrEventSignature({ ...event, sig })).toBe(false)
	})

	test('rejects a malformed event without throwing', () => {
		expect(verifyNostrEventSignature({ id: 'x' } as never)).toBe(false)
	})
})
