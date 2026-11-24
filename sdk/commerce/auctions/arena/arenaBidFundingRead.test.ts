/**
 * `arenaBidFundingRead.test.ts` — the committed 1441 funding-payload read: the
 * inverse of `arenaBidPublish`'s content and `arenaBidFunding`'s payload, with
 * the locktime derived from the escrow condition.
 */
import { describe, expect, test } from 'bun:test'
import { getPubKeyFromPrivKey } from '@cashu/cashu-ts'
import { schnorr } from '@noble/curves/secp256k1.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { ARENA_AUCTION_BID_KIND } from '@sdk/commerce/auctions/constants'
import { arenaOutputBPoint, arenaSigAllDigest } from './arenaBidFunding'
import {
	ARENA_BID_READ_REFUSAL_BAD_CONTENT,
	ARENA_BID_READ_REFUSAL_BAD_KIND,
	ARENA_BID_READ_REFUSAL_LOCK,
	ARENA_BID_READ_REFUSAL_OUTCOME,
	ARENA_BID_READ_REFUSAL_OUTPUT,
	ARENA_BID_READ_REFUSAL_PROOFS,
	ARENA_BID_READ_REFUSAL_TEMPLATE,
	ARENA_BID_READ_REFUSAL_WALLET,
	ArenaBidFundingReadError,
	isArenaBidFundingContent,
	parseArenaBidFundingContent,
	selectArenaOutcomeTemplate,
	type ArenaBidFundingReadRefusalName,
} from './arenaBidFundingRead'

// ---------- Deterministic keys --------------------------------------------

const BIDDER_PRIV = new Uint8Array(32).fill(7)
const BIDDER = bytesToHex(getPubKeyFromPrivKey(BIDDER_PRIV))
const COMMITTEE = bytesToHex(getPubKeyFromPrivKey(new Uint8Array(32).fill(3)))
const KEYSET = '00'.repeat(32)

const lockSecret = (nonce: string): string =>
	JSON.stringify([
		'P2PK',
		{
			nonce,
			data: BIDDER,
			tags: [
				['locktime', '900'],
				['pubkeys', COMMITTEE],
				['n_sigs', '2'],
				['refund', BIDDER],
				['sigflag', 'SIG_ALL'],
			],
		},
	])

const proof = (nonce: string, amount: number): Record<string, unknown> => ({
	id: KEYSET,
	amount,
	secret: lockSecret(nonce),
	C: '02' + nonce.slice(0, 2) + 'ab'.repeat(31),
	dleq: { e: '1'.repeat(64), s: '2'.repeat(64), r: '3'.repeat(64) },
})

const PROOFS = [proof('aa'.repeat(32), 64), proof('bb'.repeat(32), 32)]

// The template must be self-authenticating (digest recomputes, bidder signed it), so
// the fixture signs with the same wallet key the content names.
const template = (proofs: readonly Record<string, unknown>[] = PROOFS): Record<string, unknown> => {
	const inputs = proofs.map(({ amount, id, secret, C }) => ({ amount, id, secret, C }))
	const outputs = [{ amount: 96, id: KEYSET, secret: lockSecret('cc'.repeat(32)), r: '11'.repeat(32) }]
	const digest = arenaSigAllDigest(
		inputs as never,
		outputs.map((output) => ({ amount: output.amount as number, B_: arenaOutputBPoint(output as never) })),
	)
	return { inputs, outputs, digest, bidder_signature: bytesToHex(schnorr.sign(hexToBytes(digest), BIDDER_PRIV)) }
}

const content = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	auction: `1440:${BIDDER}:d1`,
	auction_id: 'd1',
	amount: 96,
	wallet: BIDDER,
	proofs: PROOFS,
	outcome_templates: { settle: template(), refund: template() },
	...over,
})

const refusalOf = (over: { content?: string; kind?: number }): ArenaBidFundingReadRefusalName => {
	try {
		parseArenaBidFundingContent({ content: over.content ?? JSON.stringify(content()), kind: over.kind })
	} catch (error) {
		if (error instanceof ArenaBidFundingReadError) return error.refusal
		throw error
	}
	throw new Error('expected a refusal, got a parsed payload')
}

// ==========================================================================

describe('parseArenaBidFundingContent', () => {
	test('parses the frozen payload and derives the locktime from the escrow lock', () => {
		const parsed = parseArenaBidFundingContent({ content: JSON.stringify(content()), kind: ARENA_AUCTION_BID_KIND })
		expect(parsed.wallet).toBe(BIDDER.toLowerCase())
		expect(parsed.proofs).toHaveLength(2)
		expect(parsed.locktime).toBe(900)
		expect(parsed.outcome_templates.settle.outputs).toHaveLength(1)
		expect(parsed.outcome_templates.refund.bidder_signature).toMatch(/^[0-9a-f]{128}$/)
	})

	test('a hostile kind is refused', () => {
		expect(refusalOf({ kind: 1440 })).toBe(ARENA_BID_READ_REFUSAL_BAD_KIND)
	})

	test('non-JSON content is refused', () => {
		expect(refusalOf({ content: 'not json' })).toBe(ARENA_BID_READ_REFUSAL_BAD_CONTENT)
	})

	test('a non-compressed wallet is refused', () => {
		expect(refusalOf({ content: JSON.stringify(content({ wallet: 'xyz' })) })).toBe(ARENA_BID_READ_REFUSAL_WALLET)
	})

	test('an empty proof list is refused', () => {
		expect(refusalOf({ content: JSON.stringify(content({ proofs: [] })) })).toBe(ARENA_BID_READ_REFUSAL_PROOFS)
	})

	test('a proof whose inputs do not match the committed proofs is refused', () => {
		const bad = template()
		bad.inputs = [{ amount: 1, id: KEYSET, secret: lockSecret('dd'.repeat(32)), C: '02' + 'ff'.repeat(32) }]
		expect(refusalOf({ content: JSON.stringify(content({ outcome_templates: { settle: bad, refund: template() } })) })).toBe(
			ARENA_BID_READ_REFUSAL_TEMPLATE,
		)
	})

	test('an output with a non-32-byte r is refused', () => {
		const bad = template()
		bad.outputs = [{ amount: 96, id: KEYSET, secret: lockSecret('cc'.repeat(32)), r: 'short' }]
		expect(refusalOf({ content: JSON.stringify(content({ outcome_templates: { settle: bad, refund: template() } })) })).toBe(
			ARENA_BID_READ_REFUSAL_OUTPUT,
		)
	})

	test('proofs that do not share one lock are refused', () => {
		const other = proof('ee'.repeat(32), 32)
		const secret = JSON.parse(other.secret as string)
		secret[1].tags[0] = ['locktime', '901']
		other.secret = JSON.stringify(secret)
		const proofs = [PROOFS[0], other]
		const t = (): Record<string, unknown> => template(proofs)
		expect(refusalOf({ content: JSON.stringify(content({ proofs, outcome_templates: { settle: t(), refund: t() } })) })).toBe(
			ARENA_BID_READ_REFUSAL_LOCK,
		)
	})

	test('isArenaBidFundingContent accepts the frozen shape and rejects a hostile one', () => {
		expect(isArenaBidFundingContent({ content: JSON.stringify(content()) })).toBe(true)
		expect(isArenaBidFundingContent({ content: '[]' })).toBe(false)
	})

	test('a template whose digest does not recompute from its own inputs and outputs is refused', () => {
		const bad = { ...template(), digest: 'd'.repeat(64) }
		expect(refusalOf({ content: JSON.stringify(content({ outcome_templates: { settle: bad, refund: template() } })) })).toBe(
			ARENA_BID_READ_REFUSAL_TEMPLATE,
		)
	})

	test("a template not signed by the bid's wallet key is refused", () => {
		// A real signature over a different message: it must not pass as the bidder's.
		const bad = { ...template(), bidder_signature: bytesToHex(schnorr.sign(hexToBytes('f'.repeat(64)), BIDDER_PRIV)) }
		expect(refusalOf({ content: JSON.stringify(content({ outcome_templates: { settle: bad, refund: template() } })) })).toBe(
			ARENA_BID_READ_REFUSAL_TEMPLATE,
		)
	})

	test('selectArenaOutcomeTemplate returns the leg and refuses an unknown outcome', () => {
		const parsed = parseArenaBidFundingContent({ content: JSON.stringify(content()) })
		expect(selectArenaOutcomeTemplate(parsed, 'settle')).toBe(parsed.outcome_templates.settle)
		expect(selectArenaOutcomeTemplate(parsed, 'refund')).toBe(parsed.outcome_templates.refund)
		expect(() => selectArenaOutcomeTemplate(parsed, 'void')).toThrow()
		try {
			selectArenaOutcomeTemplate(parsed, 'void')
		} catch (error) {
			expect((error as ArenaBidFundingReadError).refusal).toBe(ARENA_BID_READ_REFUSAL_OUTCOME)
		}
	})
})
