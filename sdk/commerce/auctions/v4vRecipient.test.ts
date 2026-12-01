/**
 * `v4vRecipient.test.ts` — every named refusal and the happy path of
 * {@link qualifyV4vRecipient}, plus the odd-Y case: NIP-61 pins the `"02"` prefix, BIP-340 strips
 * parity before verifying, so parity must never change a decision.
 */
import { describe, expect, test } from 'bun:test'
import { secp256k1 } from '@noble/curves/secp256k1.js'

import {
	V4V_RECIPIENT_REFUSAL_TEXT,
	qualifyV4vRecipient,
	v4vRecipientKeysMatch,
	type V4vRecipientInfoEvent,
	type V4vRecipientQualification,
	type V4vRecipientQualificationInput,
} from '@sdk/commerce/auctions/v4vRecipient'
import { NUTZAP_INFO_KIND } from '@sdk/commerce/payments/wallet/nutzap'

// Test-only material: fixed, obviously-derived bytes. Never a real key.
const toHex = (bytes: Uint8Array): string =>
	Array.from(bytes)
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')

const compressed = (secret: Uint8Array): string => toHex(secp256k1.getPublicKey(secret, true))
const xOnly = (secret: Uint8Array): string => compressed(secret).slice(2)

/** The first secret fill in 1..255 whose compressed point carries `prefix`, so parity is chosen, not hoped for. */
const secretWithParity = (prefix: '02' | '03'): Uint8Array => {
	for (let fill = 1; fill <= 255; fill += 1) {
		const candidate = new Uint8Array(32).fill(fill)
		if (compressed(candidate).startsWith(prefix)) return candidate
	}
	throw new Error(`no secret fills a ${prefix} point`)
}

const RECIPIENT = xOnly(new Uint8Array(32).fill(0x11))
const LOCK_XONLY = xOnly(secretWithParity('02'))
const LOCK_KEY = `02${LOCK_XONLY}`
const ODD_Y_SECRET = secretWithParity('03')
const ODD_Y_XONLY = xOnly(ODD_Y_SECRET)

const MINT = 'https://mint.example.com'
const OTHER_MINT = 'https://other.example.com'

/** A real `kind:10019`; `kind` is carried for shape fidelity — the port only ever yields 10019s. */
const info = (tags: string[][], author = RECIPIENT): V4vRecipientInfoEvent & { kind: number } => ({
	kind: NUTZAP_INFO_KIND,
	id: 'f'.repeat(64),
	pubkey: author,
	created_at: 1_700_000_000,
	tags,
})

const advertised = (overrides: { pubkeyTag?: string; mints?: string[][] } = {}): string[][] => {
	const pubkeyTag = overrides.pubkeyTag ?? LOCK_KEY
	const mints = overrides.mints ?? [['mint', MINT, 'sat']]
	return [['pubkey', pubkeyTag], ...mints]
}

const qualify = (overrides: Partial<V4vRecipientQualificationInput> = {}): V4vRecipientQualification =>
	qualifyV4vRecipient({ recipientPubkey: RECIPIENT, auctionMintUrl: MINT, unit: 'sat', info: info(advertised()), ...overrides })

const refusalOf = (overrides: Partial<V4vRecipientQualificationInput>): Extract<V4vRecipientQualification, { ok: false }> => {
	const result = qualify(overrides)
	if (result.ok) throw new Error(`expected a refusal, got the lock key ${result.lockKey}`)
	return result
}

const lockKeyOf = (overrides: Partial<V4vRecipientQualificationInput>): string => {
	const result = qualify(overrides)
	if (!result.ok) throw new Error(`expected a lock key, got ${result.reason}: ${result.detail}`)
	return result.lockKey
}

describe('qualifyV4vRecipient', () => {
	test('refuses a recipient with no 10019 as no-info-event', () => {
		const refusal = refusalOf({ info: null })
		expect(refusal.reason).toBe('no-info-event')
		expect(refusal.detail).toBe(V4V_RECIPIENT_REFUSAL_TEXT['no-info-event'])
	})

	test('refuses a 10019 published by a key other than the recipient as no-info-event', () => {
		const stranger = xOnly(new Uint8Array(32).fill(0x77))
		const refusal = refusalOf({ info: info(advertised(), stranger) })
		expect(refusal.reason).toBe('no-info-event')
		expect(refusal.detail).not.toBe(V4V_RECIPIENT_REFUSAL_TEXT['no-info-event'])
	})

	test('refuses a 10019 with no pubkey tag as no-nutzap-pubkey', () => {
		const refusal = refusalOf({ info: info([['mint', MINT, 'sat']]) })
		expect(refusal.reason).toBe('no-nutzap-pubkey')
		expect(refusal.detail).toBe(V4V_RECIPIENT_REFUSAL_TEXT['no-nutzap-pubkey'])
	})

	test('refuses a 03-prefixed pubkey tag as no-nutzap-pubkey: NIP-61 L45 prescribes 02 only', () => {
		const refusal = refusalOf({ info: info(advertised({ pubkeyTag: `03${LOCK_XONLY}` })) })
		expect(refusal.reason).toBe('no-nutzap-pubkey')
	})

	test('refuses a 10019 that lists no mint as no-mints', () => {
		const refusal = refusalOf({ info: info(advertised({ mints: [] })) })
		expect(refusal.reason).toBe('no-mints')
		expect(refusal.detail).toBe(V4V_RECIPIENT_REFUSAL_TEXT['no-mints'])
	})

	test('refuses a recipient who lists only another mint as mint-not-committed, quoting both', () => {
		const refusal = refusalOf({ info: info(advertised({ mints: [['mint', OTHER_MINT, 'sat']] })) })
		expect(refusal.reason).toBe('mint-not-committed')
		expect(refusal.detail).toContain(MINT)
		expect(refusal.detail).toContain(OTHER_MINT)
		expect(refusal.detail.startsWith(V4V_RECIPIENT_REFUSAL_TEXT['mint-not-committed'])).toBe(true)
	})

	test('refuses a mint that does not declare the auction unit as unit-unsupported', () => {
		const refusal = refusalOf({ info: info(advertised({ mints: [['mint', MINT, 'usd']] })) })
		expect(refusal.reason).toBe('unit-unsupported')
		expect(refusal.detail).toContain('usd')
	})

	test('accepts a mint that declares no unit, mirroring nutzap.ts', () => {
		expect(lockKeyOf({ info: info(advertised({ mints: [['mint', MINT]] })) })).toBe(LOCK_KEY)
	})

	test('accepts a trailing-slash difference between the committed and the listed mint', () => {
		expect(lockKeyOf({ auctionMintUrl: `${MINT}/`, info: info(advertised()) })).toBe(LOCK_KEY)
	})

	test('returns the 02-prefixed x-only lock key on the happy path', () => {
		const result = qualify()
		expect(result).toEqual({ ok: true, lockKey: LOCK_KEY })
		expect(LOCK_KEY.startsWith('02')).toBe(true)
		expect(LOCK_KEY.slice(2)).toBe(LOCK_XONLY)
		expect(result.ok && result.lockKey).not.toBe(RECIPIENT)
	})

	test('adds the 02 prefix when the tag carries the bare x-only key', () => {
		expect(lockKeyOf({ info: info(advertised({ pubkeyTag: LOCK_XONLY })) })).toBe(LOCK_KEY)
	})

	test('odd-Y: the pinned 02 prefix is returned unchanged and never flips the decision', () => {
		// The point is genuinely odd-Y, i.e. its compressed form would be 03-prefixed.
		expect(compressed(ODD_Y_SECRET).startsWith('03')).toBe(true)

		const pinned = `02${ODD_Y_XONLY}`
		expect(lockKeyOf({ info: info(advertised({ pubkeyTag: pinned })) })).toBe(pinned)
		// The bare x-only form reaches the same lock key: parity is not part of the value.
		expect(lockKeyOf({ info: info(advertised({ pubkeyTag: ODD_Y_XONLY })) })).toBe(pinned)

		// Same decision shape as the even-Y key: parity changed nothing but the x coordinate.
		const evenY = lockKeyOf({ info: info(advertised()) })
		expect([evenY, pinned].every((key) => key.startsWith('02') && key.length === 66)).toBe(true)
	})

	test('refuses the identity key as the pubkey tag even though it is a valid 64-hex key', () => {
		const refusal = refusalOf({ info: info(advertised({ pubkeyTag: RECIPIENT })) })
		expect(refusal.reason).toBe('pubkey-is-identity-key')
		expect(refusal.detail).toBe(V4V_RECIPIENT_REFUSAL_TEXT['pubkey-is-identity-key'])
	})

	test('refuses the identity key in its 02-prefixed form too: the comparison is x-only', () => {
		const refusal = refusalOf({ info: info(advertised({ pubkeyTag: `02${RECIPIENT}` })) })
		expect(refusal.reason).toBe('pubkey-is-identity-key')
	})

	test('applies the rules in the documented order: the committed mint is checked before the identity key', () => {
		const refusal = refusalOf({
			info: info([['pubkey', RECIPIENT], ['mint', OTHER_MINT, 'sat']]),
		})
		expect(refusal.reason).toBe('mint-not-committed')
	})
})

describe('v4vRecipientKeysMatch', () => {
	test('matches x-only and compressed forms of one key, case-insensitively', () => {
		expect(v4vRecipientKeysMatch(LOCK_XONLY, LOCK_KEY)).toBe(true)
		expect(v4vRecipientKeysMatch(LOCK_KEY.toUpperCase(), LOCK_XONLY)).toBe(true)
	})

	test('does not match different keys', () => {
		expect(v4vRecipientKeysMatch(LOCK_XONLY, RECIPIENT)).toBe(false)
	})
})
