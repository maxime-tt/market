/**
 * `arenaReceiptRestore.ts` — the arena fallback caller: recover a committed
 * payout the mint signed but nobody published a receipt for, via **NUT-09
 * restore** (`HANDOVER-2026-11-23-settlement-facilitator.md` §3.2).
 *
 * ## When this is the path
 *
 * A winning leg whose escrow swap happened but whose receipt never landed leaves
 * the recipient with nothing to claim — the payout proof exists at the mint, but
 * only as the mint's blind signature. The bidder built the outcome template, so
 * the recipient's wallet holds no `OutputData`; `cashu-ts`'s `restoreAll` cannot
 * see it. This module recomputes each committed output's `B_ = arenaOutputBPoint
 * ({secret, r})` from the public template, calls the wallet layer's
 * `restoreBlindSignatures`, verifies each returned `C_` (DLEQ against the pinned
 * keyset), unblinds (`unblindRestored`), and hands the proofs to the existing
 * `receiveTokenWithPrivkey` — the same P2PK money path the receipt claim uses.
 *
 * ## It contains no cryptography and no mint plumbing of its own
 *
 * The template opening is already public (the 1441 carries it). The `B_`, the
 * DLEQ check, the unblinding, NUT-07 and the receive all live in the wallet
 * layer (`sdk/commerce/payments/wallet/restore.ts`, `auctionFunds.ts`). This
 * module is selection + order + the at-most-once record.
 *
 * ## Refusals happen before any money moves
 *
 * Not this key's output, a wrong keyset or mint, a missing/malformed template, a
 * leg that is not final, an output already spent (NUT-07), or a move already
 * recorded — all are refused (or skipped) before `receiveTokenWithPrivkey` is
 * reached. `restore-found-nothing` (the mint signed none of the `B_`) means the
 * swap did not happen and the committee signature is what is needed next.
 */

import { getEncodedToken } from '@cashu/cashu-ts'
import { getAuctionP2pkLockPubkeyFromSecret, auctionP2pkPubkeysMatch } from '@sdk/commerce/auctions/auctionP2pk'
import {
	checkProofStates,
	fetchKeysetKeys,
	RESTORE_REFUSAL_WRONG_MINT,
	restoreBlindSignatures,
	unblindRestored,
	WalletRestoreError,
	type RestoreOutput,
	type WalletRestoreRefusalName,
} from '@sdk/commerce/payments/wallet/restore'
import { receiveTokenWithPrivkey, type AuctionFundsMintAccess, type AuctionFundsWallet } from '@sdk/commerce/payments/wallet/auctionFunds'
import { arenaOutputBPoint, type ArenaOutcomeTemplate, type ArenaTemplateOutput } from './arenaBidFunding'
import {
	ARENA_CLAIM_REFUSAL_ALREADY_CLAIMED,
	ARENA_CLAIM_REFUSAL_FOREIGN_KEY,
	ARENA_CLAIM_REFUSAL_FOREIGN_MINT,
	ARENA_CLAIM_REFUSAL_KEYSET_MISMATCH,
	ARENA_CLAIM_REFUSAL_MALFORMED_P2PK,
	type ArenaReceiptClaimRecord,
	type ArenaReceiptClaimRecordedMove,
	type ArenaReceiptClaimRefusalName,
} from './arenaReceiptClaims'

// =========================================================================
// Named refusals — the claim names plus the restore layer's own
// =========================================================================

/** A proof the mint reports as already spent or pending: nothing to restore. */
export const ARENA_RESTORE_REFUSAL_SPENT = 'arena.claim.spent' as const
/** The leg is not a final settle/refund, so there is no committed template to restore. */
export const ARENA_RESTORE_REFUSAL_NOT_FINAL = 'arena.restore.not_final' as const
/** The wallet or its own spend key is not available yet. */
export const ARENA_RESTORE_REFUSAL_WALLET_UNAVAILABLE = 'arena.restore.wallet_unavailable' as const

export type ArenaRestoreRefusalName =
	| ArenaReceiptClaimRefusalName
	| WalletRestoreRefusalName
	| typeof ARENA_RESTORE_REFUSAL_SPENT
	| typeof ARENA_RESTORE_REFUSAL_NOT_FINAL
	| typeof ARENA_RESTORE_REFUSAL_WALLET_UNAVAILABLE

// =========================================================================
// Selection — the template's outputs that are this wallet's to restore
// =========================================================================

/** One committed template output proven restorable by this wallet key. */
export interface ArenaRestoreEntry {
	output: ArenaTemplateOutput
	amount: number
	keysetId: string
	/** The recomputed blinded point `B_ = arenaOutputBPoint({secret, r})`. */
	B_: string
	r: string
	secret: string
}

export interface ArenaRestoreRefusal {
	bidId: string
	outcome: string
	refusal: ArenaRestoreRefusalName
	detail: string
}

export interface ArenaRestoreSelection {
	entries: ArenaRestoreEntry[]
	refusals: ArenaRestoreRefusal[]
}

/**
 * Select the committed template outputs this wallet key may restore.
 *
 * An output locked to another key is refused (never attempted); a malformed
 * P2PK secret or an unrepresentable opening is refused; an output naming a
 * keyset other than the pinned one is refused. An empty selection is a no-op,
 * not an error.
 */
export function selectArenaRestoreEntries(
	template: ArenaOutcomeTemplate,
	input: { bidId: string; outcome: string; walletP2pk: string; expectedKeysetId?: string | null },
): ArenaRestoreSelection {
	const entries: ArenaRestoreEntry[] = []
	const refusals: ArenaRestoreRefusal[] = []
	const refuse = (refusal: ArenaRestoreRefusalName, detail: string) =>
		refusals.push({ bidId: input.bidId, outcome: input.outcome, refusal, detail })

	for (const output of template.outputs) {
		let lockPubkey: string | null = null
		try {
			lockPubkey = getAuctionP2pkLockPubkeyFromSecret(output.secret)
		} catch {
			lockPubkey = null
		}
		if (lockPubkey === null) {
			refuse(ARENA_CLAIM_REFUSAL_MALFORMED_P2PK, 'template output secret is not a canonical P2PK lock')
			continue
		}
		let ours = false
		try {
			ours = auctionP2pkPubkeysMatch(lockPubkey, input.walletP2pk)
		} catch {
			ours = false
		}
		if (!ours) {
			refuse(ARENA_CLAIM_REFUSAL_FOREIGN_KEY, `template output is locked to ${lockPubkey}, not this wallet key`)
			continue
		}
		if (input.expectedKeysetId != null && input.expectedKeysetId !== '' && output.id !== input.expectedKeysetId) {
			refuse(ARENA_CLAIM_REFUSAL_KEYSET_MISMATCH, `template output keyset ${output.id} is not the expected ${input.expectedKeysetId}`)
			continue
		}
		let B_: string
		try {
			B_ = arenaOutputBPoint(output)
		} catch {
			refuse(ARENA_CLAIM_REFUSAL_MALFORMED_P2PK, 'template output opening is not representable (B_ cannot be recomputed)')
			continue
		}
		entries.push({ output, amount: output.amount, keysetId: output.id, B_, r: output.r, secret: output.secret })
	}

	return { entries, refusals }
}

// =========================================================================
// The host — the same store surface the receipt claim reads
// =========================================================================

export interface ArenaReceiptRestoreHost {
	getWallet(): AuctionFundsWallet | null
	isWalletReady(): boolean
	mint: AuctionFundsMintAccess
	getWalletP2pk(): string | null
	getWalletPrivkey(pubkey: string): string | null
	/** The mint the chain's params name, when the app holds one. */
	getExpectedMintUrl(): string | null
	getWalletMints(): string[]
	/** The keyset the chain's params name, or null to skip the keyset check. */
	getExpectedKeysetId(): string | null
	getClaimRecord(): ArenaReceiptClaimRecord
	setClaimRecord(record: ArenaReceiptClaimRecord): void
	refresh(): Promise<void>
	now?(): number
}

// =========================================================================
// The run
// =========================================================================

export interface ArenaRestoreMoveInput {
	moveKey: string
	bidId: string
	outcome: string
	auctionId: string
	/** The committed template for the leg's outcome. */
	template: ArenaOutcomeTemplate
	/** The receipt/carrier event id this attempt answers, when there is one. */
	eventId?: string
}

export type ArenaRestoreRun =
	| {
			readonly kind: 'claimed-by-restore'
			readonly moveKey: string
			readonly amount: number
			readonly keysetId: string
			readonly spentSecrets: string[]
	  }
	| { readonly kind: 'restore-found-nothing'; readonly moveKey: string }
	| { readonly kind: 'skipped'; readonly moveKey: string; readonly refusal: ArenaRestoreRefusalName; readonly detail: string }

export interface ArenaReceiptRestore {
	/**
	 * Try to recover one committed payout via NUT-09. Every expected failure is a
	 * named outcome; a receive that throws propagates, because a swap that timed
	 * out may already have been processed by the mint.
	 */
	restoreMove(input: ArenaRestoreMoveInput): Promise<ArenaRestoreRun>
}

// =========================================================================
// Helpers
// =========================================================================

/**
 * The mint the restore targets, plus the chain's pinned mint. The target is the
 * chain's mint when the wallet holds it, else the wallet's own mint; when the
 * two differ, the wallet layer refuses `restore.wrong_mint` before any money
 * moves. No mint at all is a `foreign_mint` refusal.
 */
function resolveRestoreMint(host: ArenaReceiptRestoreHost): { mintUrl: string; pinned: string | null } | null {
	const pinned = host.getExpectedMintUrl()
	const mints = host.getWalletMints()
	if (pinned !== null && pinned !== '' && mints.some((mint) => mint === pinned)) return { mintUrl: pinned, pinned }
	const target = mints[0] ?? (pinned !== null && pinned !== '' ? pinned : null)
	return target === null ? null : { mintUrl: target, pinned }
}

/** The proofs the mint has not already spent, or a named refusal. */
async function requireUnspent(
	host: ArenaReceiptRestoreHost,
	mintUrl: string,
	proofs: ReadonlyArray<{ secret: string; id: string }>,
): Promise<ArenaRestoreRefusalName | null> {
	const states = await checkProofStates({ mint: host.mint, mintUrl, proofs })
	if (states.some((state) => state.state === 'SPENT' || state.state === 'PENDING')) return ARENA_RESTORE_REFUSAL_SPENT
	return null
}

// =========================================================================
// The service — the one impure step
// =========================================================================

/**
 * Build the restore service over the host. The body walks the narrow path the
 * receipt claim walks — select → NUT-07 → restore (verify + unblind) → receive
 * (the wallet's own key) → record the move in the **same** `arena_receipt_claims_v1`
 * record → refresh — so a restore and a late receipt cannot both move money.
 */
export const createArenaReceiptRestore = (host: ArenaReceiptRestoreHost): ArenaReceiptRestore => ({
	restoreMove: async (input: ArenaRestoreMoveInput): Promise<ArenaRestoreRun> => {
		const skip = (refusal: ArenaRestoreRefusalName, detail: string): ArenaRestoreRun => ({
			kind: 'skipped',
			moveKey: input.moveKey,
			refusal,
			detail,
		})

		if (input.outcome !== 'settle' && input.outcome !== 'refund')
			return skip(ARENA_RESTORE_REFUSAL_NOT_FINAL, `leg outcome ${JSON.stringify(input.outcome)} is not final`)

		const record = host.getClaimRecord()
		if (record.some((move) => move.moveKey === input.moveKey)) {
			return skip(ARENA_CLAIM_REFUSAL_ALREADY_CLAIMED, `the move ${input.moveKey} is already recorded as claimed`)
		}

		const wallet = host.getWallet()
		const walletP2pk = host.getWalletP2pk()
		const privkey = walletP2pk ? host.getWalletPrivkey(walletP2pk) : null
		if (!wallet || !host.isWalletReady() || !walletP2pk || !privkey)
			return skip(ARENA_RESTORE_REFUSAL_WALLET_UNAVAILABLE, 'the wallet or its own key is not available')

		const target = resolveRestoreMint(host)
		if (target === null) return skip(ARENA_CLAIM_REFUSAL_FOREIGN_MINT, 'the app holds no mint to restore from')
		const { mintUrl, pinned } = target

		const { entries, refusals } = selectArenaRestoreEntries(input.template, {
			bidId: input.bidId,
			outcome: input.outcome,
			walletP2pk,
			expectedKeysetId: host.getExpectedKeysetId(),
		})
		if (entries.length === 0) {
			const first = refusals[0]
			return skip(first?.refusal ?? ARENA_CLAIM_REFUSAL_FOREIGN_KEY, first?.detail ?? 'the template has no output for this wallet key')
		}

		const outputs: RestoreOutput[] = entries.map((entry) => ({
			amount: entry.amount,
			id: entry.keysetId,
			B_: entry.B_,
			r: entry.r,
			secret: entry.secret,
		}))
		const outSecrets = entries.map((entry) => ({ secret: entry.secret, id: entry.keysetId }))

		try {
			// The pinned mint gate comes FIRST: a mint the chain did not name must not
			// receive a NUT-07 request (let alone a restore). `restoreBlindSignatures`
			// enforces this again, but by then the read has already left.
			if (pinned !== null && pinned !== '' && mintUrl !== pinned) {
				return skip(RESTORE_REFUSAL_WRONG_MINT, `the resolved mint ${mintUrl} is not the chain's ${pinned}`)
			}
			// NUT-07 before any money moves: an output the mint already reports spent
			// (another device, another instance, a stranger) is not ours to reclaim.
			const spent = await requireUnspent(host, mintUrl, outSecrets)
			if (spent !== null) return skip(spent, 'the mint reports an output already spent or pending')

			const keysetId = entries[0].keysetId
			const signatures = await restoreBlindSignatures({
				mint: host.mint,
				mintUrl,
				expectedMintUrl: pinned,
				keysetId,
				outputs,
			})
			const proofs = unblindRestored(outputs, signatures, await fetchKeysetKeys(host.mint, mintUrl, keysetId))

			// Re-check the (now unblinded) proofs before the swap: the secret — and so
			// the Y — is the same, but a spend between the two checks is exactly the race
			// the guard exists to catch.
			const spentAfter = await requireUnspent(
				host,
				mintUrl,
				proofs.map((proof) => ({ secret: proof.secret, id: proof.id })),
			)
			if (spentAfter !== null) return skip(spentAfter, 'the mint reports a proof already spent or pending')

			const token = getEncodedToken({ mint: mintUrl, proofs })
			await receiveTokenWithPrivkey({ wallet, mint: host.mint, token, privkey, mintUrl })

			const spentSecrets = proofs.map((proof) => proof.secret)
			const total = proofs.reduce((sum, proof) => sum + proof.amount.toNumber(), 0)
			const recorded: ArenaReceiptClaimRecordedMove = {
				moveKey: input.moveKey,
				bidId: input.bidId,
				outcome: input.outcome,
				eventId: input.eventId ?? '',
				auctionId: input.auctionId,
				amount: total,
				spentSecrets,
				source: 'restore',
				claimedAt: host.now?.() ?? Date.now(),
			}
			host.setClaimRecord([...record, recorded])
			await host.refresh()
			return { kind: 'claimed-by-restore', moveKey: input.moveKey, amount: total, keysetId: entries[0].keysetId, spentSecrets }
		} catch (error) {
			if (error instanceof WalletRestoreError) {
				if (error.refusal === 'restore.nothing_signed') return { kind: 'restore-found-nothing', moveKey: input.moveKey }
				return skip(error.refusal, error.message)
			}
			throw error
		}
	},
})
