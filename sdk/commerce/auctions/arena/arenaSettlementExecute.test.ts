/**
 * `arenaSettlementExecute.test.ts` — building and running the committed
 * `SIG_ALL` swap from public facts (contract §4), then the 1452 carrier (§3).
 * Real DLEQ-verified signatures; the carrier is parsed back with the carrier
 * reader so the wire shape is proven round-trip.
 */
import { describe, expect, test } from 'bun:test'
import { Amount, createDLEQProof, getPubKeyFromPrivKey, hashToCurve, pointFromHex, type Proof } from '@cashu/cashu-ts'
import { bytesToHex } from '@noble/hashes/utils.js'
import { arenaWalletPubkey } from '@sdk/commerce/auctions/arena'
import type { AuctionFundsMintAccess } from '@sdk/commerce/payments/wallet/auctionFunds'
import { arenaOutputBPoint, arenaSigAllDigest, type ArenaEscrowProof, type ArenaOutcomeTemplate } from './arenaBidFunding'
import { parseArenaSettlementCarrierEvent, type ArenaSettlementCarrierEventLike } from './arenaSettlementCarrierRead'
import {
	ARENA_EXECUTE_REFUSAL_ESCROW_SPENT,
	ArenaSettlementExecuteError,
	buildArenaSettlementCarrierDraft,
	buildArenaSettlementSwapBody,
	executeArenaSettlement,
	type ArenaSettlementExecuteHost,
} from './arenaSettlementExecute'
import { finalizeEvent } from 'nostr-tools'

// ---------- Deterministic keys --------------------------------------------

const W_PRIV = bytesToHex(new Uint8Array(32).fill(7))
const W_PUB = arenaWalletPubkey(W_PRIV)
const MINT_PRIV = new Uint8Array(32).fill(5)
const MINT_PUB = bytesToHex(getPubKeyFromPrivKey(MINT_PRIV))
const MINT_SCALAR = BigInt(`0x${bytesToHex(MINT_PRIV)}`)
const KEYSET = '00'.repeat(32)
const MINT_URL = 'http://127.0.0.1:3338'
const G = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const KEYS = { '96': MINT_PUB }
const R = '11'.repeat(32)
const SECRET = JSON.stringify(['P2PK', { nonce: 'b'.repeat(64), data: W_PUB, tags: [['sigflag', 'SIG_INPUTS']] }])
const B_POINT = hashToCurve(new TextEncoder().encode(SECRET)).add(pointFromHex(G).multiply(BigInt(`0x${R}`)))

const ESCROW: ArenaEscrowProof[] = [{ id: KEYSET, amount: 96, secret: 'escrow-secret', C: '02' + 'cd'.repeat(32) }]

function template(): ArenaOutcomeTemplate {
	return {
		inputs: ESCROW,
		outputs: [{ amount: 96, id: KEYSET, secret: SECRET, r: R }],
		digest: 'd'.repeat(64),
		bidder_signature: 'e'.repeat(128),
	}
}

// ---------- Fakes ----------------------------------------------------------

function fakeWallet() {
	let held: Proof[] = []
	return {
		state: {
			dump: () => ({ proofs: [{ mint: MINT_URL, proofs: held }] }),
			getProofs: (filter: { mint: string }) => (filter.mint === MINT_URL ? held : []),
			update: async (update: { store: Proof[]; mint: string; destroy?: Proof[] }) => {
				const destroyed = new Set((update.destroy ?? []).map((proof) => proof.secret))
				held = [...held.filter((proof) => !destroyed.has(proof.secret)), ...update.store]
			},
		},
		getHeld: () => held,
	}
}

function fakeMintAccess(over: { states?: ('UNSPENT' | 'SPENT')[] } = {}) {
	const access = {
		cashuWalletForMint: async () => ({
			cashuWallet: {
				mint: {
					swap: async (payload: { outputs: { amount: Amount; id: string; B_: string }[] }) => ({
						signatures: payload.outputs.map((out) => {
							const dleq = createDLEQProof(pointFromHex(out.B_), MINT_PRIV)
							return {
								id: out.id,
								amount: out.amount,
								C_: pointFromHex(out.B_).multiply(MINT_SCALAR).toHex(true),
								dleq: { e: bytesToHex(dleq.e), s: bytesToHex(dleq.s) },
							}
						}),
					}),
					getKeys: async () => ({ keysets: [{ id: KEYSET, keys: KEYS }] }),
				},
				checkProofsStates: async () => (over.states ?? ['UNSPENT']).map((state, index) => ({ Y: `y${index}`, state, witness: null })),
				receive: async () => [{ id: KEYSET, amount: Amount.from(96), secret: 'received', C: '02' + 'ee'.repeat(32) }],
			},
		}),
	} as unknown as AuctionFundsMintAccess
	return { access }
}

function host(over: { mint: AuctionFundsMintAccess; published?: ArenaSettlementCarrierEventLike[] }): ArenaSettlementExecuteHost {
	return {
		mint: over.mint,
		getWallet: () => fakeWallet(),
		isWalletReady: () => true,
		getWalletP2pk: () => W_PUB,
		getWalletPrivkey: () => W_PRIV,
		getExpectedMintUrl: () => MINT_URL,
		getWalletMints: () => [MINT_URL],
		getExpectedKeysetId: () => null,
		getCourierPubkey: () => W_PUB,
		publishCarrier: async (draft) => {
			over.published?.push(
				finalizeEvent(
					{ kind: draft.kind, created_at: draft.created_at, tags: draft.tags, content: draft.content },
					new Uint8Array(32).fill(9),
				) as unknown as ArenaSettlementCarrierEventLike,
			)
		},
		now: () => 1_794_999_999,
	}
}

const INPUT = { bid: 'b'.repeat(64), outcome: 'settle' as const, escrow: ESCROW, template: template(), committeeSignature: 'f'.repeat(128) }

// ==========================================================================

describe('buildArenaSettlementSwapBody', () => {
	test('carries the witness on inputs[0] only and recomputes the digest', () => {
		const body = buildArenaSettlementSwapBody({
			escrow: ESCROW,
			template: template(),
			bidderSignature: 'e'.repeat(128),
			committeeSignature: 'f'.repeat(128),
		})
		expect(body.inputs).toHaveLength(1)
		expect(body.inputs[0].witness).toBe(JSON.stringify({ signatures: ['e'.repeat(128), 'f'.repeat(128)] }))
		expect(body.outputs[0].B_).toBe(arenaOutputBPoint(template().outputs[0]))
		expect(body.digest).toBe(arenaSigAllDigest(ESCROW, [{ amount: 96, B_: arenaOutputBPoint(template().outputs[0]) }]))
	})

	test('refuses a non-hex signature', () => {
		expect(() =>
			buildArenaSettlementSwapBody({ escrow: ESCROW, template: template(), bidderSignature: 'x', committeeSignature: 'f'.repeat(128) }),
		).toThrow()
	})
})

describe('buildArenaSettlementCarrierDraft', () => {
	test('writes the contract §3 content and tags', () => {
		const draft = buildArenaSettlementCarrierDraft({
			bid: 'b'.repeat(64),
			outcome: 'settle',
			proofs: [{ id: KEYSET, amount: 96, secret: SECRET, C: '02' + 'ff'.repeat(32), dleq: { e: '1'.repeat(64), s: '2'.repeat(64), r: R } }],
			signature: 'f'.repeat(128),
			courierPubkey: W_PUB,
			createdAt: 1_794_999_999,
		})
		expect(draft.kind).toBe(1452)
		expect(draft.tags).toEqual([
			['bid', 'b'.repeat(64)],
			['outcome', 'settle'],
			['p', W_PUB],
		])
		const content = JSON.parse(draft.content)
		expect(content.schema).toBe('arena.settlement.v1')
		expect(content.sig).toBe('f'.repeat(128))
		expect(content.proofs[0].id).toBe(KEYSET)
	})
})

describe('executeArenaSettlement', () => {
	test('swaps, receives this wallet’s output, and publishes a parseable carrier', async () => {
		const { access } = fakeMintAccess()
		const published: ArenaSettlementCarrierEventLike[] = []
		const execution = await executeArenaSettlement(host({ mint: access, published }), INPUT)
		expect(execution.proofs).toHaveLength(1)
		expect(execution.received).toBe(96)
		expect(execution.published).toBe(true)
		expect(published).toHaveLength(1)
		const parsed = parseArenaSettlementCarrierEvent(published[0])
		expect(parsed.outcome).toBe('settle')
		expect(parsed.outputs[0].recipient).toBe(W_PUB)
		expect(parsed.outputs[0].C).toBe(execution.proofs[0].C)
	})

	test('an escrow the mint already spent is refused before the swap', async () => {
		const { access } = fakeMintAccess({ states: ['SPENT'] })
		try {
			await executeArenaSettlement(host({ mint: access }), INPUT)
			throw new Error('expected a refusal')
		} catch (error) {
			if (!(error instanceof ArenaSettlementExecuteError)) throw error
			expect(error.refusal).toBe(ARENA_EXECUTE_REFUSAL_ESCROW_SPENT)
		}
	})
})
