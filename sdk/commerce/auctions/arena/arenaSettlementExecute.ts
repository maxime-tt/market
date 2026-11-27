/**
 * `arenaSettlementExecute.ts` — executing the committed `SIG_ALL` swap from the
 * wallet (`HANDOVER-2026-11-23-settlement-facilitator.md` §3.3, contract §4).
 *
 * Once a kind-1451 committee signature exists, the facilitator is purely
 * optional: the recipient's wallet can build the same `POST /v1/swap` body from
 * **public facts** — the committed escrow proofs and outcome template, the
 * bidder's pre-signed signature (committed with the bid), and the committee
 * signature (published) — POST it through the wallet's mint access, unblind the
 * results with the template's public `r`, and publish the kind-1452 carrier so
 * the chain records the settlement regardless of who carried it.
 *
 * ## The swap body (contract §4)
 *
 * All inputs share one escrow condition; the **witness is on `inputs[0]` only**
 * (`{"signatures":["<bidder>","<committee>"]}`), every other input carries none.
 * Inputs are the committed escrow proofs in committed order; outputs are the
 * committed template's `(amount, B_)` in template order. Both signatures are
 * BIP-340 over `arenaSigAllDigest(inputs, outputs)`.
 *
 * ## No arena-specific crypto
 *
 * `B_` recomputation, DLEQ verification, unblinding and NUT-07 live in the wallet
 * layer (`sdk/commerce/payments/wallet/restore.ts`) and the funding module
 * (`arenaOutputBPoint`). This module is a request builder, an order, and the
 * carrier envelope.
 */

import { Amount, getEncodedToken, pointFromHex, schnorrVerifyDigest, verifyDLEQProof } from '@cashu/cashu-ts'
import type { Proof, SerializedBlindedMessage, SerializedBlindedSignature } from '@cashu/cashu-ts'
import { hexToBytes } from '@noble/hashes/utils.js'
import { getAuctionP2pkLockPubkeyFromSecret, auctionP2pkPubkeysMatch } from '@sdk/commerce/auctions/auctionP2pk'
import { ARENA_SETTLEMENT_CARRIER_KIND, ARENA_SETTLEMENT_CARRIER_SCHEMA } from '@sdk/commerce/auctions/constants'
import {
	checkProofStates,
	fetchKeysetKeys,
	unblindRestored,
	type RestoreOutput,
	type RestoreSignature,
} from '@sdk/commerce/payments/wallet/restore'
import { receiveTokenWithPrivkey, type AuctionFundsMintAccess, type AuctionFundsWallet } from '@sdk/commerce/payments/wallet/auctionFunds'
import {
	arenaOutputBPoint,
	arenaSigAllDigest,
	validateArenaEscrowLock,
	type ArenaEscrowProof,
	type ArenaOutcomeTemplate,
} from './arenaBidFunding'
import type { ArenaSettlementProof } from './arenaSettlementCarrierRead'

// =========================================================================
// Named refusals
// =========================================================================

export const ARENA_EXECUTE_REFUSAL_BAD_INPUT = 'execute.bad_input' as const
export const ARENA_EXECUTE_REFUSAL_MINT_UNREACHABLE = 'execute.mint_unreachable' as const
export const ARENA_EXECUTE_REFUSAL_ESCROW_SPENT = 'execute.escrow_spent' as const
/** The swap cannot finish before the escrow's `locktime`; acting is the one outcome the design avoids. */
export const ARENA_EXECUTE_REFUSAL_DEADLINE = 'execute.deadline' as const

export type ArenaSettlementExecuteRefusalName =
	| typeof ARENA_EXECUTE_REFUSAL_BAD_INPUT
	| typeof ARENA_EXECUTE_REFUSAL_MINT_UNREACHABLE
	| typeof ARENA_EXECUTE_REFUSAL_ESCROW_SPENT
	| typeof ARENA_EXECUTE_REFUSAL_DEADLINE

export class ArenaSettlementExecuteError extends Error {
	readonly refusal: ArenaSettlementExecuteRefusalName

	constructor(refusal: ArenaSettlementExecuteRefusalName, message: string) {
		super(message)
		this.name = 'ArenaSettlementExecuteError'
		this.refusal = refusal
	}
}

const refuse: (refusal: ArenaSettlementExecuteRefusalName, message: string) => never = (refusal, message) => {
	throw new ArenaSettlementExecuteError(refusal, message)
}

// =========================================================================
// The deadline rule (the facilitator's deployed values)
// =========================================================================

/**
 * The deployed facilitator's `clockToleranceSec` / `fallbackMarginSec` /
 * `estimatedSwapSeconds` (`facilitator.config.json`). The app courier runs the
 * same policy: a swap that cannot finish before `locktime` is declined, because
 * after `locktime` the bidder's refund branch is live too and starting late is
 * the one outcome the design must avoid when the funds were signed to the seller.
 */
export const ARENA_SETTLEMENT_CLOCK_TOLERANCE_SEC = 30
export const ARENA_SETTLEMENT_FALLBACK_MARGIN_SEC = 60
export const ARENA_SETTLEMENT_ESTIMATED_SWAP_SEC = 10

// =========================================================================
// The swap body
// =========================================================================

/** The exact `POST /v1/swap` body the committed template authorises. */
export interface ArenaSettlementSwapBody {
	inputs: Proof[]
	outputs: SerializedBlindedMessage[]
	/** `sha256(concat(inputs) + concat(outputs))` — what both signatures cover. */
	digest: string
}

const HEX128 = /^[0-9a-f]{128}$/

/**
 * Build the committed swap body from public facts. Throws `execute.bad_input`
 * when the escrow proof list or the template is unusable.
 */
export function buildArenaSettlementSwapBody(input: {
	escrow: readonly ArenaEscrowProof[]
	template: ArenaOutcomeTemplate
	/** The bidder's committed pre-signature. */
	bidderSignature: string
	/** The 1451 committee signature. */
	committeeSignature: string
}): ArenaSettlementSwapBody {
	if (input.escrow.length === 0) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the escrow has no proofs to swap')
	if (!HEX128.test(input.bidderSignature)) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the bidder signature is not 64-byte hex')
	if (!HEX128.test(input.committeeSignature)) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the committee signature is not 64-byte hex')
	if (input.template.outputs.length === 0) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the template has no outputs')

	const inputs: Proof[] = input.escrow.map((proof) => ({
		id: proof.id,
		amount: Amount.from(proof.amount),
		secret: proof.secret,
		C: proof.C,
	}))
	// The witness is on inputs[0] only (cashu/mint/conditions.py: in SIG_ALL the
	// mint uses only the first proof's witness).
	inputs[0] = { ...inputs[0], witness: JSON.stringify({ signatures: [input.bidderSignature, input.committeeSignature] }) }

	const outputs: SerializedBlindedMessage[] = input.template.outputs.map((output) => ({
		amount: Amount.from(output.amount),
		id: output.id,
		B_: arenaOutputBPoint(output),
	}))

	const digest = arenaSigAllDigest(
		inputs.map(({ secret, C }) => ({ secret, C })),
		outputs.map((output) => ({ amount: output.amount.toNumber(), B_: output.B_ })),
	)
	return { inputs, outputs, digest }
}

// =========================================================================
// Verification — the facilitator's plan checks, before any body is built
// =========================================================================

/** The x-only form of a secp256k1 key: drop a 02/03 compressed prefix when present. */
const xOnly = (pubkey: string): string => {
	const lower = pubkey.toLowerCase()
	return lower.length === 66 && (lower.startsWith('02') || lower.startsWith('03')) ? lower.slice(2) : lower
}

export interface ArenaSettlementCommitmentInput {
	escrow: readonly ArenaEscrowProof[]
	template: ArenaOutcomeTemplate
	/** The 64-byte FROST aggregate from the verified kind-1451. */
	committeeSignature: string
	/** The committed FROST group key (kind-1448 `terms.group_key`). */
	committeeGroupPubkey: string
	/** The effective time the deadline is judged at (unix seconds). */
	nowSec: number
	clockToleranceSec?: number
	estimatedSwapSeconds?: number
}

export interface ArenaSettlementCommitment {
	/** The recomputed layout-B digest both signatures cover. */
	digest: string
	/** The escrow's own locktime, from the shared canonical P2PK condition. */
	locktime: number
	/** The bidder's wallet spend key, from the escrow lock's `data`. */
	bidderWallet: string
}

/**
 * Verify a committed template + its kind-1451 aggregate **the way the
 * facilitator does**, before building a swap body:
 *
 *  1. the escrow lock is the one 2-of-2 `SIG_ALL` shape locked to the committed
 *     committee group key, `refund` the bidder, and every proof shares it;
 *  2. the template's digest recomputes byte-for-byte from the escrow inputs and
 *     the template outputs' `B_`;
 *  3. the bidder's pre-signature verifies over that digest against the lock's
 *     `data` key, and the committee aggregate against the committed group key;
 *  4. the swap can still finish before `locktime` (tolerance + estimated swap).
 *
 * Throws {@link ArenaSettlementExecuteError}; never improvises an output.
 */
export function verifyArenaSettlementCommitment(input: ArenaSettlementCommitmentInput): ArenaSettlementCommitment {
	if (input.escrow.length === 0) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the escrow has no proofs to swap')
	if (input.template.outputs.length === 0) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the template has no outputs')
	if (input.template.inputs.length !== input.escrow.length) {
		refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the template inputs and the committed escrow differ in count')
	}
	if (!/^[0-9a-f]{128}$/.test(input.template.bidder_signature)) {
		refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the bidder signature is not 64-byte hex')
	}
	if (!/^[0-9a-f]{128}$/.test(input.committeeSignature)) {
		refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the committee signature is not 64-byte hex')
	}

	// Every template input must be the same committed escrow proof, in order.
	for (let index = 0; index < input.escrow.length; index += 1) {
		const proof = input.escrow[index]
		const funded = input.template.inputs[index]
		if (proof.secret !== funded.secret || proof.C !== funded.C || proof.amount !== funded.amount || proof.id !== funded.id) {
			refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, `template input ${index} is not the committed escrow proof`)
		}
	}

	let bidderWallet: string
	try {
		bidderWallet = getAuctionP2pkLockPubkeyFromSecret(input.escrow[0].secret)
	} catch {
		refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the escrow secret is not a readable P2PK condition')
	}

	// The facilitator's `checkEscrowLock`: exactly 2 signatures, SIG_ALL, the
	// committee group key in `pubkeys`, the bidder in `data` and `refund`, and one
	// identical canonical condition across every proof.
	let locktime: number
	try {
		locktime = validateArenaEscrowLock(input.escrow, {
			bidderWallet,
			committeeKey: input.committeeGroupPubkey,
			minLocktime: 0,
		})
	} catch (error) {
		refuse(
			ARENA_EXECUTE_REFUSAL_BAD_INPUT,
			`the escrow lock is not the committed 2-of-2 SIG_ALL shape: ${error instanceof Error ? error.message : String(error)}`,
		)
	}

	let digest: string
	try {
		digest = arenaSigAllDigest(
			input.escrow.map((proof) => ({ secret: proof.secret, C: proof.C })),
			input.template.outputs.map((output) => ({ amount: output.amount, B_: arenaOutputBPoint(output) })),
		)
	} catch (error) {
		refuse(
			ARENA_EXECUTE_REFUSAL_BAD_INPUT,
			`the template outputs are not recomputable: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	if (digest !== input.template.digest) {
		refuse(
			ARENA_EXECUTE_REFUSAL_BAD_INPUT,
			`the template digest ${input.template.digest} does not recompute from its committed inputs and outputs (${digest})`,
		)
	}

	let bidderValid = false
	try {
		bidderValid = schnorrVerifyDigest(input.template.bidder_signature, digest, bidderWallet)
	} catch {
		bidderValid = false
	}
	if (!bidderValid) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the bidder signature does not verify over the recomputed digest')

	let committeeValid = false
	try {
		committeeValid = schnorrVerifyDigest(input.committeeSignature, digest, xOnly(input.committeeGroupPubkey))
	} catch {
		committeeValid = false
	}
	if (!committeeValid) {
		refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the committee aggregate does not verify over the recomputed digest against the group key')
	}

	const toleranceSec = input.clockToleranceSec ?? ARENA_SETTLEMENT_CLOCK_TOLERANCE_SEC
	const swapSec = input.estimatedSwapSeconds ?? ARENA_SETTLEMENT_ESTIMATED_SWAP_SEC
	const remaining = locktime - input.nowSec
	if (remaining <= toleranceSec + swapSec) {
		refuse(
			ARENA_EXECUTE_REFUSAL_DEADLINE,
			`deadline: ${remaining}s before locktime ${locktime}, tolerance ${toleranceSec}s + swap ${swapSec}s`,
		)
	}

	return { digest, locktime, bidderWallet }
}

// =========================================================================
// The carrier envelope (contract §3)
// =========================================================================

export interface ArenaSettlementCarrierDraft {
	kind: number
	created_at: number
	tags: string[][]
	content: string
}

/**
 * The kind-1452 carrier for an executed settlement: the unblinded swap results
 * and the committee signature, exactly the `settleTx` payload (contract §3).
 */
export function buildArenaSettlementCarrierDraft(input: {
	bid: string
	outcome: 'settle' | 'refund'
	proofs: readonly ArenaSettlementProof[]
	signature: string
	/** The courier's pubkey (any key), for the `p` tag. */
	courierPubkey: string
	createdAt: number
}): ArenaSettlementCarrierDraft {
	const content = {
		schema: ARENA_SETTLEMENT_CARRIER_SCHEMA,
		bid: input.bid.toLowerCase(),
		outcome: input.outcome,
		proofs: input.proofs,
		sig: input.signature,
	}
	return {
		kind: ARENA_SETTLEMENT_CARRIER_KIND,
		created_at: input.createdAt,
		tags: [
			['bid', input.bid.toLowerCase()],
			['outcome', input.outcome],
			['p', input.courierPubkey],
		],
		content: JSON.stringify(content),
	}
}

// =========================================================================
// The executor
// =========================================================================

export interface ArenaSettlementExecuteHost {
	mint: AuctionFundsMintAccess
	getWallet(): AuctionFundsWallet | null
	isWalletReady(): boolean
	getWalletP2pk(): string | null
	getWalletPrivkey(pubkey: string): string | null
	getExpectedMintUrl(): string | null
	getWalletMints(): string[]
	getExpectedKeysetId(): string | null
	/**
	 * The committed FROST group key from the chain's params (kind 1448). Required
	 * to verify the escrow lock and the committee aggregate before swapping.
	 */
	getCommitteeGroupKey?(): string | null
	/**
	 * The chain's committed time from the latest anchored kind-1447 (unix
	 * seconds), when the host observed one. The deadline is judged against it;
	 * with none, the local wall clock minus the fallback margin.
	 */
	getChainTimeSec?(): number | null
	/** The key that carries the 1452 event (any key; defaults to the wallet key). */
	getCourierPubkey?(): string | null
	/** Publish the signed carrier, when the host has a relay/signer. */
	publishCarrier?(draft: ArenaSettlementCarrierDraft): Promise<void>
	/** The clock for the carrier's `created_at`: unix **seconds**, like every event. */
	now?(): number
}

export interface ArenaSettlementExecution {
	/** The settlement proofs the swap produced, in template order. */
	proofs: ArenaSettlementProof[]
	/** The proofs deposited into this wallet (its own P2PK-locked outputs). */
	received: number
	/**
	 * Those same proofs, in receipt shape. The amount actually deposited is
	 * `walletProofs`, which is NOT `proofs` when the escrow pays more than one
	 * recipient (a V4V split) — a claim must record only what this wallet received.
	 */
	walletProofs: ArenaSettlementProof[]
	/** The carrier draft (and whether it was published by the host). */
	carrier: ArenaSettlementCarrierDraft
	published: boolean
}

/** The mint to execute against: the chain's, else the only one the wallet holds. */
function resolveExecuteMint(host: ArenaSettlementExecuteHost): string | null {
	const expected = host.getExpectedMintUrl()
	if (expected !== null && expected !== '') return expected
	const mints = host.getWalletMints()
	return mints.length > 0 ? mints[0] : null
}

/** One settlement proof as a receipt-shaped `settleTx.Proofs` element. */
function toSettlementProof(proof: Proof, dleq: RestoreSignature['dleq'] | undefined): ArenaSettlementProof {
	return {
		id: proof.id,
		amount: proof.amount.toNumber(),
		secret: proof.secret,
		C: proof.C,
		dleq: dleq === undefined ? null : { e: dleq.e, s: dleq.s, r: dleq.r ?? '00'.repeat(32) },
	}
}

/**
 * Execute the committed swap and publish its carrier.
 *
 * Order: NUT-07 the escrow (refuse `execute.escrow_spent` if the money already
 * moved) → build the body → POST the swap → unblind with the template's `r` →
 * receive this wallet's own outputs → build and publish the 1452 carrier.
 */
export async function executeArenaSettlement(
	host: ArenaSettlementExecuteHost,
	input: {
		bid: string
		outcome: 'settle' | 'refund'
		escrow: readonly ArenaEscrowProof[]
		template: ArenaOutcomeTemplate
		committeeSignature: string
	},
): Promise<ArenaSettlementExecution> {
	const mintUrl = resolveExecuteMint(host)
	if (mintUrl === null) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'the app holds no mint to execute the swap against')

	// Verify the committed template and its committee aggregate before a body is
	// built — the same checks the facilitator's `planSwap` makes, so the app is
	// never a weaker courier than the always-on one.
	const groupKey = host.getCommitteeGroupKey?.() ?? null
	if (groupKey === null || groupKey === '') {
		refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, 'no committed FROST group key to verify the escrow lock and committee signature against')
	}
	const chainTime = host.getChainTimeSec?.() ?? null
	const wallNow = Math.floor((host.now?.() ?? Date.now()) / 1000)
	// Chain time is the facilitator's clock; a reading older than the arena clock's
	// own staleness bound is not "now", so fall back to wall clock minus the margin.
	const chainTimeFresh = chainTime !== null && Math.abs(wallNow - chainTime) <= 900
	const nowSec = chainTimeFresh ? chainTime : wallNow - ARENA_SETTLEMENT_FALLBACK_MARGIN_SEC
	verifyArenaSettlementCommitment({
		escrow: input.escrow,
		template: input.template,
		committeeSignature: input.committeeSignature,
		committeeGroupPubkey: groupKey,
		nowSec,
	})

	const body = buildArenaSettlementSwapBody({
		escrow: input.escrow,
		template: input.template,
		bidderSignature: input.template.bidder_signature,
		committeeSignature: input.committeeSignature,
	})

	// NUT-07 before any money moves: an escrow proof the mint already reports
	// spent means the swap already happened (by a facilitator or another device).
	const escrowStates = await checkProofStates({
		mint: host.mint,
		mintUrl,
		expectedMintUrl: host.getExpectedMintUrl(),
		proofs: input.escrow.map((proof) => ({ secret: proof.secret, id: proof.id })),
	})
	if (escrowStates.some((state) => state.state === 'SPENT' || state.state === 'PENDING')) {
		refuse(ARENA_EXECUTE_REFUSAL_ESCROW_SPENT, 'the mint reports the escrow already spent or pending')
	}

	let signatures: SerializedBlindedSignature[]
	try {
		const { cashuWallet } = await host.mint.cashuWalletForMint(mintUrl)
		const response = await cashuWallet.mint.swap({ inputs: body.inputs, outputs: body.outputs })
		signatures = response.signatures
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		// A spent input is the race the design allows: the facilitator (or another
		// device) executed the same committed swap first. Money did not move twice,
		// and the chain's receipt is still the claim source — name it, do not call
		// it a mint failure.
		if (/already spent|token already spent|proofs? (?:are )?already spent/i.test(message)) {
			refuse(ARENA_EXECUTE_REFUSAL_ESCROW_SPENT, `the mint reports the escrow already spent: ${message}`)
		}
		refuse(ARENA_EXECUTE_REFUSAL_MINT_UNREACHABLE, `the swap at ${mintUrl} failed: ${message}`)
	}

	// Pair every returned signature with its template output by (amount, id) — the
	// mint may return fewer than requested, and never by position alone — and
	// DLEQ-verify each against the pinned keyset before unblinding.
	const templateOutputs = input.template.outputs
	const keysetId = templateOutputs[0].id
	const keys = await fetchKeysetKeys(host.mint, mintUrl, keysetId)
	const unused = new Set(templateOutputs.map((_, index) => index))
	const restoreOutputs: RestoreOutput[] = templateOutputs.map((output) => ({
		amount: output.amount,
		id: output.id,
		B_: arenaOutputBPoint(output),
		r: output.r,
		secret: output.secret,
	}))
	const restoreSignatures: RestoreSignature[] = []
	const dleqBySecret = new Map<string, { e: string; s: string; r?: string }>()
	for (const signature of signatures) {
		const amount = signature.amount.toNumber()
		const index = templateOutputs.findIndex(
			(output, candidate) => unused.has(candidate) && output.amount === amount && output.id === signature.id,
		)
		if (index < 0) continue
		unused.delete(index)
		const output = templateOutputs[index]
		const B_ = arenaOutputBPoint(output)
		const dleq = signature.dleq
		if (!dleq || !dleq.e || !dleq.s) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, `the mint returned no DLEQ for template output ${index}`)
		const keyHex = keys[String(amount)]
		if (typeof keyHex !== 'string') refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, `keyset ${keysetId} has no key for amount ${amount}`)
		let dleqValid = false
		try {
			dleqValid = verifyDLEQProof(
				{ e: hexToBytes(dleq.e), s: hexToBytes(dleq.s) },
				pointFromHex(B_),
				pointFromHex(signature.C_),
				pointFromHex(keyHex),
			)
		} catch {
			dleqValid = false
		}
		if (!dleqValid) refuse(ARENA_EXECUTE_REFUSAL_BAD_INPUT, `the mint signature for template output ${index} fails DLEQ verification`)
		restoreSignatures.push({
			amount,
			id: signature.id,
			B_,
			C_: signature.C_,
			dleq: { e: dleq.e, s: dleq.s, r: output.r },
		})
		// The committed blinding factor rides in the template, so the carrier's
		// `dleq.r` is the public `r`, never the mint's echo.
		dleqBySecret.set(output.secret, { e: dleq.e, s: dleq.s, r: output.r })
	}
	if (restoreSignatures.length === 0)
		refuse(ARENA_EXECUTE_REFUSAL_MINT_UNREACHABLE, 'the mint returned no usable signatures for the committed template')

	const proofs = unblindRestored(restoreOutputs, restoreSignatures, keys)
	const settlementProofs = proofs.map((proof) => toSettlementProof(proof, dleqBySecret.get(proof.secret)))

	// Receive this wallet's own outputs through the existing P2PK money path.
	let received = 0
	let walletProofs: ArenaSettlementProof[] = []
	const wallet = host.getWallet()
	const walletP2pk = host.getWalletP2pk()
	const privkey = walletP2pk ? host.getWalletPrivkey(walletP2pk) : null
	if (wallet && host.isWalletReady() && walletP2pk && privkey) {
		const mine = proofs.filter((proof) => {
			try {
				return auctionP2pkPubkeysMatch(getAuctionP2pkLockPubkeyFromSecret(proof.secret), walletP2pk)
			} catch {
				return false
			}
		})
		if (mine.length > 0) {
			await receiveTokenWithPrivkey({ wallet, mint: host.mint, token: getEncodedToken({ mint: mintUrl, proofs: mine }), privkey, mintUrl })
			received = mine.reduce((sum, proof) => sum + proof.amount.toNumber(), 0)
			walletProofs = mine.map((proof) => toSettlementProof(proof, dleqBySecret.get(proof.secret)))
		}
	}

	const courierPubkey = host.getCourierPubkey?.() ?? walletP2pk ?? ''
	const carrier = buildArenaSettlementCarrierDraft({
		bid: input.bid,
		outcome: input.outcome,
		proofs: settlementProofs,
		signature: input.committeeSignature,
		courierPubkey,
		createdAt: host.now?.() ?? Date.now(),
	})
	let published = false
	if (host.publishCarrier) {
		await host.publishCarrier(carrier)
		published = true
	}

	return { proofs: settlementProofs, received, walletProofs, carrier, published }
}
