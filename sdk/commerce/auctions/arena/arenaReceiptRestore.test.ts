/**
 * `arenaReceiptRestore.test.ts` — the arena fallback: recovering a committed
 * payout from the mint with **no receipt**, against real DLEQ/DLEQ-verified
 * fixtures. It also proves the shared `arena_receipt_claims_v1` record makes a
 * restore and a late receipt mutually exclusive, and that NUT-07 refuses a
 * proof the mint already spent.
 */
import { describe, expect, test } from 'bun:test'
import { Amount, createDLEQProof, getPubKeyFromPrivKey, hashToCurve, pointFromHex, type Proof } from '@cashu/cashu-ts'
import { bytesToHex } from '@noble/hashes/utils.js'
import { arenaWalletPubkey } from '@sdk/commerce/auctions/arena'
import type { AuctionFundsMintAccess } from '@sdk/commerce/payments/wallet/auctionFunds'
import type { ArenaOutcomeTemplate } from './arenaBidFunding'
import { createArenaReceiptClaims, type ArenaReceiptClaimRecord, type ArenaReceiptClaimsHost } from './arenaReceiptClaims'
import type { ParsedArenaReceipt } from './arenaReceiptsRead'
import {
	ARENA_RESTORE_REFUSAL_SPENT,
	ARENA_RESTORE_REFUSAL_WALLET_UNAVAILABLE,
	selectArenaRestoreEntries,
	createArenaReceiptRestore,
	type ArenaReceiptRestoreHost,
} from './arenaReceiptRestore'
import { ARENA_CLAIM_REFUSAL_FOREIGN_KEY, ARENA_CLAIM_REFUSAL_KEYSET_MISMATCH } from './arenaReceiptClaims'
import { RESTORE_REFUSAL_WRONG_MINT } from '@sdk/commerce/payments/wallet/restore'

// ---------- Deterministic keys --------------------------------------------

const W_PRIV = bytesToHex(new Uint8Array(32).fill(7))
const W_PUB = arenaWalletPubkey(W_PRIV)
const OTHER_PUB = arenaWalletPubkey(bytesToHex(new Uint8Array(32).fill(11)))

const MINT_PRIV = new Uint8Array(32).fill(5)
const MINT_PUB = bytesToHex(getPubKeyFromPrivKey(MINT_PRIV))
const MINT_SCALAR = BigInt(`0x${bytesToHex(MINT_PRIV)}`)
const KEYSET = '00'.repeat(32)
const OTHER_KEYSET = '01'.repeat(32)
const MINT_URL = 'http://127.0.0.1:3338'
const G = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const KEYS = { '96': MINT_PUB }

const R = '11'.repeat(32)
const SECRET = JSON.stringify(['P2PK', { nonce: 'a'.repeat(64), data: W_PUB, tags: [['sigflag', 'SIG_INPUTS']] }])
const B_POINT = hashToCurve(new TextEncoder().encode(SECRET)).add(pointFromHex(G).multiply(BigInt(`0x${R}`)))

function output(over: { secret?: string; amount?: number; r?: string; id?: string } = {}) {
	return { amount: over.amount ?? 96, id: over.id ?? KEYSET, secret: over.secret ?? SECRET, r: over.r ?? R }
}

function template(over: { secret?: string; id?: string } = {}): ArenaOutcomeTemplate {
	return {
		inputs: [{ id: KEYSET, amount: 96, secret: 'escrow-secret', C: '02' + 'cd'.repeat(32) }],
		outputs: [output(over)],
		digest: 'd'.repeat(64),
		bidder_signature: 'e'.repeat(128),
	}
}

/** The mint's blind signature + DLEQ for one requested output. */
function signatureFor(payloadOutput: { amount: Amount; id: string; B_: string }, r = R, secret = SECRET) {
	const C_ = pointFromHex(payloadOutput.B_).multiply(MINT_SCALAR)
	const dleq = createDLEQProof(pointFromHex(payloadOutput.B_), MINT_PRIV)
	return {
		id: payloadOutput.id,
		amount: payloadOutput.amount,
		C_: C_.toHex(true),
		dleq: { e: bytesToHex(dleq.e), s: bytesToHex(dleq.s) },
		secret,
		r,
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

function fakeMintAccess(over: { signatures?: boolean; servedKeyset?: string; states?: ('UNSPENT' | 'SPENT' | 'PENDING')[] } = {}) {
	const receives: number[] = []
	const access = {
		cashuWalletForMint: async () => ({
			cashuWallet: {
				mint: {
					restore: async (payload: { outputs: { amount: Amount; id: string; B_: string }[] }) => {
						if (over.signatures === false) return { outputs: [], signatures: [] }
						return { outputs: payload.outputs, signatures: payload.outputs.map((out) => signatureFor(out)) }
					},
					getKeys: async () => ({ keysets: [{ id: over.servedKeyset ?? KEYSET, keys: KEYS }] }),
					getKeySets: async () => ({ keysets: [{ id: over.servedKeyset ?? KEYSET }] }),
				},
				checkProofsStates: async () => (over.states ?? ['UNSPENT']).map((state, index) => ({ Y: `y${index}`, state, witness: null })),
				receive: async () => {
					receives.push(1)
					return [{ id: KEYSET, amount: Amount.from(96), secret: 'received', C: '02' + 'ee'.repeat(32) }]
				},
			},
		}),
	} as unknown as AuctionFundsMintAccess
	return { access, receives }
}

function restoreHost(over: {
	record: ArenaReceiptClaimRecord
	mint: AuctionFundsMintAccess
	walletP2pk?: string
	privkey?: string | null
	expectedMintUrl?: string | null
	expectedKeysetId?: string | null
}) {
	let record = over.record
	const wallet = fakeWallet()
	const host: ArenaReceiptRestoreHost = {
		getWallet: () => wallet,
		isWalletReady: () => true,
		mint: over.mint,
		getWalletP2pk: () => over.walletP2pk ?? W_PUB,
		getWalletPrivkey: () => (over.privkey === undefined ? W_PRIV : over.privkey),
		getExpectedMintUrl: () => (over.expectedMintUrl === undefined ? MINT_URL : over.expectedMintUrl),
		getWalletMints: () => [MINT_URL],
		getExpectedKeysetId: () => over.expectedKeysetId ?? null,
		getClaimRecord: () => record,
		setClaimRecord: (next) => {
			record = next
		},
		refresh: async () => {},
		now: () => 1_794_999_999_000,
	}
	return { host, wallet, getRecord: () => record }
}

const move = { moveKey: `${'b'.repeat(64)}\u0000settle`, bidId: 'b'.repeat(64), outcome: 'settle', auctionId: `1440:${OTHER_PUB}:d1` }

// ==========================================================================
// restoreMove
// ==========================================================================

describe('createArenaReceiptRestore', () => {
	test('restores a committed payout with no receipt and records the move', async () => {
		const { access } = fakeMintAccess()
		const { host, wallet, getRecord } = restoreHost({ record: [], mint: access })
		const run = await createArenaReceiptRestore(host).restoreMove({ ...move, template: template() })
		expect(run.kind).toBe('claimed-by-restore')
		expect(wallet.getHeld()).toHaveLength(1)
		const recorded = getRecord()
		expect(recorded).toHaveLength(1)
		expect(recorded[0].moveKey).toBe(move.moveKey)
		expect(recorded[0].source).toBe('restore')
	})

	test('a mint that signed nothing yields restore-found-nothing and records nothing', async () => {
		const { access, receives } = fakeMintAccess({ signatures: false })
		const { host, getRecord, wallet } = restoreHost({ record: [], mint: access })
		const run = await createArenaReceiptRestore(host).restoreMove({ ...move, template: template() })
		expect(run).toEqual({ kind: 'restore-found-nothing', moveKey: move.moveKey })
		expect(getRecord()).toHaveLength(0)
		expect(wallet.getHeld()).toHaveLength(0)
		expect(receives).toHaveLength(0)
	})

	test('NUT-07 catches a spent output before any money moves', async () => {
		const { access, receives } = fakeMintAccess({ states: ['SPENT'] })
		const { host, getRecord, wallet } = restoreHost({ record: [], mint: access })
		const run = await createArenaReceiptRestore(host).restoreMove({ ...move, template: template() })
		expect(run.kind).toBe('skipped')
		if (run.kind === 'skipped') expect(run.refusal).toBe(ARENA_RESTORE_REFUSAL_SPENT)
		expect(getRecord()).toHaveLength(0)
		expect(wallet.getHeld()).toHaveLength(0)
		expect(receives).toHaveLength(0)
	})

	test('an already-recorded move is skipped (no second claim)', async () => {
		const { access, receives } = fakeMintAccess()
		const record: ArenaReceiptClaimRecord = [
			{
				moveKey: move.moveKey,
				bidId: move.bidId,
				outcome: move.outcome,
				eventId: '',
				auctionId: move.auctionId,
				amount: 96,
				spentSecrets: [SECRET],
				source: 'restore',
				claimedAt: 1,
			},
		]
		const { host } = restoreHost({ record, mint: access })
		const run = await createArenaReceiptRestore(host).restoreMove({ ...move, template: template() })
		expect(run.kind).toBe('skipped')
		if (run.kind === 'skipped') expect(run.refusal).toBe('arena.claim.already_claimed')
		expect(receives).toHaveLength(0)
	})

	test('a template locked to another key is refused as a foreign key', async () => {
		const { access } = fakeMintAccess()
		const { host } = restoreHost({ record: [], mint: access, walletP2pk: W_PUB })
		const run = await createArenaReceiptRestore(host).restoreMove({ ...move, template: template({ secret: p2pkSecretFor(OTHER_PUB) }) })
		expect(run.kind).toBe('skipped')
		if (run.kind === 'skipped') expect(run.refusal).toBe(ARENA_CLAIM_REFUSAL_FOREIGN_KEY)
	})

	test('a template naming another keyset is refused', async () => {
		const { access } = fakeMintAccess()
		const { host } = restoreHost({ record: [], mint: access, expectedKeysetId: KEYSET })
		const run = await createArenaReceiptRestore(host).restoreMove({ ...move, template: template({ id: OTHER_KEYSET }) })
		expect(run.kind).toBe('skipped')
		if (run.kind === 'skipped') expect(run.refusal).toBe(ARENA_CLAIM_REFUSAL_KEYSET_MISMATCH)
	})

	test('a wrong pinned mint is refused as restore.wrong_mint', async () => {
		const { access } = fakeMintAccess()
		const { host } = restoreHost({ record: [], mint: access, expectedMintUrl: 'https://mint.example.it' })
		const run = await createArenaReceiptRestore(host).restoreMove({ ...move, template: template() })
		expect(run.kind).toBe('skipped')
		if (run.kind === 'skipped') expect(run.refusal).toBe(RESTORE_REFUSAL_WRONG_MINT)
	})

	test('an unavailable wallet key is skipped, not attempted', async () => {
		const { access } = fakeMintAccess()
		const { host } = restoreHost({ record: [], mint: access, privkey: null })
		const run = await createArenaReceiptRestore(host).restoreMove({ ...move, template: template() })
		expect(run.kind).toBe('skipped')
		if (run.kind === 'skipped') expect(run.refusal).toBe(ARENA_RESTORE_REFUSAL_WALLET_UNAVAILABLE)
	})
})

// ==========================================================================
// The shared record — restore then a late receipt
// ==========================================================================

describe('restore then a late receipt', () => {
	test('the same record blocks a receipt claim after a restore', async () => {
		const { access } = fakeMintAccess()
		// 1. A restore runs and records the move in the shared record.
		const restored = restoreHost({ record: [], mint: access })
		const run = await createArenaReceiptRestore(restored.host).restoreMove({ ...move, template: template() })
		expect(run.kind).toBe('claimed-by-restore')
		const sharedRecord = restored.getRecord()
		expect(sharedRecord).toHaveLength(1)

		// 2. A late receipt for the same move is planned against the same record.
		const receiptHost: ArenaReceiptClaimsHost = {
			getWallet: () => fakeWallet(),
			isWalletReady: () => true,
			mint: access,
			getWalletP2pk: () => W_PUB,
			getWalletPrivkey: () => W_PRIV,
			getExpectedMintUrl: () => MINT_URL,
			getWalletMints: () => [MINT_URL],
			getExpectedKeysetId: () => null,
			getClaimRecord: () => sharedRecord,
			setClaimRecord: () => {},
			refresh: async () => {},
		}
		const parsedReceipt: ParsedArenaReceipt = {
			eventId: 'e'.repeat(64),
			signerPubkey: 's'.repeat(64),
			kind: 1444,
			auctionId: move.auctionId,
			bidId: move.bidId,
			outcome: 'settle',
			height: 5,
			blockHash: 'a'.repeat(64),
			settledAt: 1,
			paramsVersion: null,
			outputs: [{ recipient: W_PUB, amount: 96, id: KEYSET, secret: SECRET, C: '02' + 'ff'.repeat(32), dleq: null }],
			total: 96,
			outputsWithoutAmount: 0,
		}
		const receiptRun = await createArenaReceiptClaims(receiptHost).claimReceipts([parsedReceipt])
		expect(receiptRun.claimed).toHaveLength(0)
		expect(receiptRun.refusals.some((refusal) => refusal.refusal === 'arena.claim.already_claimed')).toBe(true)
	})
})

// ==========================================================================
// Selection
// ==========================================================================

describe('selectArenaRestoreEntries', () => {
	test('selects this key’s output and refuses a foreign one', () => {
		const selection = selectArenaRestoreEntries(
			{ ...template(), outputs: [output(), output({ secret: p2pkSecretFor(OTHER_PUB) })] },
			{ bidId: 'b'.repeat(64), outcome: 'settle', walletP2pk: W_PUB },
		)
		expect(selection.entries).toHaveLength(1)
		expect(selection.entries[0].B_).toBe(B_POINT.toHex(true))
		expect(selection.refusals.map((refusal) => refusal.refusal)).toEqual([ARENA_CLAIM_REFUSAL_FOREIGN_KEY])
	})

	test('a malformed opening is refused', () => {
		const selection = selectArenaRestoreEntries(
			{ ...template(), outputs: [output({ r: 'not-hex' })] },
			{ bidId: 'b'.repeat(64), outcome: 'settle', walletP2pk: W_PUB },
		)
		expect(selection.entries).toHaveLength(0)
	})
})

// ---------- helpers --------------------------------------------------------

function p2pkSecretFor(data: string, nonce = 'a'.repeat(64)): string {
	return JSON.stringify(['P2PK', { nonce, data, tags: [['sigflag', 'SIG_INPUTS']] }])
}
