/**
 * `sdk/commerce/payments/wallet/keysetFee.ts` — the auction layer's one read of
 * a mint keyset's NUT-02 input fee.
 *
 * A Cashu mint charges a per-transaction fee of
 * `ceil(sum(input_fee_ppk of the spent proofs) / 1000)` sats. A settle leg
 * smaller than the fee of its own input can never be paid — spending a 1-sat
 * proof at ppk 100 costs it entirely — so the arena drops any v4v leg below a
 * **dust floor** and leaves its amount with the seller
 * (`arenaSettleDestinations`).
 *
 * The floor is a function of the **observed** fee, never assumed:
 *
 * ```
 * floor = ceil(input_fee_ppk / 1000) + 1
 * ```
 *
 * At ppk 0 that is 1 sat; at ppk 100 and 1000, 2 sat. The keyset id is
 * committed in every template output, so anyone can `GET /v1/keysets` for the
 * mint and re-derive the same floor without trusting this client.
 *
 * The read goes through the auction layer's existing bounded keyset read
 * (`fetchMintKeysets`: 2s timeout, short negative cache) — never a second way
 * to talk to a mint.
 */
import { fetchMintKeysets } from '@sdk/commerce/auctions/validation'

/**
 * The dust floor for a keyset with `input_fee_ppk`: `ceil(ppk / 1000) + 1` sats.
 *
 * The `+ 1` is the fee the leg's own input costs, so a leg survives only when it
 * is **strictly larger** than the fee it pays. `ppk` must be a non-negative
 * safe integer; anything else is a programming error, not a reading.
 */
export function keysetDustFloor(inputFeePpk: number): number {
	if (!Number.isSafeInteger(inputFeePpk) || inputFeePpk < 0) {
		throw new Error(`input_fee_ppk must be a non-negative integer, got ${String(inputFeePpk)}`)
	}
	return Math.ceil(inputFeePpk / 1000) + 1
}

/**
 * Read the `input_fee_ppk` of the keyset an escrow is committed in.
 *
 * `keysetId` is the id the relay pins and every template output carries; an
 * empty `keysetId` falls back to the mint's active keyset. NUT-02 makes the fee
 * optional, so a keyset that omits it reads as `0` — the default the reference
 * mints use. Returns `null` when the mint could not be read at all, or when it
 * serves no such keyset: an unknown for the caller to refuse or tolerate, never
 * a fee invented here.
 */
export async function readKeysetInputFeePpk(mintUrl: string, keysetId: string): Promise<number | null> {
	const keysets = await fetchMintKeysets(mintUrl)
	if (keysets.length === 0) return null
	// Match exactly, tolerating the short (NUT-02 v2) and full forms of one id;
	// an empty `keysetId` means "the mint's active keyset".
	const keyset = keysets.find((candidate) =>
		keysetId === ''
			? candidate.active
			: candidate.id === keysetId || candidate.id.startsWith(keysetId) || keysetId.startsWith(candidate.id),
	)
	if (keyset === undefined) return null
	// NUT-02 makes the fee optional; a mint that serves something other than a
	// non-negative integer is unreadable, not a fee to floor against.
	const fee = keyset.input_fee_ppk ?? 0
	return Number.isSafeInteger(fee) && fee >= 0 ? fee : null
}
