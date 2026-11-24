/**
 * `arenaSettlementCarrierRead.test.ts` — the kind-1452 settlement-carrier read
 * (contract §3), with a real Nostr signature. No anchor and no roster: the
 * carrier's authority is its proofs and committee signature alone.
 */
import { describe, expect, test } from 'bun:test'
import { finalizeEvent, getPublicKey } from 'nostr-tools'
import { ARENA_SETTLEMENT_CARRIER_KIND } from '@sdk/commerce/auctions/constants'
import {
	ARENA_CARRIER_REFUSAL_BAD_BID,
	ARENA_CARRIER_REFUSAL_BAD_KIND,
	ARENA_CARRIER_REFUSAL_BAD_OUTCOME,
	ARENA_CARRIER_REFUSAL_BAD_PROOFS,
	ARENA_CARRIER_REFUSAL_BAD_SCHEMA,
	ARENA_CARRIER_REFUSAL_BAD_SIGNATURE,
	ARENA_CARRIER_REFUSAL_TOO_MANY_PROOFS,
	ArenaSettlementCarrierError,
	dedupeArenaSettlementCarriers,
	isVerifiedArenaSettlementCarrierEvent,
	parseArenaSettlementCarrierEvent,
	selectArenaSettlementCarriersForMove,
	type ArenaSettlementCarrierEventLike,
	type ArenaSettlementCarrierRefusalName,
} from './arenaSettlementCarrierRead'

// ---------- Deterministic keys --------------------------------------------

const SK = new Uint8Array(32).fill(9)
const PUB = getPublicKey(SK)
const RECIPIENT = getPublicKey(new Uint8Array(32).fill(7))

const p2pkSecret = (data: string, nonce = 'a'.repeat(64)): string =>
	JSON.stringify(['P2PK', { nonce, data, tags: [['sigflag', 'SIG_INPUTS']] }])

function proof(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: '00'.repeat(32),
		amount: 64,
		secret: p2pkSecret(RECIPIENT),
		C: '02' + 'ab'.repeat(32),
		dleq: { e: '1'.repeat(64), s: '2'.repeat(64), r: '3'.repeat(64) },
		...over,
	}
}

function content(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		schema: 'arena.settlement.v1',
		bid: 'b'.repeat(64),
		outcome: 'settle',
		proofs: [proof({ amount: 64 }), proof({ amount: 4 })],
		sig: 'd'.repeat(128),
		...over,
	}
}

const tagsFor = (body: Record<string, unknown>): string[][] => [
	['bid', String(body.bid)],
	['outcome', String(body.outcome)],
	['p', PUB],
]

function signed(over: { content?: Record<string, unknown>; tags?: string[][]; kind?: number } = {}): ArenaSettlementCarrierEventLike {
	const body = over.content ?? content()
	return finalizeEvent(
		{
			kind: over.kind ?? ARENA_SETTLEMENT_CARRIER_KIND,
			created_at: 1_794_999_999,
			tags: over.tags ?? tagsFor(body),
			content: JSON.stringify(body),
		},
		SK,
	) as unknown as ArenaSettlementCarrierEventLike
}

const refusalOf = (event: ArenaSettlementCarrierEventLike): ArenaSettlementCarrierRefusalName => {
	try {
		parseArenaSettlementCarrierEvent(event)
	} catch (error) {
		if (error instanceof ArenaSettlementCarrierError) return error.refusal
		throw error
	}
	throw new Error('expected a refusal, got a parsed carrier')
}

// ==========================================================================

describe('parseArenaSettlementCarrierEvent', () => {
	test('parses a signed carrier and derives the receipt output shape', () => {
		const parsed = parseArenaSettlementCarrierEvent(signed())
		expect(parsed.bid).toBe('b'.repeat(64))
		expect(parsed.outcome).toBe('settle')
		expect(parsed.total).toBe(68)
		expect(parsed.outputs).toHaveLength(2)
		expect(parsed.outputs[0].recipient).toBe(RECIPIENT)
		expect(parsed.outputs[0].amount).toBe(64)
		expect(parsed.signature).toBe('d'.repeat(128))
	})

	test('no anchor is required (a carrier has none)', () => {
		const parsed = parseArenaSettlementCarrierEvent(
			signed({
				tags: [
					['bid', 'b'.repeat(64)],
					['outcome', 'settle'],
				],
			}),
		)
		expect(parsed.outcome).toBe('settle')
	})

	test('a hostile kind is refused', () => {
		expect(refusalOf(signed({ kind: 1444 }))).toBe(ARENA_CARRIER_REFUSAL_BAD_KIND)
	})

	test('a wrong schema is refused', () => {
		expect(refusalOf(signed({ content: content({ schema: 'arena.settle.v1' }) }))).toBe(ARENA_CARRIER_REFUSAL_BAD_SCHEMA)
	})

	test('a non-hex bid is refused', () => {
		expect(refusalOf(signed({ content: content({ bid: 'not-hex' }) }))).toBe(ARENA_CARRIER_REFUSAL_BAD_BID)
	})

	test('an outcome that disagrees with its tag is refused', () => {
		const body = content()
		expect(
			refusalOf(
				signed({
					content: body,
					tags: [
						['bid', body.bid as string],
						['outcome', 'refund'],
						['p', PUB],
					],
				}),
			),
		).toBe(ARENA_CARRIER_REFUSAL_BAD_OUTCOME)
	})

	test('an empty proof list is refused', () => {
		expect(refusalOf(signed({ content: content({ proofs: [] }) }))).toBe(ARENA_CARRIER_REFUSAL_BAD_PROOFS)
	})

	test('more than 64 proofs is refused', () => {
		const proofs = Array.from({ length: 65 }, (_, index) =>
			proof({ amount: 1, secret: p2pkSecret(RECIPIENT, index.toString(16).padStart(64, '0')) }),
		)
		expect(refusalOf(signed({ content: content({ proofs }) }))).toBe(ARENA_CARRIER_REFUSAL_TOO_MANY_PROOFS)
	})

	test('a tampered content fails its Nostr signature', () => {
		const event = { ...signed(), content: JSON.stringify(content({ bid: 'e'.repeat(64) })) }
		expect(refusalOf(event)).toBe(ARENA_CARRIER_REFUSAL_BAD_SIGNATURE)
	})

	test('an unreadable P2PK secret yields a null recipient, never a throw', () => {
		const parsed = parseArenaSettlementCarrierEvent(signed({ content: content({ proofs: [proof({ secret: 'not-p2pk' })] }) }))
		expect(parsed.outputs[0].recipient).toBeNull()
	})

	test('isVerified accepts the frozen shape and rejects a hostile one', () => {
		expect(isVerifiedArenaSettlementCarrierEvent(signed())).toBe(true)
		expect(isVerifiedArenaSettlementCarrierEvent(signed({ kind: 1443 }))).toBe(false)
	})

	test('dedupe keeps one carrier per (bid, outcome) and selection filters by move', () => {
		const a = parseArenaSettlementCarrierEvent(signed())
		const b = parseArenaSettlementCarrierEvent(signed({ content: content({ sig: 'f'.repeat(128) }) }))
		expect(dedupeArenaSettlementCarriers([a, b])).toHaveLength(1)
		expect(selectArenaSettlementCarriersForMove([a], 'b'.repeat(64), 'settle')).toHaveLength(1)
		expect(selectArenaSettlementCarriersForMove([a], 'b'.repeat(64), 'refund')).toHaveLength(0)
	})
})
