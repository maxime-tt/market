/**
 * `arenaCommitteeSignatureRead.ts` — the strict reader for a **kind 1451
 * committee signature** (`arena.committee_signature.v1`, contract §2).
 *
 * The elected coordinator validator publishes one 1451 per `(bid, outcome)` per
 * round: the FROST aggregate over the committed outcome's `SIG_ALL` digest, plus
 * the ordered aggregation inputs so an executor never has to re-derive them.
 * Because the aggregate is part of the escrow's `SIG_ALL` witness, holding a
 * verified 1451 is what lets anyone — the facilitator, or the recipient's own
 * wallet — finish the swap at the mint after `locktime`.
 *
 * ## The discipline
 *
 * A 1451 is accepted only when, in this order: it has the right **kind**; its
 * **signature verifies** (fail closed on unauthenticated content); its content is
 * a JSON object whose **schema** matches; its **tags agree** with the content
 * (bid, auction, outcome, height, hash — the mandatory anchor); its signer is on
 * the caller's **roster** (where one is known); its **digest recomputes** from
 * the ordered inputs/outputs byte-for-byte (`arenaSigAllDigest`); and the
 * **aggregate signature verifies** over that digest against the committed FROST
 * `group_key` (BIP-340). Anything else is refused by name.
 *
 * The anchor rule is why a 1451 is trustworthy: `height`/`hash` are a real
 * committed block, so the outcome it signs is already committed. A reader must
 * accept **any** valid 1451 whose digest matches, and dedupe by
 * `(bid, outcome, digest)` — a coordinator restart publishes a fresh aggregate.
 *
 * Pure: no network, no relay, no React.
 */

import { schnorrVerifyDigest } from '@cashu/cashu-ts'
import { ARENA_COMMITTEE_SIGNATURE_KIND, ARENA_COMMITTEE_SIGNATURE_SCHEMA } from '@sdk/commerce/auctions/constants'
import { verifyNostrEventSignature } from '@sdk/core/nostr/eventSignature'
import { arenaSigAllDigest } from './arenaBidFunding'

// =========================================================================
// Input
// =========================================================================

/** The only fields a parser reads. A `nostr-tools` event is structurally assignable. */
export interface ArenaCommitteeSignatureEventLike {
	id: string
	pubkey: string
	kind: number
	created_at: number
	tags: string[][]
	content: string
	sig: string
}

export interface ParseCommitteeSignatureOptions {
	/**
	 * The committed validator roster, when the caller holds one (from a 1448
	 * params read). A non-empty array enforces membership; absent/empty is skipped
	 * (the event does not carry its own roster).
	 */
	roster?: readonly string[] | null
	/**
	 * The committed FROST `group_key` the aggregate must verify against. Required:
	 * without it the signature cannot be checked, so the parser refuses
	 * `committeesig.no_group_key` rather than accepting an unverifiable event.
	 */
	groupKey?: string | null
	/**
	 * The highest height the caller has observed committed (kind-1447). When
	 * supplied, a 1451 anchored above it is not yet provable and is refused
	 * `committeesig.unanchored` — the facilitator's own anchor read
	 * (`relay.ts` `anchorRefusal`). `null`/absent skips the bound.
	 */
	highestCommittedHeight?: number | null
}

// =========================================================================
// Named refusals
// =========================================================================

export const ARENA_COMMITTEE_SIG_REFUSAL_BAD_KIND = 'committeesig.bad_kind' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_BAD_SIGNATURE = 'committeesig.bad_signature' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_BAD_SCHEMA = 'committeesig.bad_schema' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT = 'committeesig.bad_content' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_UNANCHORED = 'committeesig.unanchored' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_BAD_ANCHOR = 'committeesig.bad_anchor' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_ANCHOR_MISMATCH = 'committeesig.anchor_mismatch' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_SIGNER_NOT_IN_ROSTER = 'committeesig.signer_not_in_roster' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_BAD_DIGEST = 'committeesig.bad_digest' as const

/**
 * The most inputs or outputs a kind-1451 fact may carry. The chain caps an outcome
 * template at `maxOutProofs` (64), so a longer array is hostile by construction and
 * is refused before it is mapped or concatenated into a digest.
 */
export const ARENA_COMMITTEE_SIG_MAX_PROOFS = 64
export const ARENA_COMMITTEE_SIG_REFUSAL_NO_GROUP_KEY = 'committeesig.no_group_key' as const
export const ARENA_COMMITTEE_SIG_REFUSAL_BAD_GROUP_KEY = 'committeesig.bad_group_key' as const

export type ArenaCommitteeSignatureRefusalName =
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_BAD_KIND
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_BAD_SIGNATURE
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_BAD_SCHEMA
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_UNANCHORED
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_BAD_ANCHOR
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_ANCHOR_MISMATCH
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_SIGNER_NOT_IN_ROSTER
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_BAD_DIGEST
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_NO_GROUP_KEY
	| typeof ARENA_COMMITTEE_SIG_REFUSAL_BAD_GROUP_KEY

export class ArenaCommitteeSignatureError extends Error {
	readonly refusal: ArenaCommitteeSignatureRefusalName
	/**
	 * `true` only for the one refusal that is not wrong, just early (ADR-0071): the
	 * 1451's anchor is above the highest committed height the reader has seen. The
	 * coordinator anchors at its own committed height, so a reader's view of the
	 * kind-1447 facts can lag by a block; such a fact must be kept and re-checked,
	 * never dropped.
	 */
	readonly aheadOfCommittedHeight: boolean

	constructor(refusal: ArenaCommitteeSignatureRefusalName, message: string, aheadOfCommittedHeight = false) {
		super(message)
		this.name = 'ArenaCommitteeSignatureError'
		this.refusal = refusal
		this.aheadOfCommittedHeight = aheadOfCommittedHeight
	}
}

/** Whether `error` is the "anchor not yet provable" refusal (ADR-0071): keep the fact, re-check on the next 1447. */
export function isArenaCommitteeSignatureAheadOfTip(error: unknown): boolean {
	return error instanceof ArenaCommitteeSignatureError && error.aheadOfCommittedHeight
}

const refuse: (refusal: ArenaCommitteeSignatureRefusalName, message: string) => never = (refusal, message) => {
	throw new ArenaCommitteeSignatureError(refusal, message)
}

// =========================================================================
// Parsed shapes
// =========================================================================

/** One `SIG_ALL` input: the escrow proof's secret and its `C`. */
export interface ArenaCommitteeSignatureInput {
	secret: string
	C: string
}

/** One `SIG_ALL` output: a template output's amount and blinded point. */
export interface ArenaCommitteeSignatureOutput {
	amount: number
	B_: string
}

export interface ParsedArenaCommitteeSignature {
	eventId: string
	signerPubkey: string
	bid: string
	auction: string
	outcome: 'settle' | 'refund'
	height: number
	blockHash: string
	appHash: string
	digest: string
	signature: string
	inputs: ArenaCommitteeSignatureInput[]
	outputs: ArenaCommitteeSignatureOutput[]
}

// =========================================================================
// Helpers
// =========================================================================

const HEX64 = /^[0-9a-f]{64}$/
const HEX128 = /^[0-9a-f]{128}$/
const HEX = /^[0-9a-fA-F]+$/

function tagValue(tags: readonly string[][], name: string): string | null {
	for (const tag of tags) {
		if (tag[0] === name && typeof tag[1] === 'string' && tag[1].length > 0) return tag[1]
	}
	return null
}

function parseContentObject(content: string): Record<string, unknown> {
	let parsed: unknown
	try {
		parsed = JSON.parse(content)
	} catch {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content is not valid JSON')
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content JSON is not an object')
	}
	return parsed as Record<string, unknown>
}

function parsePositiveInt(value: unknown): number | null {
	const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
	return Number.isInteger(n) && n > 0 ? n : null
}

/** The x-only form of a secp256k1 key: drop a 02/03 compressed prefix when present. */
function xOnly(pubkey: string): string {
	const lower = pubkey.toLowerCase()
	if (lower.length === 66 && (lower.startsWith('02') || lower.startsWith('03'))) return lower.slice(2)
	return lower
}

function parseInputs(raw: unknown): ArenaCommitteeSignatureInput[] {
	if (!Array.isArray(raw) || raw.length === 0) refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content.inputs is empty or not an array')
	// Bounded before any mapping or digest concatenation: the chain caps an escrow's
	// outputs at maxOutProofs, and a hostile relay must not be able to hand the reader
	// an array long enough to stall the thread before the aggregate is even checked.
	if (raw.length > ARENA_COMMITTEE_SIG_MAX_PROOFS) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `content.inputs carries more than ${ARENA_COMMITTEE_SIG_MAX_PROOFS} entries`)
	}
	return raw.map((entry, index) => {
		if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
			refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `inputs[${index}] is not an object`)
		}
		const record = entry as Record<string, unknown>
		if (typeof record.secret !== 'string' || record.secret.length === 0) {
			refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `inputs[${index}] carries no secret`)
		}
		if (typeof record.C !== 'string' || record.C.length === 0)
			refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `inputs[${index}] carries no C`)
		return { secret: record.secret, C: record.C }
	})
}

function parseOutputs(raw: unknown): ArenaCommitteeSignatureOutput[] {
	if (!Array.isArray(raw) || raw.length === 0) refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content.outputs is empty or not an array')
	if (raw.length > ARENA_COMMITTEE_SIG_MAX_PROOFS) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `content.outputs carries more than ${ARENA_COMMITTEE_SIG_MAX_PROOFS} entries`)
	}
	return raw.map((entry, index) => {
		if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
			refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `outputs[${index}] is not an object`)
		}
		const record = entry as Record<string, unknown>
		const amount = parsePositiveInt(record.amount)
		if (amount === null) refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `outputs[${index}] amount is not a positive integer`)
		if (typeof record.B_ !== 'string' || record.B_.length === 0)
			refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `outputs[${index}] carries no B_`)
		return { amount, B_: record.B_ }
	})
}

// =========================================================================
// The parser
// =========================================================================

/**
 * Parse one kind-1451 committee signature: signature first, then schema, tag/
 * content anchor agreement, roster membership, digest recompute and the FROST
 * aggregate verification against the committed group key.
 */
export function parseArenaCommitteeSignatureEvent(
	event: ArenaCommitteeSignatureEventLike,
	options: ParseCommitteeSignatureOptions = {},
): ParsedArenaCommitteeSignature {
	if (event.kind !== ARENA_COMMITTEE_SIGNATURE_KIND) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_KIND, `expected kind ${ARENA_COMMITTEE_SIGNATURE_KIND}, got ${event.kind}`)
	}

	if (typeof event.sig !== 'string' || event.sig.length === 0) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_SIGNATURE, 'committee signature event carries no Nostr signature')
	}
	let verified = false
	try {
		verified = verifyNostrEventSignature({
			id: event.id,
			pubkey: event.pubkey,
			kind: event.kind,
			created_at: event.created_at,
			tags: event.tags,
			content: event.content,
			sig: event.sig,
		} as Parameters<typeof verifyNostrEventSignature>[0])
	} catch {
		verified = false
	}
	if (!verified) refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_SIGNATURE, 'committee signature event does not verify')

	const content = parseContentObject(event.content)
	if (content.schema !== ARENA_COMMITTEE_SIGNATURE_SCHEMA) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_SCHEMA, `content.schema must be ${JSON.stringify(ARENA_COMMITTEE_SIGNATURE_SCHEMA)}`)
	}

	if (typeof content.bid !== 'string' || !HEX64.test(content.bid))
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content.bid is not 32-byte hex')
	if (typeof content.auction !== 'string' || content.auction.length === 0) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content.auction is not a coordinate')
	}
	if (content.outcome !== 'settle' && content.outcome !== 'refund') {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `content.outcome ${JSON.stringify(content.outcome)} is not settle|refund`)
	}
	if (typeof content.block_hash !== 'string' || !HEX64.test(content.block_hash)) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content.block_hash is not 32-byte hex')
	}
	if (typeof content.app_hash !== 'string' || !HEX64.test(content.app_hash)) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content.app_hash is not 32-byte hex')
	}
	if (typeof content.digest !== 'string' || !HEX64.test(content.digest))
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content.digest is not 32-byte hex')
	if (typeof content.signature !== 'string' || !HEX128.test(content.signature)) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, 'content.signature is not 64-byte hex')
	}

	// The mandatory anchor: tags and content must agree, and the anchor must exist.
	const tagHeight = tagValue(event.tags, 'height')
	const tagHash = tagValue(event.tags, 'hash')
	const contentHeight = content.height === undefined || content.height === null ? null : String(content.height)
	if (tagHeight === null && contentHeight === null)
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_UNANCHORED, 'committee signature is missing the height anchor')
	if (tagHash === null) refuse(ARENA_COMMITTEE_SIG_REFUSAL_UNANCHORED, 'committee signature is missing the hash anchor')
	const height = parsePositiveInt(tagHeight ?? contentHeight)
	if (height === null) refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_ANCHOR, 'height anchor is not a positive integer')
	if (!HEX.test(tagHash)) refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_ANCHOR, 'hash anchor is not a hex string')
	if (contentHeight !== null && String(height) !== contentHeight.trim()) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_ANCHOR_MISMATCH, `tag height ${tagHeight} != content height ${contentHeight}`)
	}
	const highestCommitted = options.highestCommittedHeight
	if (typeof highestCommitted === 'number' && Number.isInteger(highestCommitted) && highestCommitted > 0 && height > highestCommitted) {
		throw new ArenaCommitteeSignatureError(
			ARENA_COMMITTEE_SIG_REFUSAL_UNANCHORED,
			`1451 height ${height} exceeds the highest committed height ${highestCommitted}`,
			true,
		)
	}
	if (typeof content.block_hash === 'string' && tagHash.toLowerCase() !== content.block_hash.toLowerCase()) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_ANCHOR_MISMATCH, `tag hash ${tagHash} != content block_hash ${content.block_hash}`)
	}

	// The tags carry the same facts as the content (a second copy, indexable).
	const tagBid = tagValue(event.tags, 'bid')
	if (tagBid !== null && tagBid.toLowerCase() !== content.bid.toLowerCase()) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `tag bid ${tagBid} != content bid ${content.bid}`)
	}
	const tagOutcome = tagValue(event.tags, 'outcome')
	if (tagOutcome !== null && tagOutcome !== content.outcome) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `tag outcome ${tagOutcome} != content outcome ${content.outcome}`)
	}
	const tagAuction = tagValue(event.tags, 'auction')
	if (tagAuction !== null && tagAuction !== content.auction) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `tag auction ${tagAuction} != content auction ${content.auction}`)
	}
	const tagP = tagValue(event.tags, 'p')
	if (tagP !== null && xOnly(tagP) !== xOnly(event.pubkey)) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_CONTENT, `tag p ${tagP} != signer ${event.pubkey}`)
	}

	const roster = options.roster
	if (Array.isArray(roster) && roster.length > 0) {
		const signer = event.pubkey.toLowerCase()
		if (!roster.some((pubkey) => xOnly(pubkey) === xOnly(signer))) {
			refuse(ARENA_COMMITTEE_SIG_REFUSAL_SIGNER_NOT_IN_ROSTER, `signer ${event.pubkey} is not on the known validator roster`)
		}
	}

	const inputs = parseInputs(content.inputs)
	const outputs = parseOutputs(content.outputs)

	// The digest is a function of the ordered inputs/outputs; a mismatch means the
	// signed message and the carried aggregation inputs are not the same fact.
	const recomputed = arenaSigAllDigest(inputs, outputs)
	if (recomputed !== content.digest) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_DIGEST, `content.digest ${content.digest} != recomputed ${recomputed}`)
	}

	const groupKey = options.groupKey
	if (groupKey == null || groupKey === '') {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_NO_GROUP_KEY, 'no committed FROST group key was supplied to verify the aggregate against')
	}
	if (!/^[0-9a-fA-F]{64}$|^0[23][0-9a-fA-F]{64}$/.test(groupKey)) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_GROUP_KEY, 'the committed group key is not a secp256k1 point')
	}
	let aggregateValid = false
	try {
		aggregateValid = schnorrVerifyDigest(content.signature, content.digest, xOnly(groupKey))
	} catch {
		aggregateValid = false
	}
	if (!aggregateValid) {
		refuse(ARENA_COMMITTEE_SIG_REFUSAL_BAD_SIGNATURE, 'the FROST aggregate does not verify over the digest against the group key')
	}

	return {
		eventId: event.id,
		signerPubkey: event.pubkey,
		bid: content.bid.toLowerCase(),
		auction: content.auction,
		outcome: content.outcome,
		height,
		blockHash: tagHash.toLowerCase(),
		appHash: content.app_hash.toLowerCase(),
		digest: content.digest,
		signature: content.signature,
		inputs,
		outputs,
	}
}

/** Whether an event parses, without throwing. */
export function isVerifiedArenaCommitteeSignatureEvent(
	event: ArenaCommitteeSignatureEventLike,
	options: ParseCommitteeSignatureOptions = {},
): boolean {
	try {
		parseArenaCommitteeSignatureEvent(event, options)
		return true
	} catch {
		return false
	}
}

/** The dedupe identity of a 1451: `(bid, outcome, digest)`. `\0` cannot appear in any of them. */
export const committeeSignatureKey = (signature: Pick<ParsedArenaCommitteeSignature, 'bid' | 'outcome' | 'digest'>): string =>
	`${signature.bid}\u0000${signature.outcome}\u0000${signature.digest}`

/**
 * Reduce a set of parsed 1451s to one per `(bid, outcome, digest)`. A coordinator
 * restart republishes a *different* valid aggregate (fresh FROST nonces), so the
 * digest — not the event id — is part of the identity; both stay in the list.
 */
export function dedupeArenaCommitteeSignatures(signatures: readonly ParsedArenaCommitteeSignature[]): ParsedArenaCommitteeSignature[] {
	const byKey = new Map<string, ParsedArenaCommitteeSignature>()
	for (const signature of signatures) {
		const key = committeeSignatureKey(signature)
		const prior = byKey.get(key)
		if (prior === undefined || signature.eventId.localeCompare(prior.eventId) < 0) byKey.set(key, signature)
	}
	return [...byKey.values()]
}
