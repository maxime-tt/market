/**
 * `v4vRecipient.ts` — whether a V4V split recipient may be paid, and with which lock key,
 * decided in pure code (no fetch, no relay, no wallet).
 *
 * ## The rule
 *
 * A V4V split row commits a recipient's **Nostr identity key** (`recipientPubkey`). That key is
 * not a payment destination: settlement pays escrow-locked P2PK outputs, and the key a proof is
 * P2PK-locked to is the one the recipient advertised in their `kind:10019` nutzap info — the
 * wallet's Cashu P2PK key, `"02"`-prefixed x-only (NIP-61 L45). NIP-61 L40 also forbids locking
 * to the identity key. So the 10019 `pubkey` tag is a **lock-key advertisement**, and this module
 * is a *qualification* decision: it decides who may be a recipient and which key is committed. It
 * does not touch the V4V transport — the pre-signed settle output is still the NUT-11 P2PK output
 * built by `arenaBidFunding.ts`.
 *
 * ## Why the mint is checked here
 *
 * NIP-61's own failure mode: a proof published at a mint the recipient never listed is *donated to
 * the mint*, not to the recipient. A recipient advertising only `mintA` must therefore not be paid
 * a proof at `mintB`, even when their `pubkey` tag is fine ({@link mint-not-committed}).
 *
 * ## Comparison is always x-only
 *
 * Two keys name the same key exactly when their x-only halves are equal (BIP-340): parity is a
 * compressed-encoding detail the mint strips before verifying, so it must never change a decision.
 * {@link v4vRecipientKeysMatch} is the one comparator, re-exported from `auctionP2pk`.
 *
 * ## Preconditions
 *
 * `recipientPubkey` is a 64-hex x-only identity key as committed; the create-time validator
 * (`auctionPublishValidation.ts`, `create.bad-split-recipient`) already refuses anything else, so a
 * malformed key here throws from the comparator rather than inventing a refusal.
 *
 * ## Refusal precedence
 *
 * Rules are applied in the order they are numbered in the ticket: info → `pubkey` tag → mints →
 * committed mint → unit → identity key. So a recipient with several defects is reported for the
 * earliest one, and a fixture with a single defect always reports that defect.
 */

import { auctionP2pkPubkeysMatch } from '@sdk/commerce/auctions/auctionP2pk'
import { normalizeMintUrl } from '@sdk/commerce/payments/display'
import {
	NutzapRefusalError,
	parseNutzapRecipientInfo,
	toCashuP2pkPubkey,
	type NutzapInfoSource,
	type NutzapRecipientInfo,
	type NutzapRefusalReason,
} from '@sdk/commerce/payments/wallet/nutzap'

// =========================================================================
// The comparator — one comparison in the tree, not a second one
// =========================================================================

/**
 * Two recipient keys name the same recipient exactly when their x-only halves are equal. Accepts
 * x-only 64-hex and compressed `02`/`03` 66-hex, case-insensitively; throws on anything else.
 *
 * Re-exported rather than re-implemented: `auctionP2pkPubkeysMatch` already defines this
 * equivalence, and a second comparator is a second chance to disagree about parity.
 */
export const v4vRecipientKeysMatch = auctionP2pkPubkeysMatch

// =========================================================================
// Shapes
// =========================================================================

/**
 * The recipient's raw `kind:10019`. Structurally what {@link NutzapInfoSource.fetchInfo} resolves
 * to (`null` when they have none), so the wiring passes the fetch result through with no adapter;
 * the port only ever yields `kind:10019` (`NUTZAP_INFO_KIND`) events, which is why the `pubkey`
 * tag here is a lock-key advertisement and not a payment destination.
 */
export interface V4vRecipientInfoEvent {
	readonly id: string
	readonly pubkey: string
	readonly created_at: number
	readonly tags: string[][]
}

/**
 * Every reason qualification can refuse by name. The stable, machine-readable half of a refusal;
 * the user-facing half is {@link V4V_RECIPIENT_REFUSAL_TEXT} (plus any value-carrying detail).
 *
 * `no-info-event`, `no-nutzap-pubkey`, `no-mints` and `unit-unsupported` are NIP-61's own names as
 * this repo already spells them (`nutzap.ts`). `mint-not-committed` and `pubkey-is-identity-key`
 * are ours:
 *
 * - `mint-not-committed` closes the "donated to the mint" mode above.
 * - `pubkey-is-identity-key` is deliberately its **own** reason, not `no-nutzap-pubkey`: the tag is
 *   present and well-formed, so reporting "no usable pubkey tag" would send the recipient looking
 *   for a publishing bug that does not exist. The fix is different (republish with the wallet's
 *   Cashu key), so the name is different. NIP-61 L40: the identity key MUST NOT be the lock key.
 */
export type V4vRecipientRefusalReason =
	| 'no-info-event' // the recipient published no kind:10019, or it is not theirs
	| 'no-nutzap-pubkey' // the 10019 has no usable `pubkey` tag
	| 'no-mints' // the 10019 lists no mint
	| 'mint-not-committed' // the 10019 does not list the auction's committed mint
	| 'unit-unsupported' // the 10019 does not accept the auction's unit at that mint
	| 'pubkey-is-identity-key' // the `pubkey` tag is the identity key; NIP-61 L40 forbids it

/**
 * The user-facing text each reason stands for. Follows `ARENA_BID_FUNDING_REFUSAL_TEXT`: the
 * protocol's own sentence where it has one, and a sentence naming the rule otherwise. Never
 * interpolates a key.
 */
export const V4V_RECIPIENT_REFUSAL_TEXT: Record<V4vRecipientRefusalReason, string> = {
	'no-info-event': 'the recipient published no kind:10019 nutzap info event',
	'no-nutzap-pubkey': 'the kind:10019 has no usable `pubkey` tag',
	'no-mints': 'the kind:10019 lists no mint',
	'mint-not-committed': 'the kind:10019 does not list the auction’s committed mint',
	'unit-unsupported': 'the kind:10019 does not accept the auction’s unit at the committed mint',
	'pubkey-is-identity-key': 'the `pubkey` tag is the recipient’s Nostr identity key, which NIP-61 L40 forbids as a lock key',
}

/** What the wiring must decide on: the lock key to commit, or a named refusal. */
export type V4vRecipientQualification =
	| { readonly ok: true; readonly lockKey: string }
	| { readonly ok: false; readonly reason: V4vRecipientRefusalReason; readonly detail: string }

/** Everything the decision needs. Nothing here is fetched by this module. */
export interface V4vRecipientQualificationInput {
	/** The recipient's Nostr identity key as committed in the split row: 64-hex x-only. */
	recipientPubkey: string
	/** The mint the auction commits — the settlement/escrow mint. */
	auctionMintUrl: string
	/** The auction's committed unit. The auction layer commits `sat` today; the check is unit-agnostic so a future unit cannot silently pass. */
	unit: string
	/** The recipient's `kind:10019`, or `null` when they have none. */
	info: V4vRecipientInfoEvent | null
}

// =========================================================================
// The decision
// =========================================================================

/** A named refusal; `detail` defaults to the reason's user-facing text. */
const refuse = (reason: V4vRecipientRefusalReason, detail?: string): V4vRecipientQualification => ({
	ok: false,
	reason,
	detail: detail ?? V4V_RECIPIENT_REFUSAL_TEXT[reason],
})

/**
 * The two parse refusals this decision can meet. Declared against **both** vocabularies, so if the
 * NIP-61 module ever renames one, this stops compiling instead of silently refusing nothing.
 */
const PARSE_REFUSALS = ['no-nutzap-pubkey', 'no-mints'] as const satisfies readonly NutzapRefusalReason[] &
	readonly V4vRecipientRefusalReason[]

/** Narrows the parse's refusal to the two this decision can meet; anything else is a bug, not a refusal. */
const isParseRefusal = (
	error: unknown,
): error is NutzapRefusalError & { reason: (typeof PARSE_REFUSALS)[number] } =>
	error instanceof NutzapRefusalError && (PARSE_REFUSALS as readonly NutzapRefusalReason[]).includes(error.reason)

/**
 * Decide whether `recipientPubkey` may be paid, and with which lock key.
 *
 * Returns `{ ok: true, lockKey }` with the NIP-61 `"02"`-prefixed x-only lock key, or
 * `{ ok: false, reason, detail }` naming the rule that refused. Never the identity key, never a raw
 * compressed string.
 */
export const qualifyV4vRecipient = (input: V4vRecipientQualificationInput): V4vRecipientQualification => {
	// 1. The recipient must advertise at all — and the event must be theirs, or we would qualify a
	// lock key some unrelated author published.
	if (!input.info) return refuse('no-info-event')
	if (!v4vRecipientKeysMatch(input.recipientPubkey, input.info.pubkey)) {
		return refuse(
			'no-info-event',
			'the kind:10019 was published by another key, so it is not this recipient’s lock-key advertisement',
		)
	}

	// 2–3. Reuse the NIP-61 parse for the tag/mint rules; it refuses by the same names.
	let recipient: NutzapRecipientInfo
	try {
		recipient = parseNutzapRecipientInfo(input.info)
	} catch (error) {
		if (isParseRefusal(error)) return refuse(error.reason)
		throw error
	}

	// 4. A proof on a mint the recipient did not list is donated to the mint (NIP-61).
	const committedMint = normalizeMintUrl(input.auctionMintUrl).toLowerCase()
	const matchedMint = recipient.mints.find((mint) => normalizeMintUrl(mint).toLowerCase() === committedMint)
	if (matchedMint === undefined) {
		const listed = recipient.mints.map((mint) => `\`${mint}\``).join(', ')
		return refuse(
			'mint-not-committed',
			`${V4V_RECIPIENT_REFUSAL_TEXT['mint-not-committed']}: the recipient lists ${listed}, the auction commits ${input.auctionMintUrl}`,
		)
	}

	// 5. Unit: mirror `nutzap.ts` — a mint that declares no unit is not read as declaring none.
	const unit = input.unit.trim().toLowerCase()
	const declaredUnits = (recipient.units[matchedMint] ?? []).map((value) => value.toLowerCase())
	if (declaredUnits.length > 0 && !declaredUnits.includes(unit)) {
		const declared = declaredUnits.map((value) => `\`${value}\``).join(', ')
		return refuse('unit-unsupported', `${V4V_RECIPIENT_REFUSAL_TEXT['unit-unsupported']}: the recipient declares ${declared}`)
	}

	// 6. NIP-61 L40: the identity key is not a lock key. `nutzapPubkey` is `"02"`-prefixed, so the
	// comparison is x-only and a `"02"`-prefixed identity key is caught too.
	if (v4vRecipientKeysMatch(recipient.nutzapPubkey, recipient.recipientPubkey)) {
		return refuse('pubkey-is-identity-key')
	}

	// 7. The key to commit. `parseNutzapRecipientInfo` already normalized it, so this is idempotent
	// and pins the `"02"` form to `toCashuP2pkPubkey` alone.
	return { ok: true, lockKey: toCashuP2pkPubkey(recipient.nutzapPubkey) }
}
