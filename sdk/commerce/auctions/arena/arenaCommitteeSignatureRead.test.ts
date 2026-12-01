/**
 * `arenaCommitteeSignatureRead.test.ts` — the kind-1451 committee-signature read
 * (contract §2), with a **real** BIP-340 aggregate and a real Nostr signature, so
 * every refusal is reached by tampering with one fact.
 */
import { describe, expect, test } from 'bun:test'
import { finalizeEvent, getPublicKey } from 'nostr-tools'
import { getPubKeyFromPrivKey, schnorrSignDigest } from '@cashu/cashu-ts'
import { bytesToHex } from '@noble/hashes/utils.js'
import { ARENA_COMMITTEE_SIGNATURE_KIND } from '@sdk/commerce/auctions/constants'
import { arenaSigAllDigest } from './arenaBidFunding'
import {
	ARENA_COMMITTEE_SIG_REFUSAL_ANCHOR_MISMATCH,
	ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT,
	ARENA_COMMITTEE_SIG_REFUSAL_BAD_DIGEST,
	ARENA_COMMITTEE_SIG_REFUSAL_BAD_KIND,
	ARENA_COMMITTEE_SIG_REFUSAL_BAD_SCHEMA,
	ARENA_COMMITTEE_SIG_REFUSAL_BAD_SIGNATURE,
	ARENA_COMMITTEE_SIG_REFUSAL_NO_GROUP_KEY,
	ARENA_COMMITTEE_SIG_REFUSAL_SIGNER_NOT_IN_ROSTER,
	ARENA_COMMITTEE_SIG_REFUSAL_UNANCHORED,
	ArenaCommitteeSignatureError,
	dedupeArenaCommitteeSignatures,
	isArenaCommitteeSignatureAheadOfTip,
	isVerifiedArenaCommitteeSignatureEvent,
	parseArenaCommitteeSignatureEvent,
	type ArenaCommitteeSignatureEventLike,
	type ArenaCommitteeSignatureRefusalName,
} from './arenaCommitteeSignatureRead'

// ---------- Deterministic keys --------------------------------------------

const SK = new Uint8Array(32).fill(9)
const PUB = getPublicKey(SK)
const OTHER_SK = new Uint8Array(32).fill(11)
const OTHER = getPublicKey(OTHER_SK)

const GROUP_PRIV = new Uint8Array(32).fill(0x42)
const GROUP_X = bytesToHex(getPubKeyFromPrivKey(GROUP_PRIV)).slice(2)

const INPUTS = [
	{ secret: 'escrow-secret-1', C: '02' + 'ab'.repeat(32) },
	{ secret: 'escrow-secret-2', C: '03' + 'cd'.repeat(32) },
]
const OUTPUTS = [
	{ amount: 64, B_: '02' + 'ef'.repeat(32) },
	{ amount: 4, B_: '03' + '12'.repeat(32) },
]

function content(over: Record<string, unknown> = {}): Record<string, unknown> {
	const digest = arenaSigAllDigest(INPUTS, OUTPUTS)
	return {
		schema: 'arena.committee_signature.v1',
		bid: 'b'.repeat(64),
		auction: `1440:${PUB}:d1`,
		outcome: 'settle',
		height: 12345,
		block_hash: 'a'.repeat(64),
		app_hash: 'c'.repeat(64),
		digest,
		signature: schnorrSignDigest(digest, GROUP_PRIV),
		inputs: INPUTS,
		outputs: OUTPUTS,
		...over,
	}
}

const tagsFor = (body: Record<string, unknown>): string[][] => [
	['bid', String(body.bid)],
	['auction', String(body.auction)],
	['outcome', String(body.outcome)],
	['height', String(body.height)],
	['hash', String(body.block_hash)],
	['p', PUB],
]

function signed(
	over: { content?: Record<string, unknown>; tags?: string[][]; sk?: Uint8Array; kind?: number } = {},
): ArenaCommitteeSignatureEventLike {
	const body = over.content ?? content()
	return finalizeEvent(
		{
			kind: over.kind ?? ARENA_COMMITTEE_SIGNATURE_KIND,
			created_at: 1_794_999_999,
			tags: over.tags ?? tagsFor(body),
			content: JSON.stringify(body),
		},
		over.sk ?? SK,
	) as unknown as ArenaCommitteeSignatureEventLike
}

const refusalOf = (
	event: ArenaCommitteeSignatureEventLike,
	options: Parameters<typeof parseArenaCommitteeSignatureEvent>[1] = { groupKey: GROUP_X },
): ArenaCommitteeSignatureRefusalName => {
	try {
		parseArenaCommitteeSignatureEvent(event, options)
	} catch (error) {
		if (error instanceof ArenaCommitteeSignatureError) return error.refusal
		throw error
	}
	throw new Error('expected a refusal, got a parsed signature')
}

// ==========================================================================

describe('parseArenaCommitteeSignatureEvent', () => {
	test('parses a signed, anchored, roster-listed 1451 with a valid aggregate', () => {
		const parsed = parseArenaCommitteeSignatureEvent(signed(), { groupKey: GROUP_X, roster: [PUB] })
		expect(parsed.bid).toBe('b'.repeat(64))
		expect(parsed.outcome).toBe('settle')
		expect(parsed.height).toBe(12345)
		expect(parsed.signature).toBeTruthy()
		expect(parsed.inputs).toHaveLength(2)
		expect(parsed.outputs).toHaveLength(2)
	})

	test('a hostile kind is refused', () => {
		expect(refusalOf(signed({ kind: 1445 }))).toBe(ARENA_COMMITTEE_SIG_REFUSAL_BAD_KIND)
	})

	test('a 1451 anchored above the highest committed height is not yet provable', () => {
		expect(refusalOf(signed(), { groupKey: GROUP_X, highestCommittedHeight: 12_344 })).toBe(ARENA_COMMITTEE_SIG_REFUSAL_UNANCHORED)
		const atTip = parseArenaCommitteeSignatureEvent(signed(), { groupKey: GROUP_X, highestCommittedHeight: 12_345 })
		expect(atTip.height).toBe(12_345)
		// No observed commitment is "unknown", not "unanchored": the signature stands on its own.
		const noTip = parseArenaCommitteeSignatureEvent(signed(), { groupKey: GROUP_X, highestCommittedHeight: null })
		expect(noTip.height).toBe(12_345)
	})

	test('ADR-0071: a 1451 above the tip is early, not wrong, and says so', () => {
		let early: unknown = null
		try {
			parseArenaCommitteeSignatureEvent(signed(), { groupKey: GROUP_X, highestCommittedHeight: 12_344 })
		} catch (error) {
			early = error
		}
		expect(isArenaCommitteeSignatureAheadOfTip(early)).toBe(true)
	})

	test('ADR-0071: a missing anchor or a bad aggregate is wrong, never early', () => {
		const body = content()
		const tags = tagsFor(body).filter((tag) => tag[0] !== 'height' && tag[0] !== 'hash')
		body.height = undefined
		const caught: unknown[] = []
		for (const event of [
			signed({ content: body, tags }),
			signed({ content: content({ signature: schnorrSignDigest(arenaSigAllDigest(INPUTS, OUTPUTS), OTHER_SK) }) }),
		]) {
			try {
				parseArenaCommitteeSignatureEvent(event, { groupKey: GROUP_X, highestCommittedHeight: 99_999 })
			} catch (error) {
				caught.push(error)
			}
		}
		expect(caught.length).toBe(2)
		for (const error of caught) expect(isArenaCommitteeSignatureAheadOfTip(error)).toBe(false)
		expect(isArenaCommitteeSignatureAheadOfTip(new Error('anything'))).toBe(false)
	})

	test('a wrong schema is refused', () => {
		expect(refusalOf(signed({ content: content({ schema: 'arena.settle.v1' }) }))).toBe(ARENA_COMMITTEE_SIG_REFUSAL_BAD_SCHEMA)
	})

	test('a tampered digest (inputs/outputs changed) is refused', () => {
		const body = content()
		body.digest = 'f'.repeat(64)
		expect(refusalOf(signed({ content: body }))).toBe(ARENA_COMMITTEE_SIG_REFUSAL_BAD_DIGEST)
	})

	test('an aggregate signed by the wrong key is refused', () => {
		const body = content({ signature: schnorrSignDigest(arenaSigAllDigest(INPUTS, OUTPUTS), OTHER_SK) })
		expect(refusalOf(signed({ content: body }))).toBe(ARENA_COMMITTEE_SIG_REFUSAL_BAD_SIGNATURE)
	})

	test('a missing anchor is `unanchored`', () => {
		const body = content()
		const tags = tagsFor(body).filter((tag) => tag[0] !== 'height' && tag[0] !== 'hash')
		body.height = undefined
		expect(refusalOf(signed({ content: body, tags }))).toBe(ARENA_COMMITTEE_SIG_REFUSAL_UNANCHORED)
	})

	test('a disagreeing anchor is `anchor_mismatch`', () => {
		const body = content()
		const tags = tagsFor(body).map((tag) => (tag[0] === 'hash' ? ['hash', 'e'.repeat(64)] : tag))
		expect(refusalOf(signed({ content: body, tags }))).toBe(ARENA_COMMITTEE_SIG_REFUSAL_ANCHOR_MISMATCH)
	})

	test('a signer off the roster is refused', () => {
		expect(refusalOf(signed(), { groupKey: GROUP_X, roster: [OTHER] })).toBe(ARENA_COMMITTEE_SIG_REFUSAL_SIGNER_NOT_IN_ROSTER)
	})

	test('no group key refuses rather than accepting an unverifiable aggregate', () => {
		expect(refusalOf(signed(), { groupKey: null })).toBe(ARENA_COMMITTEE_SIG_REFUSAL_NO_GROUP_KEY)
	})

	test('a missing Nostr signature is refused', () => {
		const event = { ...signed(), sig: '' }
		expect(refusalOf(event)).toBe(ARENA_COMMITTEE_SIG_REFUSAL_BAD_SIGNATURE)
	})

	test('a non-object content is refused', () => {
		const body = content()
		const event = finalizeEvent(
			{ kind: ARENA_COMMITTEE_SIGNATURE_KIND, created_at: 1_794_999_999, tags: tagsFor(body), content: '[]' },
			SK,
		) as unknown as ArenaCommitteeSignatureEventLike
		expect(refusalOf(event)).toBe(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT)
	})

	test('isVerified accepts the frozen shape and rejects a hostile one', () => {
		expect(isVerifiedArenaCommitteeSignatureEvent(signed(), { groupKey: GROUP_X })).toBe(true)
		expect(isVerifiedArenaCommitteeSignatureEvent(signed({ kind: 1 }), { groupKey: GROUP_X })).toBe(false)
	})

	test('dedupe keys on (bid, outcome, digest), so a re-run aggregate survives', () => {
		const first = parseArenaCommitteeSignatureEvent(signed(), { groupKey: GROUP_X })
		const body = content({ signature: schnorrSignDigest(arenaSigAllDigest(INPUTS, OUTPUTS), GROUP_PRIV) })
		// A coordinator restart publishes a fresh aggregate over the same digest.
		const second = parseArenaCommitteeSignatureEvent(signed({ content: body }), { groupKey: GROUP_X })
		expect(dedupeArenaCommitteeSignatures([first, second])).toHaveLength(1)
	})
})
