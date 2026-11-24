/**
 * `arenaSettlementCarrierRead.ts` — the strict reader for a **kind 1452
 * settlement carrier** (`arena.settlement.v1`, contract §3).
 *
 * A carrier is a carried settlement transaction: the **unblinded** results of
 * the committed `SIG_ALL` swap (each `C` is the mint's signature and `dleq.r`
 * the committed blinding factor) plus the committee signature. Its authority
 * lives entirely in `sig` + the proofs, which the chain re-verifies, so **no
 * roster check and no anchor**: the courier may be the facilitator, the
 * recipient's wallet, or any observer.
 *
 * For the app it is a **claim candidate** available before the chain's publish
 * pass — the same `{recipient, amount, id, secret, C, dleq}` output shape the
 * validator receipts decode into (contract §5: one shape, two envelopes), so the
 * existing claim path consumes it with no second decoder. `recipient` is derived
 * from `parseP2PK(secret).data`, exactly as the chain's `receiptOutputs` does.
 *
 * Pure: no network, no relay, no React.
 */

import { ARENA_SETTLEMENT_CARRIER_KIND, ARENA_SETTLEMENT_CARRIER_SCHEMA } from '@sdk/commerce/auctions/constants'
import { verifyNostrEventSignature } from '@sdk/core/nostr/eventSignature'
import { getAuctionP2pkLockPubkeyFromSecret } from '@sdk/commerce/auctions/auctionP2pk'
import type { ArenaReceiptDleq, ArenaReceiptOutput } from './arenaReceiptsRead'

// =========================================================================
// Input
// =========================================================================

/** The only fields a parser reads. A `nostr-tools` event is structurally assignable. */
export interface ArenaSettlementCarrierEventLike {
	id: string
	pubkey: string
	kind: number
	created_at: number
	tags: string[][]
	content: string
	sig: string
}

// =========================================================================
// Named refusals
// =========================================================================

export const ARENA_CARRIER_REFUSAL_BAD_KIND = 'carrier.bad_kind' as const
export const ARENA_CARRIER_REFUSAL_BAD_SIGNATURE = 'carrier.bad_signature' as const
export const ARENA_CARRIER_REFUSAL_BAD_SCHEMA = 'carrier.bad_schema' as const
export const ARENA_CARRIER_REFUSAL_BAD_CONTENT = 'carrier.bad_content' as const
export const ARENA_CARRIER_REFUSAL_BAD_BID = 'carrier.bad_bid' as const
export const ARENA_CARRIER_REFUSAL_BAD_OUTCOME = 'carrier.bad_outcome' as const
export const ARENA_CARRIER_REFUSAL_BAD_PROOFS = 'carrier.bad_proofs' as const
export const ARENA_CARRIER_REFUSAL_BAD_PROOF = 'carrier.bad_proof' as const
export const ARENA_CARRIER_REFUSAL_BAD_SIG = 'carrier.bad_sig' as const
export const ARENA_CARRIER_REFUSAL_TOO_MANY_PROOFS = 'carrier.too_many_proofs' as const

export type ArenaSettlementCarrierRefusalName =
	| typeof ARENA_CARRIER_REFUSAL_BAD_KIND
	| typeof ARENA_CARRIER_REFUSAL_BAD_SIGNATURE
	| typeof ARENA_CARRIER_REFUSAL_BAD_SCHEMA
	| typeof ARENA_CARRIER_REFUSAL_BAD_CONTENT
	| typeof ARENA_CARRIER_REFUSAL_BAD_BID
	| typeof ARENA_CARRIER_REFUSAL_BAD_OUTCOME
	| typeof ARENA_CARRIER_REFUSAL_BAD_PROOFS
	| typeof ARENA_CARRIER_REFUSAL_BAD_PROOF
	| typeof ARENA_CARRIER_REFUSAL_BAD_SIG
	| typeof ARENA_CARRIER_REFUSAL_TOO_MANY_PROOFS

export class ArenaSettlementCarrierError extends Error {
	readonly refusal: ArenaSettlementCarrierRefusalName

	constructor(refusal: ArenaSettlementCarrierRefusalName, message: string) {
		super(message)
		this.name = 'ArenaSettlementCarrierError'
		this.refusal = refusal
	}
}

const refuse: (refusal: ArenaSettlementCarrierRefusalName, message: string) => never = (refusal, message) => {
	throw new ArenaSettlementCarrierError(refusal, message)
}

// =========================================================================
// Parsed shapes
// =========================================================================

/** One unblinded settlement proof, exactly the `settleTx.Proofs` element. */
export interface ArenaSettlementProof {
	id: string
	amount: number
	secret: string
	C: string
	dleq: { e: string; s: string; r: string } | null
}

export interface ParsedArenaSettlementCarrier {
	/** The carrier **event id** — the authority this reading is keyed on. */
	eventId: string
	/** The courier, from the event's own pubkey. Never roster-checked. */
	courierPubkey: string
	bid: string
	outcome: 'settle' | 'refund'
	proofs: ArenaSettlementProof[]
	/** The committee signature (identical to 1451's `signature`). */
	signature: string
	/** The proofs as the one receipt output shape (contract §5). */
	outputs: ArenaReceiptOutput[]
	/** `Σ proofs[].amount`. */
	total: number
}

// =========================================================================
// Helpers
// =========================================================================

const HEX64 = /^[0-9a-f]{64}$/
const HEX128 = /^[0-9a-f]{128}$/

/** The chain's `maxOutProofs`: a carrier carries at most 64 proofs. */
export const ARENA_MAX_SETTLEMENT_PROOFS = 64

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
		refuse(ARENA_CARRIER_REFUSAL_BAD_CONTENT, 'content is not valid JSON')
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		refuse(ARENA_CARRIER_REFUSAL_BAD_CONTENT, 'content JSON is not an object')
	}
	return parsed as Record<string, unknown>
}

function parseDleq(value: unknown, label: string): { e: string; s: string; r: string } | null {
	if (value === undefined || value === null) return null
	if (typeof value !== 'object' || Array.isArray(value)) refuse(ARENA_CARRIER_REFUSAL_BAD_PROOF, `${label} dleq is not an object`)
	const record = value as Record<string, unknown>
	if (typeof record.e !== 'string' || typeof record.s !== 'string' || typeof record.r !== 'string') {
		refuse(ARENA_CARRIER_REFUSAL_BAD_PROOF, `${label} dleq is not a complete e/s/r triple`)
	}
	return { e: record.e, s: record.s, r: record.r }
}

function parseSettlementProof(entry: unknown, index: number): ArenaSettlementProof {
	const label = `proofs[${index}]`
	if (typeof entry !== 'object' || entry === null || Array.isArray(entry))
		refuse(ARENA_CARRIER_REFUSAL_BAD_PROOF, `${label} is not an object`)
	const record = entry as Record<string, unknown>
	if (typeof record.id !== 'string' || record.id.length === 0) refuse(ARENA_CARRIER_REFUSAL_BAD_PROOF, `${label} carries no keyset id`)
	if (typeof record.amount !== 'number' || !Number.isSafeInteger(record.amount) || record.amount <= 0) {
		refuse(ARENA_CARRIER_REFUSAL_BAD_PROOF, `${label} amount is not a positive integer`)
	}
	if (typeof record.secret !== 'string' || record.secret.length === 0) refuse(ARENA_CARRIER_REFUSAL_BAD_PROOF, `${label} carries no secret`)
	if (typeof record.C !== 'string' || record.C.length === 0) refuse(ARENA_CARRIER_REFUSAL_BAD_PROOF, `${label} carries no C`)
	return { id: record.id, amount: record.amount, secret: record.secret, C: record.C, dleq: parseDleq(record.dleq, label) }
}

/**
 * One settlement proof as the shared receipt output shape: the recipient is the
 * P2PK lock's `data` (contract §5), `null` — never a throw — when the secret is
 * not a readable P2PK condition, so the claim selection refuses it by name.
 */
function toReceiptOutput(proof: ArenaSettlementProof): ArenaReceiptOutput {
	let recipient: string | null = null
	try {
		recipient = getAuctionP2pkLockPubkeyFromSecret(proof.secret)
	} catch {
		recipient = null
	}
	const dleq: ArenaReceiptDleq | null = proof.dleq === null ? null : { e: proof.dleq.e, s: proof.dleq.s, r: proof.dleq.r }
	return { recipient, amount: proof.amount, id: proof.id, secret: proof.secret, C: proof.C, dleq }
}

// =========================================================================
// The parser
// =========================================================================

/**
 * Parse one kind-1452 settlement carrier. Verifies the event's own signature
 * (fail closed on unauthenticated content), then the schema, the bid/outcome,
 * the proof list (1..64 proofs) and the committee signature's shape. There is
 * **no anchor and no roster**: a carrier's authority is `sig` + the proofs.
 */
export function parseArenaSettlementCarrierEvent(event: ArenaSettlementCarrierEventLike): ParsedArenaSettlementCarrier {
	if (event.kind !== ARENA_SETTLEMENT_CARRIER_KIND) {
		refuse(ARENA_CARRIER_REFUSAL_BAD_KIND, `expected kind ${ARENA_SETTLEMENT_CARRIER_KIND}, got ${event.kind}`)
	}

	if (typeof event.sig !== 'string' || event.sig.length === 0)
		refuse(ARENA_CARRIER_REFUSAL_BAD_SIGNATURE, 'carrier event carries no signature')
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
	if (!verified) refuse(ARENA_CARRIER_REFUSAL_BAD_SIGNATURE, 'carrier event signature does not verify')

	const content = parseContentObject(event.content)
	if (content.schema !== ARENA_SETTLEMENT_CARRIER_SCHEMA) {
		refuse(ARENA_CARRIER_REFUSAL_BAD_SCHEMA, `content.schema must be ${JSON.stringify(ARENA_SETTLEMENT_CARRIER_SCHEMA)}`)
	}

	if (typeof content.bid !== 'string' || !HEX64.test(content.bid)) refuse(ARENA_CARRIER_REFUSAL_BAD_BID, 'content.bid is not 32-byte hex')
	const tagBid = tagValue(event.tags, 'bid')
	if (tagBid !== null && tagBid.toLowerCase() !== content.bid.toLowerCase()) {
		refuse(ARENA_CARRIER_REFUSAL_BAD_BID, `tag bid ${tagBid} != content bid ${content.bid}`)
	}

	if (content.outcome !== 'settle' && content.outcome !== 'refund') {
		refuse(ARENA_CARRIER_REFUSAL_BAD_OUTCOME, `content.outcome ${JSON.stringify(content.outcome)} is not settle|refund`)
	}
	const tagOutcome = tagValue(event.tags, 'outcome')
	if (tagOutcome !== null && tagOutcome !== content.outcome) {
		refuse(ARENA_CARRIER_REFUSAL_BAD_OUTCOME, `tag outcome ${tagOutcome} != content outcome ${content.outcome}`)
	}

	if (typeof content.sig !== 'string' || !HEX128.test(content.sig)) refuse(ARENA_CARRIER_REFUSAL_BAD_SIG, 'content.sig is not 64-byte hex')

	const rawProofs = content.proofs
	if (!Array.isArray(rawProofs) || rawProofs.length === 0)
		refuse(ARENA_CARRIER_REFUSAL_BAD_PROOFS, 'content.proofs is empty or not an array')
	if (rawProofs.length > ARENA_MAX_SETTLEMENT_PROOFS) {
		refuse(
			ARENA_CARRIER_REFUSAL_TOO_MANY_PROOFS,
			`a carrier carries at most ${ARENA_MAX_SETTLEMENT_PROOFS} proofs, got ${rawProofs.length}`,
		)
	}
	const proofs = rawProofs.map((proof, index) => parseSettlementProof(proof, index))
	const outputs = proofs.map(toReceiptOutput)
	const total = proofs.reduce((sum, proof) => sum + proof.amount, 0)

	return {
		eventId: event.id,
		courierPubkey: event.pubkey,
		bid: content.bid.toLowerCase(),
		outcome: content.outcome,
		proofs,
		signature: content.sig,
		outputs,
		total,
	}
}

/** Whether an event parses, without throwing. */
export function isVerifiedArenaSettlementCarrierEvent(event: ArenaSettlementCarrierEventLike): boolean {
	try {
		parseArenaSettlementCarrierEvent(event)
		return true
	} catch {
		return false
	}
}

/** The dedupe identity of a carrier: `(bid, outcome)`. One move, however carried. */
export const settlementCarrierMoveKey = (carrier: Pick<ParsedArenaSettlementCarrier, 'bid' | 'outcome'>): string =>
	`${carrier.bid}\u0000${carrier.outcome}`

/**
 * Reduce parsed carriers to one per `(bid, outcome)` — the same move may be
 * carried by several couriers — keeping the lexically lowest event id so the
 * choice is deterministic.
 */
export function dedupeArenaSettlementCarriers(carriers: readonly ParsedArenaSettlementCarrier[]): ParsedArenaSettlementCarrier[] {
	const byKey = new Map<string, ParsedArenaSettlementCarrier>()
	for (const carrier of carriers) {
		const key = settlementCarrierMoveKey(carrier)
		const prior = byKey.get(key)
		if (prior === undefined || carrier.eventId.localeCompare(prior.eventId) < 0) byKey.set(key, carrier)
	}
	return [...byKey.values()]
}

/**
 * The parsed carriers that answer one `(bid, outcome)` and are addressed to this
 * wallet key — a claim candidate the existing receipt plan can consume.
 */
export function selectArenaSettlementCarriersForMove(
	carriers: readonly ParsedArenaSettlementCarrier[],
	bid: string,
	outcome: 'settle' | 'refund',
): ParsedArenaSettlementCarrier[] {
	return carriers.filter((carrier) => carrier.bid.toLowerCase() === bid.toLowerCase() && carrier.outcome === outcome)
}
