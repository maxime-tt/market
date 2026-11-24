/**
 * `arenaBidFundingRead.ts` — the strict reader for a committed **1441 bid's
 * funding payload**: `{ wallet, proofs, outcome_templates, locktime }`.
 *
 * It is the inverse of `arenaBidPublish.ts`'s `buildArenaBidContent` and of
 * `arenaBidFunding.ts`'s `ArenaBidFunding` (its `wallet`, `proofs`,
 * `outcome_templates` fields — `arenaBidFunding.ts:114-138`). Where the builder
 * writes the payload, this reads it back with the same strictness the funding
 * verification applies, so a caller (the restore path, the swap executor) never
 * invents an opening, a keyset or an outcome from a loosely-shaped event.
 *
 * `locktime` is **derived**, not stored: the 1441 content carries it inside the
 * escrow proofs' P2PK condition (the first tag). The reader extracts the
 * committee key from that condition and re-runs the funding module's own
 * `validateArenaEscrowLock` over every proof, so all proofs must share one
 * identical canonical lock — the same rule the chain's `checkSigAllLock` applies.
 *
 * `selectArenaOutcomeTemplate` returns the leg's committed template, refusing an
 * unknown outcome by name rather than guessing.
 *
 * Pure: no network, no relay, no React.
 */

import { ARENA_AUCTION_BID_KIND } from '@sdk/commerce/auctions/constants'
import { schnorrVerifyDigest } from '@cashu/cashu-ts'
import {
	arenaOutputBPoint,
	arenaSigAllDigest,
	validateArenaEscrowLock,
	type ArenaBidFunding,
	type ArenaEscrowProof,
	type ArenaOutcomeTemplate,
	type ArenaTemplateOutput,
} from './arenaBidFunding'

// =========================================================================
// Input
// =========================================================================

/** The only fields a parser reads. A relay event is structurally assignable. */
export interface ArenaBidFundingEventLike {
	/** The event content — the JSON the bidder signed. */
	content: string
	/** When supplied, the kind must be 1441. */
	kind?: number
}

// =========================================================================
// Named refusals
// =========================================================================

export const ARENA_BID_READ_REFUSAL_BAD_KIND = 'bidread.bad_kind' as const
export const ARENA_BID_READ_REFUSAL_BAD_CONTENT = 'bidread.bad_content' as const
export const ARENA_BID_READ_REFUSAL_WALLET = 'bidread.wallet' as const
export const ARENA_BID_READ_REFUSAL_PROOFS = 'bidread.proofs' as const
export const ARENA_BID_READ_REFUSAL_PROOF = 'bidread.proof' as const
export const ARENA_BID_READ_REFUSAL_TEMPLATES = 'bidread.templates' as const
export const ARENA_BID_READ_REFUSAL_TEMPLATE = 'bidread.template' as const
export const ARENA_BID_READ_REFUSAL_OUTPUT = 'bidread.output' as const
export const ARENA_BID_READ_REFUSAL_LOCK = 'bidread.lock' as const
export const ARENA_BID_READ_REFUSAL_OUTCOME = 'bidread.outcome' as const

export type ArenaBidFundingReadRefusalName =
	| typeof ARENA_BID_READ_REFUSAL_BAD_KIND
	| typeof ARENA_BID_READ_REFUSAL_BAD_CONTENT
	| typeof ARENA_BID_READ_REFUSAL_WALLET
	| typeof ARENA_BID_READ_REFUSAL_PROOFS
	| typeof ARENA_BID_READ_REFUSAL_PROOF
	| typeof ARENA_BID_READ_REFUSAL_TEMPLATES
	| typeof ARENA_BID_READ_REFUSAL_TEMPLATE
	| typeof ARENA_BID_READ_REFUSAL_OUTPUT
	| typeof ARENA_BID_READ_REFUSAL_LOCK
	| typeof ARENA_BID_READ_REFUSAL_OUTCOME

/** The one error type every refusal is raised as, carrying its stable name. */
export class ArenaBidFundingReadError extends Error {
	readonly refusal: ArenaBidFundingReadRefusalName

	constructor(refusal: ArenaBidFundingReadRefusalName, message: string) {
		super(message)
		this.name = 'ArenaBidFundingReadError'
		this.refusal = refusal
	}
}

const refuse: (refusal: ArenaBidFundingReadRefusalName, message: string) => never = (refusal, message) => {
	throw new ArenaBidFundingReadError(refusal, message)
}

// =========================================================================
// Helpers
// =========================================================================

const COMPRESSED_PUBKEY = /^0[23][0-9a-f]{64}$/
const HEX64 = /^[0-9a-f]{64}$/
const HEX128 = /^[0-9a-f]{128}$/

const isPositiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

function parseContentObject(content: string): Record<string, unknown> {
	let parsed: unknown
	try {
		parsed = JSON.parse(content)
	} catch {
		refuse(ARENA_BID_READ_REFUSAL_BAD_CONTENT, 'content is not valid JSON')
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		refuse(ARENA_BID_READ_REFUSAL_BAD_CONTENT, 'content JSON is not an object')
	}
	return parsed as Record<string, unknown>
}

/** One escrow proof, strictly typed from its wire record. */
function parseEscrowProof(entry: unknown, label: string): ArenaEscrowProof {
	if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) refuse(ARENA_BID_READ_REFUSAL_PROOF, `${label} is not an object`)
	const record = entry as Record<string, unknown>
	if (typeof record.id !== 'string' || record.id.length === 0) refuse(ARENA_BID_READ_REFUSAL_PROOF, `${label} carries no keyset id`)
	if (!isPositiveInt(record.amount)) refuse(ARENA_BID_READ_REFUSAL_PROOF, `${label} amount is not a positive integer`)
	if (typeof record.secret !== 'string' || record.secret.length === 0) refuse(ARENA_BID_READ_REFUSAL_PROOF, `${label} carries no secret`)
	if (typeof record.C !== 'string' || !COMPRESSED_PUBKEY.test(record.C))
		refuse(ARENA_BID_READ_REFUSAL_PROOF, `${label} C is not a compressed point`)
	const dleqRaw = record.dleq
	let dleq: { e: string; s: string; r: string } | null = null
	if (dleqRaw !== undefined && dleqRaw !== null) {
		if (typeof dleqRaw !== 'object' || Array.isArray(dleqRaw)) refuse(ARENA_BID_READ_REFUSAL_PROOF, `${label} dleq is not an object`)
		const d = dleqRaw as Record<string, unknown>
		if (typeof d.e !== 'string' || typeof d.s !== 'string' || typeof d.r !== 'string') {
			refuse(ARENA_BID_READ_REFUSAL_PROOF, `${label} dleq is not a complete e/s/r triple`)
		}
		dleq = { e: d.e, s: d.s, r: d.r }
	}
	return { id: record.id, amount: record.amount, secret: record.secret, C: record.C, dleq }
}

/** One template output, strictly typed — its opening (secret + r) is committed. */
function parseTemplateOutput(entry: unknown, label: string): ArenaTemplateOutput {
	if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
		refuse(ARENA_BID_READ_REFUSAL_OUTPUT, `${label} is not an object`)
	const record = entry as Record<string, unknown>
	if (!isPositiveInt(record.amount)) refuse(ARENA_BID_READ_REFUSAL_OUTPUT, `${label} amount is not a positive integer`)
	if (typeof record.id !== 'string' || record.id.length === 0) refuse(ARENA_BID_READ_REFUSAL_OUTPUT, `${label} carries no keyset id`)
	if (typeof record.secret !== 'string' || record.secret.length === 0) refuse(ARENA_BID_READ_REFUSAL_OUTPUT, `${label} carries no secret`)
	if (typeof record.r !== 'string' || !HEX64.test(record.r))
		refuse(ARENA_BID_READ_REFUSAL_OUTPUT, `${label} r is not 32-byte lowercase hex`)
	return { amount: record.amount, id: record.id, secret: record.secret, r: record.r }
}

/** One outcome template, strictly typed, with its inputs proven the committed proofs. */
function parseOutcomeTemplate(
	entry: unknown,
	proofs: readonly ArenaEscrowProof[],
	bidderWallet: string,
	label: string,
): ArenaOutcomeTemplate {
	if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
		refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} is not an object`)
	const record = entry as Record<string, unknown>
	if (!Array.isArray(record.inputs)) refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} has no inputs array`)
	if (!Array.isArray(record.outputs)) refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} has no outputs array`)
	if (typeof record.digest !== 'string' || !HEX64.test(record.digest))
		refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} digest is not 32-byte hex`)
	if (typeof record.bidder_signature !== 'string' || !HEX128.test(record.bidder_signature)) {
		refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} bidder_signature is not 64-byte hex`)
	}
	const inputs = record.inputs.map((input, index) => parseEscrowProof(input, `${label}.inputs[${index}]`))
	if (inputs.length !== proofs.length) refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} inputs are not the committed proofs`)
	inputs.forEach((input, index) => {
		if (input.secret !== proofs[index].secret || input.C !== proofs[index].C) {
			refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} inputs are not the committed proofs`)
		}
	})
	const outputs = record.outputs.map((output, index) => parseTemplateOutput(output, `${label}.outputs[${index}]`))
	if (outputs.length === 0) refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} has no outputs`)
	// The template must be self-authenticating: its digest must recompute from its
	// own inputs and outputs, and the bidder's wallet key must have signed it.
	// Without this the reader would trust relay-supplied bytes that the bidder
	// never authored — and the restore leg rebuilds B_ from exactly these outputs.
	const digest = arenaSigAllDigest(
		inputs.map(({ secret, C }) => ({ secret, C })),
		outputs.map((output) => ({ amount: output.amount, B_: arenaOutputBPoint(output) })),
	)
	if (digest !== record.digest) refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} digest does not recompute from its inputs and outputs`)
	if (!schnorrVerifyDigest(record.bidder_signature, digest, bidderWallet)) {
		refuse(ARENA_BID_READ_REFUSAL_TEMPLATE, `${label} is not signed by the bid's wallet key`)
	}
	return { inputs, outputs, digest: record.digest, bidder_signature: record.bidder_signature }
}

/** The committee key from a canonical lock secret, or a refusal. */
function committeeKeyFromSecret(secret: string): string {
	let parsed: unknown
	try {
		parsed = JSON.parse(secret)
	} catch {
		refuse(ARENA_BID_READ_REFUSAL_LOCK, 'escrow secret is not valid JSON')
	}
	if (!Array.isArray(parsed) || parsed[0] !== 'P2PK' || typeof parsed[1] !== 'object' || parsed[1] === null) {
		refuse(ARENA_BID_READ_REFUSAL_LOCK, 'escrow secret is not a P2PK condition')
	}
	const body = parsed[1]
	const tags = 'tags' in body ? body.tags : undefined
	if (!Array.isArray(tags)) refuse(ARENA_BID_READ_REFUSAL_LOCK, 'escrow condition carries no tags')
	const pubkeys = tags.find((tag) => Array.isArray(tag) && tag[0] === 'pubkeys')
	if (!Array.isArray(pubkeys) || typeof pubkeys[1] !== 'string' || !COMPRESSED_PUBKEY.test(pubkeys[1])) {
		refuse(ARENA_BID_READ_REFUSAL_LOCK, 'escrow condition names no committee key')
	}
	return pubkeys[1]
}

// =========================================================================
// The parser
// =========================================================================

/**
 * Parse a committed 1441 content into `{ wallet, proofs, outcome_templates,
 * locktime }` (an `ArenaBidFunding` whose `locktime` is derived from the proofs).
 * Every near-miss is refused by name.
 */
export function parseArenaBidFundingContent(event: ArenaBidFundingEventLike): ArenaBidFunding {
	if (event.kind !== undefined && event.kind !== ARENA_AUCTION_BID_KIND) {
		refuse(ARENA_BID_READ_REFUSAL_BAD_KIND, `expected kind ${ARENA_AUCTION_BID_KIND}, got ${event.kind}`)
	}
	const content = parseContentObject(event.content)

	if (typeof content.wallet !== 'string' || !COMPRESSED_PUBKEY.test(content.wallet)) {
		refuse(ARENA_BID_READ_REFUSAL_WALLET, 'content.wallet is not a compressed secp256k1 key')
	}
	if (!Array.isArray(content.proofs) || content.proofs.length === 0) {
		refuse(ARENA_BID_READ_REFUSAL_PROOFS, 'content.proofs is empty or not an array')
	}
	const proofs = content.proofs.map((proof, index) => parseEscrowProof(proof, `proofs[${index}]`))

	const templates = content.outcome_templates
	if (typeof templates !== 'object' || templates === null || Array.isArray(templates)) {
		refuse(ARENA_BID_READ_REFUSAL_TEMPLATES, 'content.outcome_templates is not an object')
	}
	const templateRecord = templates as Record<string, unknown>
	const settle = parseOutcomeTemplate(templateRecord.settle, proofs, content.wallet, 'outcome_templates.settle')
	const refund = parseOutcomeTemplate(templateRecord.refund, proofs, content.wallet, 'outcome_templates.refund')

	// The locktime rides inside the escrow condition: derive the committee key
	// from the first proof, then re-run the funding module's own shared-lock
	// validator across every proof (minLocktime 0 — a reader does not enforce a
	// floor, the chain's admission does).
	let locktime: number
	try {
		const committeeKey = committeeKeyFromSecret(proofs[0].secret)
		locktime = validateArenaEscrowLock(proofs, { bidderWallet: content.wallet, committeeKey, minLocktime: 0 })
	} catch (error) {
		if (error instanceof ArenaBidFundingReadError) throw error
		refuse(
			ARENA_BID_READ_REFUSAL_LOCK,
			`escrow proofs do not share one valid lock: ${error instanceof Error ? error.message : String(error)}`,
		)
	}

	return { wallet: content.wallet.toLowerCase(), proofs, outcome_templates: { settle, refund }, locktime }
}

/** Whether a content parses, without throwing. */
export function isArenaBidFundingContent(event: ArenaBidFundingEventLike): boolean {
	try {
		parseArenaBidFundingContent(event)
		return true
	} catch {
		return false
	}
}

/**
 * The committed template for one outcome. An outcome that is not `settle` or
 * `refund` is refused by name — the reader never guesses which leg pays whom.
 */
export function selectArenaOutcomeTemplate(funding: ArenaBidFunding, outcome: string): ArenaOutcomeTemplate {
	if (outcome === 'settle') return funding.outcome_templates.settle
	if (outcome === 'refund') return funding.outcome_templates.refund
	refuse(ARENA_BID_READ_REFUSAL_OUTCOME, `unknown outcome ${JSON.stringify(outcome)}`)
}
