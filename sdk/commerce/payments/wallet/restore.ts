/**
 * `sdk/commerce/payments/wallet/restore.ts` — the wallet-layer **NUT-09 restore**
 * and **NUT-07 proof-state** capability, added once, generically.
 *
 * ## Why this exists
 *
 * A recipient who never saw a settlement receipt is not stranded: the mint that
 * signed the committed output still holds its blind signature, and NUT-09
 * `POST /v1/restore` will hand it back given the purple-committed `B_`. The
 * seller never had the wallet's `OutputData`, though — the bidder built the
 * templates — so `cashu-ts`'s `restoreAll` (which only walks the wallet's own
 * stored `OutputData`) cannot see them. This module therefore builds the
 * `PostRestorePayload` itself from the supplied `B_` list and calls the
 * low-level `cashuWallet.mint.restore(...)`, as the settlement-facilitator
 * handover §3.1 and its Q7 ruling require.
 *
 * ## What it guarantees
 *
 * Every returned blinded signature is **DLEQ-verified against the pinned keyset
 * before it leaves this module** (NUT-12). An unverifiable `C_` is refused
 * (`restore.dleq_invalid`), never passed on. The mint may return fewer
 * signatures than requested — they are matched to the requested outputs by the
 * mint's own `outputs` echo, never assumed positional.
 *
 * Unblinding (`unblindRestored`) is wallet-side multiplicative-free additive
 * unblinding `C = C_ − r·K` via `cashu-ts`'s `unblindSignature`, with the public
 * blinding factor `r` the committed template already carries.
 *
 * `checkProofStates` is NUT-07: the client-side "is this proof already spent?"
 * check (and, when the mint returns it, the spending witness). It is always
 * allowed client-side (handover §3.4); it is never called from a validator's
 * bid-validation or signing path.
 *
 * Refusal names, in the existing style (handover §3.1):
 * `restore.mint_unreachable`, `restore.nothing_signed`, `restore.dleq_invalid`,
 * `restore.keyset_mismatch`, `restore.wrong_mint`.
 */

import {
	Amount,
	pointFromHex,
	unblindSignature,
	verifyDLEQProof,
	type Keys,
	type Proof,
	type ProofLike,
	type ProofState,
	type SerializedBlindedMessage,
	type Wallet,
} from '@cashu/cashu-ts'
import { hexToBytes } from '@noble/hashes/utils.js'
import type { AuctionFundsMintAccess } from './auctionFunds'

// =========================================================================
// Named refusals — names, not sentences
// =========================================================================

/** The mint could not be reached, or answered with a transport failure. */
export const RESTORE_REFUSAL_MINT_UNREACHABLE = 'restore.mint_unreachable' as const
/** The mint answered but signed none of the requested outputs. */
export const RESTORE_REFUSAL_NOTHING_SIGNED = 'restore.nothing_signed' as const
/** A returned `C_`'s NUT-12 DLEQ does not verify against the pinned keyset. */
export const RESTORE_REFUSAL_DLEQ_INVALID = 'restore.dleq_invalid' as const
/** A request or response names a keyset other than the pinned one (or lacks its key). */
export const RESTORE_REFUSAL_KEYSET_MISMATCH = 'restore.keyset_mismatch' as const
/** The mint being asked is not the mint the caller pinned. */
export const RESTORE_REFUSAL_WRONG_MINT = 'restore.wrong_mint' as const

export type WalletRestoreRefusalName =
	| typeof RESTORE_REFUSAL_MINT_UNREACHABLE
	| typeof RESTORE_REFUSAL_NOTHING_SIGNED
	| typeof RESTORE_REFUSAL_DLEQ_INVALID
	| typeof RESTORE_REFUSAL_KEYSET_MISMATCH
	| typeof RESTORE_REFUSAL_WRONG_MINT

/** The one error type every refusal is raised as, carrying its stable name. */
export class WalletRestoreError extends Error {
	readonly refusal: WalletRestoreRefusalName

	constructor(refusal: WalletRestoreRefusalName, message: string) {
		super(message)
		this.name = 'WalletRestoreError'
		this.refusal = refusal
	}
}

const refuse: (refusal: WalletRestoreRefusalName, message: string) => never = (refusal, message) => {
	throw new WalletRestoreError(refusal, message)
}

// =========================================================================
// Shapes
// =========================================================================

/**
 * One output to restore, exactly as a committed outcome template carries it:
 * the amount, the keyset, the blinded point `B_`, and — for unblinding — the
 * public blinding factor `r` and the proof secret.
 */
export interface RestoreOutput {
	/** A single mint denomination. */
	amount: number
	/** The pinned keyset id. */
	id: string
	/** The blinded message point, compressed hex. */
	B_: string
	/** The public blinding factor, 32-byte lowercase hex. Needed to unblind. */
	r?: string
	/** The proof secret, carried through to the resulting {@link Proof}. */
	secret?: string
}

/** One blinded signature the mint returned for a requested output, DLEQ-verified. */
export interface RestoreSignature {
	/** The requested output's amount. */
	amount: number
	/** The pinned keyset id (requested and echoed ids agree). */
	id: string
	/** The requested `B_` the mint signed (echoed by the mint). */
	B_: string
	/** The mint's blinded signature point `C_`, compressed hex. */
	C_: string
	/** The NUT-12 DLEQ proof the mint returned, hex. */
	dleq: { e: string; s: string; r?: string }
}

export interface RestoreBlindSignaturesInput {
	/** The mint/keyset access — `cashuWalletForMint` answers the `cashu-ts` wallet. */
	mint: AuctionFundsMintAccess
	/** The mint URL to restore against. */
	mintUrl: string
	/** The mint the caller pinned; a different `mintUrl` is `restore.wrong_mint`. */
	expectedMintUrl?: string | null
	/** The pinned keyset every output and returned signature must name. */
	keysetId: string
	/**
	 * The pinned keyset's keys `{ "<amount>": "<pubkey>" }`, for the DLEQ check.
	 * When omitted, {@link fetchKeysetKeys} reads the pinned keyset from the mint.
	 */
	keys?: Keys
	/** The outputs to restore, largest first as the template built them. */
	outputs: readonly RestoreOutput[]
}

export interface CheckProofStatesInput {
	mint: AuctionFundsMintAccess
	mintUrl: string
	/** The mint the caller pinned; a different `mintUrl` is `restore.wrong_mint`. */
	expectedMintUrl?: string | null
	/** The proofs to check: each needs at least its `secret` and keyset `id`. */
	proofs: ReadonlyArray<Pick<ProofLike, 'secret' | 'id'>>
}

// =========================================================================
// Internals
// =========================================================================

function requireExpectedMint(mintUrl: string, expectedMintUrl: string | null | undefined): void {
	if (expectedMintUrl == null || expectedMintUrl === '') return
	const trim = (url: string): string => url.trim().replace(/\/+$/, '')
	if (trim(mintUrl) !== trim(expectedMintUrl)) {
		refuse(RESTORE_REFUSAL_WRONG_MINT, `mint ${mintUrl} is not the pinned mint ${expectedMintUrl}`)
	}
}

/** The amount key the pinned keyset uses, or a refusal when it has no such denomination. */
function keysetKeyFor(keys: Keys, amount: number, keysetId: string): ReturnType<typeof pointFromHex> {
	const hex = keys[String(amount)]
	if (typeof hex !== 'string' || hex.length === 0) {
		refuse(RESTORE_REFUSAL_KEYSET_MISMATCH, `keyset ${keysetId} has no key for amount ${amount}`)
	}
	try {
		return pointFromHex(hex)
	} catch {
		refuse(RESTORE_REFUSAL_KEYSET_MISMATCH, `keyset ${keysetId} key for ${amount} is not a curve point`)
	}
}

/** A DLEQ proof from wire hex, or `null` when any part is missing/unreadable. */
function parseDleq(dleq: unknown): { e: string; s: string; r?: string } | null {
	if (typeof dleq !== 'object' || dleq === null || Array.isArray(dleq)) return null
	const record = dleq as Record<string, unknown>
	if (typeof record.e !== 'string' || record.e.length === 0) return null
	if (typeof record.s !== 'string' || record.s.length === 0) return null
	return { e: record.e, s: record.s, ...(typeof record.r === 'string' && record.r.length > 0 ? { r: record.r } : {}) }
}

/**
 * Read one keyset's public keys from the mint (NUT-01). Returns the pinned
 * keyset's `{ "<amount>": "<pubkey>" }`, or refuses `restore.keyset_mismatch`
 * when the mint does not advertise the keyset the caller pinned.
 */
export async function fetchKeysetKeys(mint: AuctionFundsMintAccess, mintUrl: string, keysetId: string): Promise<Keys> {
	let response: { keysets?: { id: string; keys?: Keys }[] }
	try {
		const { cashuWallet } = await mint.cashuWalletForMint(mintUrl)
		response = await cashuWallet.mint.getKeys(keysetId)
	} catch (error) {
		refuse(
			RESTORE_REFUSAL_MINT_UNREACHABLE,
			`reading keyset ${keysetId} from ${mintUrl} failed: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const keyset = (response.keysets ?? []).find((candidate) => candidate.id === keysetId)
	if (keyset === undefined || keyset.keys === undefined) {
		refuse(RESTORE_REFUSAL_KEYSET_MISMATCH, `the mint ${mintUrl} does not advertise the pinned keyset ${keysetId}`)
	}
	return keyset.keys
}

// =========================================================================
// NUT-09 restore
// =========================================================================

/**
 * Restore blind signatures for the supplied outputs (NUT-09), verifying each
 * returned `C_`'s DLEQ against the pinned keyset before returning it.
 *
 * The `PostRestorePayload` is built here from the `B_` list — `restoreAll` is
 * deliberately never used (it only walks the wallet's own `OutputData`, which
 * the seller never had). The mint may return fewer signatures than requested;
 * they are paired with the requested outputs through the mint's echoed
 * `outputs` array, never by position alone.
 */
export async function restoreBlindSignatures(input: RestoreBlindSignaturesInput): Promise<RestoreSignature[]> {
	requireExpectedMint(input.mintUrl, input.expectedMintUrl)
	if (input.outputs.length === 0) refuse(RESTORE_REFUSAL_NOTHING_SIGNED, 'no outputs were supplied to restore')

	for (const output of input.outputs) {
		if (output.id !== input.keysetId) {
			refuse(RESTORE_REFUSAL_KEYSET_MISMATCH, `output names keyset ${output.id}, not the pinned ${input.keysetId}`)
		}
	}

	const payload = {
		outputs: input.outputs.map<SerializedBlindedMessage>((output) => ({
			amount: Amount.from(output.amount),
			id: output.id,
			B_: output.B_,
		})),
	}

	let response: { outputs?: SerializedBlindedMessage[]; signatures?: { amount?: unknown; id?: unknown; C_?: unknown; dleq?: unknown }[] }
	let cashuWallet: Wallet
	try {
		;({ cashuWallet } = await input.mint.cashuWalletForMint(input.mintUrl))
	} catch (error) {
		refuse(
			RESTORE_REFUSAL_MINT_UNREACHABLE,
			`mint ${input.mintUrl} is unreachable: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const keys = input.keys ?? (await fetchKeysetKeys(input.mint, input.mintUrl, input.keysetId))
	try {
		response = await cashuWallet.mint.restore(payload)
	} catch (error) {
		refuse(
			RESTORE_REFUSAL_MINT_UNREACHABLE,
			`restore against ${input.mintUrl} failed: ${error instanceof Error ? error.message : String(error)}`,
		)
	}

	const signatures = Array.isArray(response.signatures) ? response.signatures : []
	const echoedOutputs = Array.isArray(response.outputs) ? response.outputs : []
	if (signatures.length === 0)
		refuse(RESTORE_REFUSAL_NOTHING_SIGNED, `the mint signed none of the ${input.outputs.length} requested outputs`)
	// Every requested output must come back. A shorter response is a PARTIAL swap, and a
	// caller that recorded the full move from it would claim money the wallet never
	// received — and, because the claim is at-most-once, permanently block the rest from
	// a later restore.
	if (signatures.length !== input.outputs.length) {
		refuse(RESTORE_REFUSAL_NOTHING_SIGNED, `the mint signed ${signatures.length} of the ${input.outputs.length} requested outputs`)
	}
	// The mint echoes the messages it signed in the same order as the signatures.
	if (echoedOutputs.length !== signatures.length) {
		refuse(
			RESTORE_REFUSAL_NOTHING_SIGNED,
			`the mint returned ${signatures.length} signatures but ${echoedOutputs.length} outputs; the pairing is not provable`,
		)
	}

	const requestedByB = new Map<string, RestoreOutput>()
	for (const output of input.outputs) requestedByB.set(output.B_.toLowerCase(), output)

	const restored: RestoreSignature[] = []
	for (let index = 0; index < signatures.length; index += 1) {
		const signature = signatures[index]
		const echoed = echoedOutputs[index]
		if (typeof signature.id !== 'string' || signature.id !== input.keysetId || echoed.id !== input.keysetId) {
			refuse(RESTORE_REFUSAL_KEYSET_MISMATCH, `returned signature ${index} names keyset ${String(signature.id)}/${String(echoed.id)}`)
		}
		const requested = requestedByB.get(String(echoed.B_).toLowerCase())
		if (requested === undefined) {
			// The mint answered with a message we did not ask for; unverifiable against
			// our pinned set, so it is refused rather than guessed at.
			refuse(RESTORE_REFUSAL_KEYSET_MISMATCH, `returned signature ${index} answers an output that was not requested`)
		}
		if (typeof signature.C_ !== 'string' || signature.C_.length === 0) {
			refuse(RESTORE_REFUSAL_DLEQ_INVALID, `returned signature ${index} carries no C_ point`)
		}
		const dleq = parseDleq(signature.dleq)
		if (dleq === null) refuse(RESTORE_REFUSAL_DLEQ_INVALID, `returned signature ${index} carries no DLEQ proof`)

		let dleqValid = false
		try {
			const A = keysetKeyFor(keys, requested.amount, input.keysetId)
			dleqValid = verifyDLEQProof({ e: hexToBytes(dleq.e), s: hexToBytes(dleq.s) }, pointFromHex(echoed.B_), pointFromHex(signature.C_), A)
		} catch {
			dleqValid = false
		}
		if (!dleqValid) refuse(RESTORE_REFUSAL_DLEQ_INVALID, `returned signature ${index} fails DLEQ verification against the pinned keyset`)

		restored.push({ amount: requested.amount, id: requested.id, B_: echoed.B_, C_: signature.C_, dleq })
	}

	return restored
}

// =========================================================================
// Unblinding
// =========================================================================

/**
 * Unblind restored signatures into spendable proofs: `C = C_ − r·K`, with the
 * public blinding factor `r` and the pinned keyset's key `K` for each amount.
 *
 * A signature whose `B_` has no matching requested output, or whose output
 * carries no usable `r`, is refused — the module never invents an opening.
 */
export function unblindRestored(outputs: readonly RestoreOutput[], signatures: readonly RestoreSignature[], keys: Keys): Proof[] {
	const byB = new Map<string, RestoreOutput>()
	for (const output of outputs) byB.set(output.B_.toLowerCase(), output)

	return signatures.map((signature) => {
		const output = byB.get(signature.B_.toLowerCase())
		if (output === undefined) {
			refuse(RESTORE_REFUSAL_KEYSET_MISMATCH, `signature ${signature.B_} answers an output that is not in the request`)
		}
		if (typeof output.r !== 'string' || !/^[0-9a-f]{64}$/.test(output.r)) {
			refuse(RESTORE_REFUSAL_DLEQ_INVALID, `the requested output ${output.B_} carries no usable blinding factor r`)
		}
		if (typeof output.secret !== 'string' || output.secret.length === 0) {
			refuse(RESTORE_REFUSAL_DLEQ_INVALID, `the requested output ${output.B_} carries no secret`)
		}
		const A = keysetKeyFor(keys, output.amount, output.id)
		let C: ReturnType<typeof pointFromHex>
		try {
			C = unblindSignature(pointFromHex(signature.C_), BigInt(`0x${output.r}`), A)
		} catch (error) {
			refuse(RESTORE_REFUSAL_DLEQ_INVALID, `unblinding ${output.B_} failed: ${error instanceof Error ? error.message : String(error)}`)
		}
		return {
			id: output.id,
			amount: Amount.from(output.amount),
			secret: output.secret,
			C: C.toHex(true),
			dleq: { e: signature.dleq.e, s: signature.dleq.s, r: signature.dleq.r ?? output.r },
		}
	})
}

// =========================================================================
// NUT-07 proof-state check
// =========================================================================

/**
 * Check the mint's recorded state of the given proofs (NUT-07), client-side.
 *
 * The returned array is parallel to the input, as `checkProofsStates` promises;
 * `SPENT` means the money already moved (possibly by another device or a
 * stranger), and `state.witness` carries the spending witness when the mint
 * returns it. A transport failure is `restore.mint_unreachable`; a caller that
 * wants "unknown" rather than a refusal should catch that and treat it as an
 * unknown, never as "unspent".
 */
export async function checkProofStates(input: CheckProofStatesInput): Promise<ProofState[]> {
	requireExpectedMint(input.mintUrl, input.expectedMintUrl)
	if (input.proofs.length === 0) return []
	try {
		const { cashuWallet } = await input.mint.cashuWalletForMint(input.mintUrl)
		return await cashuWallet.checkProofsStates(input.proofs as Array<Pick<ProofLike, 'secret' | 'id'>>)
	} catch (error) {
		refuse(
			RESTORE_REFUSAL_MINT_UNREACHABLE,
			`NUT-07 check against ${input.mintUrl} failed: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
}
