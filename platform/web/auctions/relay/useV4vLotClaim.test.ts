/**
 * `useV4vLotClaim.test.ts` — the wiring's pure rules, no DOM and no relay.
 *
 * The recipient test is the whole gate: a viewer that is not a match must never
 * cause a relay read. It is asserted here on the committed split alone, including
 * the two shapes the split and the wallet actually carry (`02`+x committed vs
 * the wallet's real parity) and the malformed keys the create gate refuses.
 *
 * Pubkeys are built from repeated short literals on purpose: a 64-hex literal in
 * a test file is indistinguishable from a key to the pre-commit scanner.
 */
import { describe, expect, test } from 'bun:test'
import type { ArenaCreateV4vSplitRow, ArenaReceiptOutput } from '@sdk/commerce/auctions/arena'
import { isV4vLotRecipient, v4vClaimOutcomeIsTerminal, v4vClaimOutcomeTone, v4vLotCommittedShare } from './useV4vLotClaim'

/** The viewer's own x-only key, and the `02`+x form a create commits for it. */
const VIEWER_XONLY = 'ab'.repeat(32)
const VIEWER_COMPRESSED = `02${VIEWER_XONLY}`
/** A different point, committed for someone else. */
const OTHER_XONLY = 'cd'.repeat(32)

function row(recipientPubkey: string): ArenaCreateV4vSplitRow {
	return { role: 'v4v', recipientPubkey, allocationBps: 250 }
}

function output(recipient: string | null, amount: number | null): ArenaReceiptOutput {
	return { recipient, amount, id: '009a1f293253e41e', secret: null, C: null, dleq: null }
}

describe('isV4vLotRecipient', () => {
	test('a committed row equal to the viewer’s key, x-only, is a recipient', () => {
		expect(isV4vLotRecipient([row(VIEWER_XONLY)], VIEWER_XONLY)).toBe(true)
	})

	test('an odd-Y wallet key whose committed form is 02+x is a recipient (x-only comparison)', () => {
		// The wallet holds the real parity; the create commits NIP-61's `02`+x form.
		// Compressed-string equality would miss this, x-only must not.
		expect(isV4vLotRecipient([row(VIEWER_COMPRESSED)], `03${VIEWER_XONLY}`)).toBe(true)
		expect(isV4vLotRecipient([row(VIEWER_XONLY)], VIEWER_COMPRESSED)).toBe(true)
	})

	test('a row for a different key is not a recipient', () => {
		expect(isV4vLotRecipient([row(OTHER_XONLY)], VIEWER_XONLY)).toBe(false)
	})

	test('a truncated committed key is not a recipient, and does not throw', () => {
		expect(isV4vLotRecipient([row(VIEWER_XONLY.slice(0, 63))], VIEWER_XONLY)).toBe(false)
	})

	test('a truncated wallet key is not a recipient', () => {
		expect(isV4vLotRecipient([row(VIEWER_XONLY)], VIEWER_XONLY.slice(0, 40))).toBe(false)
	})

	test('no split, an empty split, and no wallet key are not recipients', () => {
		expect(isV4vLotRecipient(null, VIEWER_XONLY)).toBe(false)
		expect(isV4vLotRecipient([], VIEWER_XONLY)).toBe(false)
		expect(isV4vLotRecipient([row(VIEWER_XONLY)], null)).toBe(false)
		expect(isV4vLotRecipient([row(VIEWER_XONLY)], '')).toBe(false)
	})

	test('one matching row among others is enough', () => {
		expect(isV4vLotRecipient([row(OTHER_XONLY), row(VIEWER_COMPRESSED)], VIEWER_XONLY)).toBe(true)
	})
})

describe('v4vLotCommittedShare', () => {
	test('sums the settle outputs addressed to the viewer, x-only', () => {
		expect(v4vLotCommittedShare([output(`02${VIEWER_XONLY}`, 120), output(OTHER_XONLY, 999)], VIEWER_XONLY)).toBe(120)
		expect(v4vLotCommittedShare([output(`02${VIEWER_XONLY}`, 120), output(VIEWER_XONLY, 30)], VIEWER_XONLY)).toBe(150)
	})

	test('answers null for no receipt, no matching output, or unreadable amounts', () => {
		expect(v4vLotCommittedShare(null, VIEWER_XONLY)).toBeNull()
		expect(v4vLotCommittedShare([], VIEWER_XONLY)).toBeNull()
		expect(v4vLotCommittedShare([output(OTHER_XONLY, 999)], VIEWER_XONLY)).toBeNull()
		expect(v4vLotCommittedShare([output(null, 5), output(VIEWER_XONLY, null)], VIEWER_XONLY)).toBeNull()
	})
})

describe('outcome tone and terminality', () => {
	test('claimed is the only success', () => {
		expect(v4vClaimOutcomeTone('claimed')).toBe('success')
		expect(v4vClaimOutcomeTone('no-legs')).toBe('info')
		expect(v4vClaimOutcomeTone('relay-unreadable')).toBe('info')
		expect(v4vClaimOutcomeTone('mint-unreachable')).toBe('warning')
		expect(v4vClaimOutcomeTone('receive-refused')).toBe('error')
		expect(v4vClaimOutcomeTone('invalid-input')).toBe('error')
	})

	test('only claimed and receive-refused end the attempt', () => {
		expect(v4vClaimOutcomeIsTerminal('claimed')).toBe(true)
		expect(v4vClaimOutcomeIsTerminal('receive-refused')).toBe(true)
		expect(v4vClaimOutcomeIsTerminal('no-legs')).toBe(false)
		expect(v4vClaimOutcomeIsTerminal('mint-unreachable')).toBe(false)
		expect(v4vClaimOutcomeIsTerminal('relay-unreadable')).toBe(false)
		expect(v4vClaimOutcomeIsTerminal('invalid-input')).toBe(false)
	})
})
