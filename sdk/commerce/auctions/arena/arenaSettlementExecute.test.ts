/**
 * `arenaSettlementExecute.test.ts` — building and running the committed
 * `SIG_ALL` swap from public facts (contract §4), then the 1452 carrier (§3).
 * Real DLEQ-verified mint signatures and **real BIP-340 signatures over the
 * recomputed digest** (bidder + committee), because the executor now verifies
 * the commitment the way the facilitator does before building a body. The
 * carrier is parsed back with the carrier reader so the wire shape is proven
 * round-trip.
 */
import { describe, expect, test } from 'bun:test'
import { Amount, createDLEQProof, getPubKeyFromPrivKey, hashToCurve, pointFromHex, schnorrSignDigest, type Proof } from '@cashu/cashu-ts'
import { bytesToHex } from '@noble/hashes/utils.js'
import { arenaWalletPubkey } from '@sdk/commerce/auctions/arena'
import type { AuctionFundsMintAccess } from '@sdk/commerce/payments/wallet/auctionFunds'
import { arenaOutputBPoint, arenaSigAllDigest, type ArenaEscrowProof, type ArenaOutcomeTemplate } from './arenaBidFunding'
import { parseArenaSettlementCarrierEvent, type ArenaSettlementCarrierEventLike } from './arenaSettlementCarrierRead'
import {
	ARENA_EXECUTE_REFUSAL_BAD_INPUT,
	ARENA_EXECUTE_REFUSAL_DEADLINE,
	ARENA_EXECUTE_REFUSAL_ESCROW_SPENT,
	ArenaSettlementExecuteError,
	buildArenaSettlementCarrierDraft,
	buildArenaSettlementSwapBody,
	executeArenaSettlement,
	verifyArenaSettlementCommitment,
	type ArenaSettlementExecuteHost,
} from './arenaSettlementExecute'
import { finalizeEvent } from 'nostr-tools'

// ---------- Deterministic keys --------------------------------------------

const W_PRIV = bytesToHex(new Uint8Array(32).fill(7))
const W_PUB = arenaWalletPubkey(W_PRIV)
const COMMITTEE_PRIV = bytesToHex(new Uint8Array(32).fill(3))
const COMMITTEE_PUB = arenaWalletPubkey(COMMITTEE_PRIV)
const MINT_PRIV = new Uint8Array(32).fill(5)
const MINT_PUB = bytesToHex(getPubKeyFromPrivKey(MINT_PRIV))
const MINT_SCALAR = BigInt(`0x${bytesToHex(MINT_PRIV)}`)
const KEYSET = '00'.repeat(32)
const MINT_URL = 'http://127.0.0.1:3338'
const G = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const KEYS = { '96': MINT_PUB }
const R = '11'.repeat(32)
const NOW = 1_794_999_999
const LOCKTIME = NOW + 600

/** The committed 2-of-2 SIG_ALL escrow lock for this bidder and the committee. */
const escrowSecret = (input: { committeeKey?: string; locktime?: number; data?: string; sigflag?: string } = {}): string =>
	JSON.stringify([
		'P2PK',
		{
			nonce: 'b'.repeat(64),
			data: input.data ?? W_PUB,
			tags: [
				['locktime', String(input.locktime ?? LOCKTIME)],
				['pubkeys', input.committeeKey ?? COMMITTEE_PUB],
				['n_sigs', '2'],
				['refund', W_PUB],
				['sigflag', input.sigflag ?? 'SIG_ALL'],
			],
		},
	])

const escrow = (secret = escrowSecret()): ArenaEscrowProof[] => [{ id: KEYSET, amount: 96, secret, C: '02' + 'cd'.repeat(32) }]
const ESCROW = escrow()

const OUTPUT_SECRET = JSON.stringify(['P2PK', { nonce: 'c'.repeat(64), data: W_PUB, tags: [['sigflag', 'SIG_INPUTS']] }])
const OUTPUT = { amount: 96, id: KEYSET, secret: OUTPUT_SECRET, r: R }

function commitment(over: { escrow?: ArenaEscrowProof[]; output?: typeof OUTPUT; committeeKey?: string } = {}) {
	const proofs = over.escrow ?? ESCROW
	const output = over.output ?? OUTPUT
	const digest = arenaSigAllDigest(
		proofs.map((proof) => ({ secret: proof.secret, C: proof.C })),
		[{ amount: output.amount, B_: arenaOutputBPoint(output) }],
	)
	return {
		digest,
		template: {
			inputs: proofs,
			outputs: [output],
			digest,
			bidder_signature: schnorrSignDigest(digest, W_PRIV),
		} satisfies ArenaOutcomeTemplate,
		committeeSignature: schnorrSignDigest(digest, over.committeeKey ?? COMMITTEE_PRIV),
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

function host(over: {
	mint: AuctionFundsMintAccess
	published?: ArenaSettlementCarrierEventLike[]
	groupKey?: string | null
	chainTimeSec?: number | null
}): ArenaSettlementExecuteHost {
	return {
		mint: over.mint,
		getWallet: () => fakeWallet(),
		isWalletReady: () => true,
		getWalletP2pk: () => W_PUB,
		getWalletPrivkey: () => W_PRIV,
		getExpectedMintUrl: () => MINT_URL,
		getWalletMints: () => [MINT_URL],
		getExpectedKeysetId: () => null,
		getCommitteeGroupKey: () => (over.groupKey === undefined ? COMMITTEE_PUB : over.groupKey),
		getChainTimeSec: () => (over.chainTimeSec === undefined ? NOW : over.chainTimeSec),
		getCourierPubkey: () => W_PUB,
		publishCarrier: async (draft) => {
			over.published?.push(
				finalizeEvent(
					{ kind: draft.kind, created_at: draft.created_at, tags: draft.tags, content: draft.content },
					new Uint8Array(32).fill(9),
				) as unknown as ArenaSettlementCarrierEventLike,
			)
		},
		now: () => NOW * 1000,
	}
}

const INPUT = (): {
	bid: string
	outcome: 'settle'
	escrow: ArenaEscrowProof[]
	template: ArenaOutcomeTemplate
	committeeSignature: string
} => {
	const { template, committeeSignature } = commitment()
	return { bid: 'b'.repeat(64), outcome: 'settle', escrow: ESCROW, template, committeeSignature }
}

// ==========================================================================

describe('buildArenaSettlementSwapBody', () => {
	test('carries the witness on inputs[0] only and recomputes the digest', () => {
		const { template, committeeSignature } = commitment()
		const body = buildArenaSettlementSwapBody({
			escrow: ESCROW,
			template,
			bidderSignature: template.bidder_signature,
			committeeSignature,
		})
		expect(body.inputs).toHaveLength(1)
		expect(body.inputs[0].witness).toBe(JSON.stringify({ signatures: [template.bidder_signature, committeeSignature] }))
		expect(body.outputs[0].B_).toBe(arenaOutputBPoint(OUTPUT))
		expect(body.digest).toBe(arenaSigAllDigest(ESCROW, [{ amount: 96, B_: arenaOutputBPoint(OUTPUT) }]))
	})

	test('refuses a non-hex signature', () => {
		expect(() =>
			buildArenaSettlementSwapBody({
				escrow: ESCROW,
				template: commitment().template,
				bidderSignature: 'x',
				committeeSignature: 'f'.repeat(128),
			}),
		).toThrow()
	})
})

describe('buildArenaSettlementCarrierDraft', () => {
	test('writes the contract §3 content and tags', () => {
		const draft = buildArenaSettlementCarrierDraft({
			bid: 'b'.repeat(64),
			outcome: 'settle',
			proofs: [
				{ id: KEYSET, amount: 96, secret: OUTPUT_SECRET, C: '02' + 'ff'.repeat(32), dleq: { e: '1'.repeat(64), s: '2'.repeat(64), r: R } },
			],
			signature: 'f'.repeat(128),
			courierPubkey: W_PUB,
			createdAt: NOW,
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

describe('verifyArenaSettlementCommitment', () => {
	const verify = (over: Parameters<typeof commitment>[0] = {}, at = NOW) => {
		const { template, committeeSignature } = commitment(over)
		return verifyArenaSettlementCommitment({
			escrow: ESCROW,
			template,
			committeeSignature,
			committeeGroupPubkey: COMMITTEE_PUB,
			nowSec: at,
		})
	}
	const refusalOf = (fn: () => unknown): string => {
		try {
			fn()
		} catch (error) {
			if (error instanceof ArenaSettlementExecuteError) return error.refusal
			throw error
		}
		throw new Error('expected a refusal')
	}

	test('accepts the committed lock and both real signatures', () => {
		expect(verify()).toEqual({ digest: commitment().digest, locktime: LOCKTIME, bidderWallet: W_PUB })
	})

	test('refuses an escrow locked to another committee key', () => {
		const other = arenaWalletPubkey(bytesToHex(new Uint8Array(32).fill(4)))
		const proofs = escrow(escrowSecret({ committeeKey: other }))
		const { template, committeeSignature } = commitment({ escrow: proofs })
		expect(
			refusalOf(() =>
				verifyArenaSettlementCommitment({
					escrow: proofs,
					template,
					committeeSignature,
					committeeGroupPubkey: COMMITTEE_PUB,
					nowSec: NOW,
				}),
			),
		).toBe(ARENA_EXECUTE_REFUSAL_BAD_INPUT)
	})

	test('refuses an escrow that is not SIG_ALL with two signatures', () => {
		const proofs = escrow(escrowSecret({ sigflag: 'SIG_INPUTS' }))
		const { template, committeeSignature } = commitment({ escrow: proofs })
		expect(
			refusalOf(() =>
				verifyArenaSettlementCommitment({
					escrow: proofs,
					template,
					committeeSignature,
					committeeGroupPubkey: COMMITTEE_PUB,
					nowSec: NOW,
				}),
			),
		).toBe(ARENA_EXECUTE_REFUSAL_BAD_INPUT)
	})

	test('refuses a template digest that does not recompute', () => {
		const { template, committeeSignature } = commitment()
		expect(
			refusalOf(() =>
				verifyArenaSettlementCommitment({
					escrow: ESCROW,
					template: { ...template, digest: 'd'.repeat(64) },
					committeeSignature,
					committeeGroupPubkey: COMMITTEE_PUB,
					nowSec: NOW,
				}),
			),
		).toBe(ARENA_EXECUTE_REFUSAL_BAD_INPUT)
	})

	test('refuses a bidder signature by a key that is not the escrow data', () => {
		const { template, committeeSignature } = commitment()
		expect(
			refusalOf(() =>
				verifyArenaSettlementCommitment({
					escrow: ESCROW,
					template: { ...template, bidder_signature: schnorrSignDigest(template.digest, COMMITTEE_PRIV) },
					committeeSignature,
					committeeGroupPubkey: COMMITTEE_PUB,
					nowSec: NOW,
				}),
			),
		).toBe(ARENA_EXECUTE_REFUSAL_BAD_INPUT)
	})

	test('refuses a swap that cannot finish before locktime', () => {
		expect(refusalOf(() => verify({}, LOCKTIME - 40))).toBe(ARENA_EXECUTE_REFUSAL_DEADLINE)
		expect(() => verify({}, LOCKTIME - 41)).not.toThrow()
	})
})

describe('executeArenaSettlement', () => {
	test('swaps, receives this wallet’s output, and publishes a parseable carrier', async () => {
		const { access } = fakeMintAccess()
		const published: ArenaSettlementCarrierEventLike[] = []
		const execution = await executeArenaSettlement(host({ mint: access, published }), INPUT())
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
			await executeArenaSettlement(host({ mint: access }), INPUT())
			throw new Error('expected a refusal')
		} catch (error) {
			if (!(error instanceof ArenaSettlementExecuteError)) throw error
			expect(error.refusal).toBe(ARENA_EXECUTE_REFUSAL_ESCROW_SPENT)
		}
	})

	test('refuses without the committed group key rather than swapping unverified', async () => {
		const { access } = fakeMintAccess()
		expect(
			await executeArenaSettlement(host({ mint: access, groupKey: null }), INPUT()).then(
				() => 'no-refusal',
				(error: unknown) => (error instanceof ArenaSettlementExecuteError ? error.refusal : 'other'),
			),
		).toBe(ARENA_EXECUTE_REFUSAL_BAD_INPUT)
	})

	test('refuses past the deadline before touching the mint', async () => {
		const { access } = fakeMintAccess()
		expect(
			await executeArenaSettlement(host({ mint: access, chainTimeSec: LOCKTIME - 40 }), INPUT()).then(
				() => 'no-refusal',
				(error: unknown) => (error instanceof ArenaSettlementExecuteError ? error.refusal : 'other'),
			),
		).toBe(ARENA_EXECUTE_REFUSAL_DEADLINE)
	})
})
