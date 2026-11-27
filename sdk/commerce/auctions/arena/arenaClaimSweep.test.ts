/**
 * `arenaClaimSweep.test.ts` — the claim order over injected ports, with fakes
 * (no relay, no mint, no React). The last case runs the **real**
 * `executeArenaSettlement` behind the sweep's swap port, so the 1452 carrier is
 * proven to be published through the injectable publisher the host wires.
 */
import { describe, expect, test } from 'bun:test'
import { Amount, createDLEQProof, getPubKeyFromPrivKey, hashToCurve, pointFromHex, schnorrSignDigest, type Proof } from '@cashu/cashu-ts'
import { bytesToHex } from '@noble/hashes/utils.js'
import { finalizeEvent } from 'nostr-tools'
import { arenaOutputBPoint, arenaSigAllDigest, arenaWalletPubkey } from './arenaBidFunding'
import type { ArenaEscrowProof, ArenaOutcomeTemplate } from './arenaBidFunding'
import type { ArenaReceiptClaimRecord } from './arenaReceiptClaims'
import type { ParsedArenaReceipt } from './arenaReceiptsRead'
import { runArenaClaimSweep, type ArenaClaimMoveFacts, type ArenaClaimSweepHost } from './arenaClaimSweep'
import { executeArenaSettlement, type ArenaSettlementExecuteHost } from './arenaSettlementExecute'
import { parseArenaSettlementCarrierEvent, type ArenaSettlementCarrierEventLike } from './arenaSettlementCarrierRead'
import type { AuctionFundsMintAccess } from '@sdk/commerce/payments/wallet/auctionFunds'

// ---------- Deterministic crypto (only the real-execute case needs it) ------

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
const COMMITTEE_PRIV = bytesToHex(new Uint8Array(32).fill(3))
const COMMITTEE_PUB = arenaWalletPubkey(COMMITTEE_PRIV)
const NOW = 1_794_999_999
const LOCKTIME = NOW + 600
/** The one canonical 2-of-2 SIG_ALL escrow condition this bidder committed. */
const ESCROW_SECRET = JSON.stringify([
	'P2PK',
	{
		nonce: 'b'.repeat(64),
		data: W_PUB,
		tags: [
			['locktime', String(LOCKTIME)],
			['pubkeys', COMMITTEE_PUB],
			['n_sigs', '2'],
			['refund', W_PUB],
			['sigflag', 'SIG_ALL'],
		],
	},
])
const ESCROW: ArenaEscrowProof[] = [{ id: KEYSET, amount: 96, secret: ESCROW_SECRET, C: '02' + 'cd'.repeat(32) }]
const OUTPUT = { amount: 96, id: KEYSET, secret: SECRET, r: R }
const DIGEST = arenaSigAllDigest(ESCROW, [{ amount: 96, B_: arenaOutputBPoint(OUTPUT) }])
const COMMITTEE_SIG = schnorrSignDigest(DIGEST, COMMITTEE_PRIV)

function template(): ArenaOutcomeTemplate {
	return {
		inputs: ESCROW,
		outputs: [OUTPUT],
		digest: DIGEST,
		bidder_signature: schnorrSignDigest(DIGEST, W_PRIV),
	}
}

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

function fakeMintAccess(): AuctionFundsMintAccess {
	return {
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
				checkProofsStates: async (_proofs: unknown[]) => [{ Y: 'y', state: 'UNSPENT', witness: null }],
				receive: async () => [{ id: KEYSET, amount: Amount.from(96), secret: 'received', C: '02' + 'ee'.repeat(32) }],
			},
		}),
	} as unknown as AuctionFundsMintAccess
}

function executeHost(mint: AuctionFundsMintAccess, published: ArenaSettlementCarrierEventLike[]): ArenaSettlementExecuteHost {
	return {
		mint,
		getWallet: () => fakeWallet(),
		isWalletReady: () => true,
		getWalletP2pk: () => W_PUB,
		getWalletPrivkey: () => W_PRIV,
		getExpectedMintUrl: () => MINT_URL,
		getWalletMints: () => [MINT_URL],
		getExpectedKeysetId: () => null,
		getCommitteeGroupKey: () => COMMITTEE_PUB,
		getChainTimeSec: () => NOW,
		getCourierPubkey: () => W_PUB,
		publishCarrier: async (draft) => {
			published.push(
				finalizeEvent(
					{ kind: draft.kind, created_at: draft.created_at, tags: draft.tags, content: draft.content },
					new Uint8Array(32).fill(9),
				) as unknown as ArenaSettlementCarrierEventLike,
			)
		},
		now: () => 1_794_999_999,
	}
}

// ---------- Plain fakes for the receipt/restore legs ------------------------

const RECEIPT = {
	eventId: 'r1',
	bidId: 'b'.repeat(64),
	outcome: 'settle',
	auctionId: '1440:seller:d1',
	outputs: [],
} as unknown as ParsedArenaReceipt

function facts(over: Partial<ArenaClaimMoveFacts> = {}): ArenaClaimMoveFacts {
	return {
		moveKey: over.moveKey ?? 'b'.repeat(64) + '\u0000settle',
		bidId: over.bidId ?? 'b'.repeat(64),
		outcome: over.outcome ?? 'settle',
		auctionId: over.auctionId ?? '1440:seller:d1',
		receipt: over.receipt ?? null,
		template: over.template ?? null,
		escrow: over.escrow ?? null,
		committeeSignature: over.committeeSignature ?? null,
		escrowUnspent: over.escrowUnspent ?? null,
	}
}

interface SweepCalls {
	claimReceipts: ParsedArenaReceipt[][]
	restoreMove: Array<Record<string, unknown>>
	execute: Array<Record<string, unknown>>
	records: ArenaReceiptClaimRecord[]
}

function makeHost(over: {
	record?: ArenaReceiptClaimRecord
	calls?: SweepCalls
	restoreRun?: 'claimed' | 'found-nothing' | 'skipped'
	execute?: ArenaClaimSweepHost['execute']
}): { host: ArenaClaimSweepHost; calls: SweepCalls } {
	const calls: SweepCalls = over.calls ?? { claimReceipts: [], restoreMove: [], execute: [], records: [] }
	let record = over.record ?? []
	const host: ArenaClaimSweepHost = {
		claims: {
			claimReceipts: async (receipts) => {
				calls.claimReceipts.push([...receipts])
				record = [
					...record,
					{
						moveKey: `${receipts[0].bidId}\u0000${receipts[0].outcome}`,
						bidId: receipts[0].bidId,
						outcome: receipts[0].outcome,
						eventId: receipts[0].eventId,
						auctionId: receipts[0].auctionId,
						amount: 96,
						spentSecrets: ['s'],
						source: 'receipt',
						claimedAt: 1,
					},
				]
				return {
					claimed: receipts.map((receipt) => ({
						bidId: receipt.bidId,
						outcome: receipt.outcome,
						eventId: receipt.eventId,
						auctionId: receipt.auctionId,
						amount: 96,
						keysetId: KEYSET,
					})),
					refusals: [],
					skipped: 0,
				}
			},
		},
		restore: {
			restoreMove: async (input) => {
				calls.restoreMove.push(input as unknown as Record<string, unknown>)
				if (over.restoreRun === 'found-nothing') return { kind: 'restore-found-nothing', moveKey: input.moveKey }
				if (over.restoreRun === 'skipped')
					return { kind: 'skipped', moveKey: input.moveKey, refusal: 'arena.claim.already_claimed', detail: 'no' }
				record = [
					...record,
					{
						moveKey: input.moveKey,
						bidId: input.bidId,
						outcome: input.outcome,
						eventId: '',
						auctionId: input.auctionId,
						amount: 96,
						spentSecrets: ['s'],
						source: 'restore',
						claimedAt: 1,
					},
				]
				return { kind: 'claimed-by-restore', moveKey: input.moveKey, amount: 96, keysetId: KEYSET, spentSecrets: ['s'] }
			},
		},
		execute: async (input) => {
			calls.execute.push(input as unknown as Record<string, unknown>)
			if (over.execute) return over.execute(input)
			return { proofs: [], received: 0, walletProofs: [], carrier: {} as never, published: false }
		},
		getClaimRecord: () => record,
		setClaimRecord: (next) => {
			record = next
			calls.records.push(next)
		},
		refresh: async () => {},
		now: () => 1_794_999_999,
	}
	return { host, calls }
}

// ==========================================================================

describe('runArenaClaimSweep — receipt → restore → swap', () => {
	test('a receipt is claimed through the receipt leg', async () => {
		const { host, calls } = makeHost({})
		const run = await runArenaClaimSweep([facts({ receipt: RECEIPT })], host)
		expect(run.moves[0].strategy).toBe('receipt')
		expect(run.claimed).toHaveLength(1)
		expect(calls.claimReceipts).toHaveLength(1)
		expect(calls.restoreMove).toHaveLength(0)
		expect(calls.execute).toHaveLength(0)
	})

	test('only a committed template selects the restore', async () => {
		const { host, calls } = makeHost({})
		const run = await runArenaClaimSweep([facts({ template: template() })], host)
		expect(run.moves[0].strategy).toBe('restore')
		expect(run.moves[0].restoreOutcome).toBe('claimed')
		expect(run.claimed).toHaveLength(1)
		expect(calls.restoreMove).toHaveLength(1)
		expect(calls.claimReceipts).toHaveLength(0)
	})

	test('a recorded move is none and claims nothing', async () => {
		const moveKey = 'b'.repeat(64) + '\u0000settle'
		const record: ArenaReceiptClaimRecord = [
			{
				moveKey,
				bidId: 'b'.repeat(64),
				outcome: 'settle',
				eventId: 'r1',
				auctionId: '1440:seller:d1',
				amount: 96,
				spentSecrets: ['s'],
				source: 'restore',
				claimedAt: 1,
			},
		]
		const { host, calls } = makeHost({ record })
		const run = await runArenaClaimSweep([facts({ receipt: RECEIPT, moveKey })], host)
		expect(run.moves[0].strategy).toBe('none')
		expect(run.skipped).toBe(1)
		expect(run.claimed).toHaveLength(0)
		expect(calls.claimReceipts).toHaveLength(0)
		expect(calls.restoreMove).toHaveLength(0)
	})

	test('a late receipt after a restore does not double-claim', async () => {
		const moveKey = 'b'.repeat(64) + '\u0000settle'
		const record: ArenaReceiptClaimRecord = [
			{
				moveKey,
				bidId: 'b'.repeat(64),
				outcome: 'settle',
				eventId: '',
				auctionId: '1440:seller:d1',
				amount: 96,
				spentSecrets: ['s'],
				source: 'restore',
				claimedAt: 1,
			},
		]
		const { host, calls } = makeHost({ record })
		const run = await runArenaClaimSweep([facts({ receipt: RECEIPT, moveKey })], host)
		expect(run.claimed).toHaveLength(0)
		expect(calls.claimReceipts).toHaveLength(0)
		expect(calls.records).toHaveLength(0)
	})

	test('an UNSPENT escrow with a 1451 and no restorable template selects the swap', async () => {
		const published: ArenaSettlementCarrierEventLike[] = []
		const mint = fakeMintAccess()
		const { host, calls } = makeHost({
			// The restore leg is attempted first (a template exists) and finds nothing —
			// the swap then arrives through the handover's fall-through, which is the only
			// way it is reachable when a committed template exists.
			restoreRun: 'found-nothing',
			execute: (input) =>
				executeArenaSettlement(executeHost(mint, published), {
					bid: input.bidId,
					outcome: input.outcome,
					escrow: input.escrow,
					template: input.template,
					committeeSignature: input.committeeSignature,
				}),
		})
		const run = await runArenaClaimSweep(
			[
				facts({
					template: template(),
					escrow: ESCROW,
					committeeSignature: COMMITTEE_SIG,
					escrowUnspent: true,
				}),
			],
			host,
		)
		expect(run.moves[0].strategy).toBe('restore')
		expect(run.moves[0].executed).toBe(true)
		expect(run.claimed).toHaveLength(1)
		expect(calls.execute).toHaveLength(1)
		// The 1452 carrier is published through the injectable publisher the host wires.
		expect(published).toHaveLength(1)
		const parsed = parseArenaSettlementCarrierEvent(published[0])
		expect(parsed.outcome).toBe('settle')
		expect(parsed.outputs[0].recipient).toBe(W_PUB)
		// The move is recorded in the ONE record with its source.
		const recorded = calls.records.at(-1) ?? []
		expect(recorded.at(-1)?.source).toBe('swap')
		expect(recorded.at(-1)?.moveKey).toBe(run.claimed[0].bidId + '\u0000settle')
	})

	test('a restore that found nothing falls through to the swap when it is available', async () => {
		const mint = fakeMintAccess()
		const published: ArenaSettlementCarrierEventLike[] = []
		const { host } = makeHost({
			restoreRun: 'found-nothing',
			execute: (input) =>
				executeArenaSettlement(executeHost(mint, published), {
					bid: input.bidId,
					outcome: input.outcome,
					escrow: input.escrow,
					template: input.template,
					committeeSignature: input.committeeSignature,
				}),
		})
		const run = await runArenaClaimSweep(
			[facts({ template: template(), escrow: ESCROW, committeeSignature: COMMITTEE_SIG, escrowUnspent: true })],
			host,
		)
		expect(run.moves[0].strategy).toBe('restore')
		expect(run.moves[0].executed).toBe(true)
		expect(run.moves[0].restoreOutcome).toBeUndefined()
		expect(run.claimed).toHaveLength(1)
	})

	test('a restore that found nothing with no swap available stays restore-found-nothing', async () => {
		const { host } = makeHost({ restoreRun: 'found-nothing' })
		const run = await runArenaClaimSweep([facts({ template: template(), escrow: ESCROW, escrowUnspent: null })], host)
		expect(run.moves[0].strategy).toBe('restore')
		expect(run.moves[0].restoreOutcome).toBe('found-nothing')
		expect(run.moves[0].executed).toBeUndefined()
		expect(run.claimed).toHaveLength(0)
	})
})
