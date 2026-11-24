/**
 * `restore.test.ts` — the wallet-layer NUT-09 restore / NUT-07 check, against
 * **real** crypto fixtures: a deterministic mint key signs a blinded point, its
 * DLEQ verifies, and the unblinded result is the mint's signature on the secret.
 * Every refusal name is reached by tampering with one fact.
 */
import { describe, expect, test } from 'bun:test'
import { Amount, createDLEQProof, getPubKeyFromPrivKey, hashToCurve, pointFromHex } from '@cashu/cashu-ts'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
	RESTORE_REFUSAL_DLEQ_INVALID,
	RESTORE_REFUSAL_KEYSET_MISMATCH,
	RESTORE_REFUSAL_MINT_UNREACHABLE,
	RESTORE_REFUSAL_NOTHING_SIGNED,
	RESTORE_REFUSAL_WRONG_MINT,
	WalletRestoreError,
	checkProofStates,
	restoreBlindSignatures,
	unblindRestored,
	type RestoreOutput,
	type RestoreSignature,
	type WalletRestoreRefusalName,
} from './restore'
import type { AuctionFundsMintAccess } from './auctionFunds'

// ---------- Deterministic mint key ----------------------------------------

const MINT_PRIV = new Uint8Array(32).fill(5)
const MINT_PUB = bytesToHex(getPubKeyFromPrivKey(MINT_PRIV))
const MINT_SCALAR = BigInt(`0x${bytesToHex(MINT_PRIV)}`)
const KEYSET = '00'.repeat(32)
const OTHER_KEYSET = '01'.repeat(32)
const MINT_URL = 'http://127.0.0.1:3338'
/** secp256k1's generator, compressed. */
const G = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'

const KEYS = { '2': MINT_PUB }

interface Fixture {
	output: RestoreOutput
	signature: RestoreSignature
	/** The unblinded `C = a·hash_to_curve(secret)`. */
	expectedC: string
}

function fixture(amount = 2, over: { r?: string; secret?: string } = {}): Fixture {
	const secret = over.secret ?? 'restore-secret'
	const r = BigInt(`0x${over.r ?? '11'.repeat(32)}`)
	const Y = hashToCurve(new TextEncoder().encode(secret))
	const B = Y.add(pointFromHex(G).multiply(r))
	const C_ = B.multiply(MINT_SCALAR)
	const dleq = createDLEQProof(B, MINT_PRIV)
	return {
		output: { amount, id: KEYSET, B_: B.toHex(true), r: over.r ?? '11'.repeat(32), secret },
		signature: {
			amount,
			id: KEYSET,
			B_: B.toHex(true),
			C_: C_.toHex(true),
			dleq: { e: bytesToHex(dleq.e), s: bytesToHex(dleq.s) },
		},
		expectedC: Y.multiply(MINT_SCALAR).toHex(true),
	}
}

function fakeMint(
	over: {
		signatures?: (fx: Fixture, payload: { outputs: { id: string; B_: string; amount: Amount }[] }) => unknown[]
		outputs?: (fx: Fixture, payload: { outputs: { id: string; B_: string; amount: Amount }[] }) => unknown[]
		keys?: Record<string, string>
		keysetId?: string
		states?: { Y: string; state: string; witness: string | null }[]
		throwOnWallet?: boolean
	} = {},
): AuctionFundsMintAccess {
	const fx = fixture()
	return {
		cashuWalletForMint: async () => {
			if (over.throwOnWallet) throw new Error('connection refused')
			return {
				cashuWallet: {
					mint: {
						restore: async (payload: { outputs: { id: string; B_: string; amount: Amount }[] }) => ({
							outputs: over.outputs ? over.outputs(fx, payload) : payload.outputs,
							signatures: over.signatures ? over.signatures(fx, payload) : [fx.signature],
						}),
						getKeys: async () => ({ keysets: [{ id: over.keysetId ?? KEYSET, keys: over.keys ?? KEYS }] }),
					},
					checkProofsStates: async () => over.states ?? [{ Y: 'y', state: 'UNSPENT', witness: null }],
				},
			}
		},
	} as unknown as AuctionFundsMintAccess
}

const refusalOf = async (run: () => Promise<unknown>): Promise<WalletRestoreRefusalName> => {
	try {
		await run()
	} catch (error) {
		if (error instanceof WalletRestoreError) return error.refusal
		throw error
	}
	throw new Error('expected a refusal, got a value')
}

// ==========================================================================
// restoreBlindSignatures
// ==========================================================================

describe('restoreBlindSignatures', () => {
	test('returns the DLEQ-verified signature for the requested output', async () => {
		const fx = fixture()
		const restored = await restoreBlindSignatures({
			mint: fakeMint(),
			mintUrl: MINT_URL,
			keysetId: KEYSET,
			keys: KEYS,
			outputs: [fx.output],
		})
		expect(restored).toHaveLength(1)
		expect(restored[0].C_).toBe(fx.signature.C_)
		expect(restored[0].B_).toBe(fx.output.B_)
	})

	test('the unblinded proof is the mint’s signature on the secret', async () => {
		const fx = fixture()
		const restored = await restoreBlindSignatures({
			mint: fakeMint(),
			mintUrl: MINT_URL,
			keysetId: KEYSET,
			keys: KEYS,
			outputs: [fx.output],
		})
		const proofs = unblindRestored([fx.output], restored, KEYS)
		expect(proofs).toHaveLength(1)
		expect(proofs[0].C).toBe(fx.expectedC)
		expect(proofs[0].secret).toBe('restore-secret')
	})

	test('a mint that signed nothing is restore.nothing_signed', async () => {
		const refusal = await refusalOf(async () =>
			restoreBlindSignatures({
				mint: fakeMint({ signatures: () => [] }),
				mintUrl: MINT_URL,
				keysetId: KEYSET,
				keys: KEYS,
				outputs: [fixture().output],
			}),
		)
		expect(refusal).toBe(RESTORE_REFUSAL_NOTHING_SIGNED)
	})

	test('a partial response — fewer signatures than requested outputs — is restore.nothing_signed', async () => {
		// Two outputs requested, one signed and echoed: a caller that recorded the full
		// move from this would claim money the wallet never received and, because the
		// claim is at-most-once, block the second output from a later restore forever.
		const fx = fixture()
		const refusal = await refusalOf(async () =>
			restoreBlindSignatures({
				// The mint signs and echoes ONE of the two requested outputs: the pairing is
				// self-consistent, so only the completeness guard can catch it.
				mint: fakeMint({ signatures: (f) => [f.signature], outputs: (_f, payload) => payload.outputs.slice(0, 1) }),
				mintUrl: MINT_URL,
				keysetId: KEYSET,
				keys: KEYS,
				outputs: [fx.output, fx.output],
			}),
		)
		expect(refusal).toBe(RESTORE_REFUSAL_NOTHING_SIGNED)
	})

	test('a bad DLEQ is restore.dleq_invalid', async () => {
		const refusal = await refusalOf(async () =>
			restoreBlindSignatures({
				mint: fakeMint({ signatures: (fx) => [{ ...fx.signature, C_: pointFromHex(G).toHex(true) }] }),
				mintUrl: MINT_URL,
				keysetId: KEYSET,
				keys: KEYS,
				outputs: [fixture().output],
			}),
		)
		expect(refusal).toBe(RESTORE_REFUSAL_DLEQ_INVALID)
	})

	test('a missing DLEQ is restore.dleq_invalid', async () => {
		const refusal = await refusalOf(async () =>
			restoreBlindSignatures({
				mint: fakeMint({ signatures: (fx) => [{ id: fx.signature.id, amount: Amount.from(2), C_: fx.signature.C_ }] }),
				mintUrl: MINT_URL,
				keysetId: KEYSET,
				keys: KEYS,
				outputs: [fixture().output],
			}),
		)
		expect(refusal).toBe(RESTORE_REFUSAL_DLEQ_INVALID)
	})

	test('a wrong mint is restore.wrong_mint', async () => {
		const refusal = await refusalOf(async () =>
			restoreBlindSignatures({
				mint: fakeMint(),
				mintUrl: MINT_URL,
				expectedMintUrl: 'https://mint.example.it',
				keysetId: KEYSET,
				keys: KEYS,
				outputs: [fixture().output],
			}),
		)
		expect(refusal).toBe(RESTORE_REFUSAL_WRONG_MINT)
	})

	test('an output naming another keyset is restore.keyset_mismatch', async () => {
		const fx = fixture()
		const refusal = await refusalOf(async () =>
			restoreBlindSignatures({
				mint: fakeMint(),
				mintUrl: MINT_URL,
				keysetId: KEYSET,
				keys: KEYS,
				outputs: [{ ...fx.output, id: OTHER_KEYSET }],
			}),
		)
		expect(refusal).toBe(RESTORE_REFUSAL_KEYSET_MISMATCH)
	})

	test('an unreachable mint is restore.mint_unreachable', async () => {
		const refusal = await refusalOf(async () =>
			restoreBlindSignatures({
				mint: fakeMint({ throwOnWallet: true }),
				mintUrl: MINT_URL,
				keysetId: KEYSET,
				keys: KEYS,
				outputs: [fixture().output],
			}),
		)
		expect(refusal).toBe(RESTORE_REFUSAL_MINT_UNREACHABLE)
	})
})

// ==========================================================================
// checkProofStates
// ==========================================================================

describe('checkProofStates', () => {
	test('returns the mint’s SPENT state so a caller can refuse before moving money', async () => {
		const states = await checkProofStates({
			mint: fakeMint({ states: [{ Y: 'y', state: 'SPENT', witness: 'w' }] }),
			mintUrl: MINT_URL,
			proofs: [{ secret: 's', id: KEYSET }],
		})
		expect(states[0].state).toBe('SPENT')
	})

	test('a transport failure is restore.mint_unreachable', async () => {
		const refusal = await refusalOf(async () =>
			checkProofStates({ mint: fakeMint({ throwOnWallet: true }), mintUrl: MINT_URL, proofs: [{ secret: 's', id: KEYSET }] }),
		)
		expect(refusal).toBe(RESTORE_REFUSAL_MINT_UNREACHABLE)
	})
})
