/**
 * Auction protocol constants.
 *
 * Two halves, one protocol each:
 *  - the retired `cashu_p2pk_bidder_path_v1` 30408 family (30408 listing,
 *    1023 bid, 1024 settlement, 1025 path release, 30440–30442 validator);
 *  - the arena 1440 series (1440 create, 1441 bid, 1445 verdict), which is the
 *    auction protocol — a lot's coordinate is `1440:<seller>:<d>`.
 *
 * New code reads the 1440 series. The 30408 family's numbers stay exported for
 * the modules that still carry them; nothing may add a new consumer.
 *
 * See AUCTIONS.md for the full spec.
 */

// ---------- Settlement policy --------------------------------------------

/** Value of the auction event's `settlement_policy` tag — see §4.1. */
export const AUCTION_SETTLEMENT_POLICY = 'cashu_p2pk_bidder_path_v1'

/** Value of the auction event's `key_scheme` tag — single supported scheme in v1. */
export const AUCTION_KEY_SCHEME = 'hd_p2pk'

/** Value of the auction event's `auction_type` tag — single supported type in v1. */
export const AUCTION_TYPE_ENGLISH = 'english'

/** Value of the auction event's `currency` tag — single supported currency in v1. */
export const AUCTION_CURRENCY_SAT = 'SAT'

// ---------- Nostr event kinds --------------------------------------------

/**
 * Keep auction kind constants typed as numbers so they work with both
 * nostr-tools events and relay filter builders without importing NDK.
 */
type AuctionKind = number

/** Kind 30408 — auction listing (addressable, seller-signed). §4.1. */
export const AUCTION_KIND = 30408 as AuctionKind

/** Kind 1023 — bid commitment (regular event, bidder-signed). §4.2. */
export const AUCTION_BID_KIND = 1023 as AuctionKind

/** Kind 1024 — settlement (regular event, seller-signed). §4.3.2. */
export const AUCTION_SETTLEMENT_KIND = 1024 as AuctionKind

/** Kind 1025 — path release (regular event, bidder-signed). §4.3.1. */
export const AUCTION_PATH_RELEASE_KIND = 1025 as AuctionKind

/** Kind 30440 — validator bid verdict (parameterized replaceable). §4.4.1. */
export const VALIDATOR_VERDICT_KIND = 30440 as AuctionKind

/** Kind 30441 — validator policy declaration (parameterized replaceable). §4.4.2. */
export const VALIDATOR_POLICY_KIND = 30441 as AuctionKind

/** Kind 30442 — aggregate bidder reputation (parameterized replaceable, optional). §4.4.4. */
export const BIDDER_AGGREGATE_REPUTATION_KIND = 30442 as AuctionKind

// ---------- Floor / curve / clock tolerances -----------------------------

/** Project-level minimum cumulative bid amount. Keeps tiny bids above Cashu mint-fee / proof edge cases. */
export const AUCTION_MIN_BID_SATS = 10

/** Minimum amount any bid-chain leg must lock. Applies to rebid deltas. */
export const AUCTION_MIN_BID_LEG_SATS = AUCTION_MIN_BID_SATS

/**
 * Server-side lag tolerance for the bid floor computation — see §6.1.
 *
 * Validators compute the curve floor at
 * `effective_t = clamp(observed_at - GRACE, end_at, max_end_at)` to
 * absorb relay-propagation latency between the bidder clicking "Bid"
 * and the validator receiving the event. A bidder who delays publishing
 * past this window pays the curve at the actual observed time.
 */
export const BID_FLOOR_TIME_GRACE_SECONDS = 5

/** Default `max_skew_sec` when the auction event omits the tag — §4.1. */
export const DEFAULT_MAX_SKEW_SECONDS = 120

/** Default `auditor_quorum` when the auction event omits the tag — §4.1. */
export const DEFAULT_AUDITOR_QUORUM = 1

/**
 * Default `settlement_grace` (seconds) baked into a freshly-created auction event, and the
 * fallback a client reads when a listing omits the tag. Per-auction grace is authoritative at
 * bid time — the bidder reads `settlement_grace` from the auction event itself (§4.1) — so this
 * constant only seeds the default; quick-settle dev fixtures override to a much shorter value
 * (see `scripts/seed.ts`).
 *
 * 7200s (2 h) gives the seller a comfortable window to publish the kind-1024 settlement after
 * bidding closes, without locking losers' capital unreasonably long.
 */
export const AUCTION_SETTLEMENT_GRACE_DEFAULT_SECONDS = 7200

/**
 * Default ratio of `settlement_grace` after which validators emit
 * `griefed_pending_fallback` if no path release has arrived. The seller
 * uses this signal to start offering the bid to second-highest.
 * Numerator/denominator: emit at `max_end_at + settlement_grace / 2`.
 */
export const FALLBACK_DELAY_NUMERATOR = 1
export const FALLBACK_DELAY_DENOMINATOR = 2

// ---------- HD path entropy ----------------------------------------------

/**
 * Number of non-hardened levels in a bidder-generated derivation path —
 * §5.5. Five levels × 31 random bits = ~155 bits of entropy, which makes
 * brute-forcing the path from `(p2pk_xpub, child_pubkey)` infeasible.
 */
export const AUCTION_PATH_HD_DEPTH = 5

/** Max value for a single non-hardened BIP-32 index (2^31 − 1). */
export const AUCTION_PATH_HD_MAX_INDEX = 0x7fffffff

// ---------- Auction event tag set ----------------------------------------

/**
 * Single-value tags that MUST NOT change once the auction is first
 * published. The seller may publish updates to a listing, but updates touching
 * any of these are rejected by compliant clients and validators — §4.1.
 */
export const AUCTION_IMMUTABLE_SINGLE_TAGS = [
	'auction_type',
	'start_at',
	'end_at',
	'currency',
	'price',
	'starting_bid',
	'bid_increment',
	'reserve',
	'key_scheme',
	'p2pk_xpub',
	'max_end_at',
	'settlement_grace',
	'min_bid_curve',
	'settlement_policy',
	'schema',
	'auditor_quorum',
	'max_skew_sec',
	'fallback_delay_sec',
] as const

/** Multi-value tags that MUST NOT change once the auction is first published. */
export const AUCTION_IMMUTABLE_MULTI_TAGS = ['mint', 'auditors'] as const

/** Tag name used by bid + settlement events to reference the auction's root event id. */
export const AUCTION_ROOT_EVENT_ID_TAG = 'auction_root_event_id'

// ---------- Settlement statuses ------------------------------------------

/** Bid `status` tag values considered "live" / counted by validators. */
export const ACTIVE_AUCTION_BID_STATUSES = new Set(['locked', 'accepted', 'active', 'unknown'])

/** kind-1024 settlement statuses — §4.3.2. */
export type AuctionSettlementStatus = 'settled' | 'reserve_not_met' | 'cancelled' | 'griefed_no_fallback'

/** kind-1025 path release reasons — §4.3.1. */
export type PathReleaseReason = 'settlement' | 'fallback_settlement' | 'voluntary_late'

// ---------- Validator verdict taxonomy — §4.4.3 ---------------------------

/** All possible `claim` values a validator may emit on a kind-30440 verdict. */
export const VALIDATOR_CLAIMS = [
	// transient (replaced as bid progresses)
	'valid_bid_placed',
	'bid_invalid',
	'bid_pending_review',
	// post-close (terminal-ish)
	'won_pending_settlement',
	'lost_pending_refund',
	'settled_promptly',
	'settled_late',
	'griefed',
	'griefed_pending_fallback',
	'fraudulent_bid',
	'cancelled',
] as const

export type ValidatorClaim = (typeof VALIDATOR_CLAIMS)[number]

/**
 * Verdict claims that confirm a bid as valid (per AUCTIONS.md §4.4.3).
 * Shared by the validator publisher (Fix 3: suppress late_arrival
 * downgrades of a prior confirm) and the client quorum screen
 * (`computeValidatedBids`). Kept here so both sides agree on the set.
 */
export const VALIDATOR_CONFIRM_CLAIMS: ReadonlySet<ValidatorClaim> = new Set<ValidatorClaim>(['valid_bid_placed', 'won_pending_settlement'])

/** Verdict claims that condemn a bid as invalid. */
export const VALIDATOR_CONDEMN_CLAIMS: ReadonlySet<ValidatorClaim> = new Set<ValidatorClaim>(['bid_invalid', 'fraudulent_bid'])

/**
 * Standardised machine codes for `bid_invalid` / negative verdicts — §4.4.3.
 * Validators MAY emit additional implementation-specific reasons; compliant
 * clients SHOULD show unknown reasons verbatim rather than ignoring them.
 *
 * The eight relay/admission abuse codes below are forward-declared vocabulary.
 * The current subscriber refuses those events before verdict state exists and
 * reports them only through operator logs; no kind-30440 producer emits them.
 */
export const VALIDATOR_REASONS = [
	// time-window
	'pre_start',
	'post_end',
	'late_arrival',
	'timestamp_skew',
	// relay/admission abuse controls
	'event_too_large',
	'too_many_tags',
	'bid_payload_too_large',
	'too_many_lock_secrets',
	'invalid_bid_nonce',
	'duplicate_bid_nonce',
	'rate_limited',
	'too_many_tracked_bids',
	// Additional forward declarations for future policy rules.
	'too_many_invalid_attempts',
	'validator_policy_rejected',
	// amount — ADR-0012 Phase 1: the absolute floor is the ONLY
	// amount-based validity check. `under_increment` and `under_curve`
	// are retired: the minimum increment and the anti-snipe curve are
	// selection-time / advisory concerns, never verdict inputs.
	'below_starting_bid',
	// mint / token
	'unsupported_mint',
	'bad_lock',
	'bad_proof_y',
	'dleq_invalid',
	'proof_spent',
	'proof_missing',
	// signature / structure
	'signature_invalid',
	// policy (validator-subjective)
	'relatr_below_threshold',
	'on_blacklist',
	'account_too_young',
	'nip05_unverified',
	'kyc_not_attested',
	'outside_validator_jurisdiction',
] as const

export type ValidatorReason = (typeof VALIDATOR_REASONS)[number]

/** Canonical definition lives with the NUT-7 client, not the auction protocol. */
export type { Nut7ProofState } from '../payments/cashu/nut7'

// ---------- Schema markers -----------------------------------------------

export const AUCTION_SCHEMA_TAG = 'auction_v1'
export const VALIDATOR_POLICY_SCHEMA_TYPE = 'auction_validator_policy_v1'
export const BIDDER_AGGREGATE_SCHEMA_TYPE = 'auction_bidder_aggregate_v1'

// ---------- d-tag prefixes -----------------------------------------------

/** d-tag prefix for validator policy events (kind 30441). */
export const VALIDATOR_POLICY_D_PREFIX = 'policy:auction'

// =========================================================================
// Arena 1440-series kinds — the auction protocol (`plebeian-arena-auctions`).
//
// 1440 create, 1441 bid, 1445 verdict are THE auction kinds. The
// `cashu_p2pk_bidder_path_v1` 30408 family above is the retired predecessor:
// nothing new may be published under it and no new code may depend on its
// numbers, so a lot's coordinate is `1440:<seller>:<d>` everywhere.
//
// The change is also a transport change. The arena is chain-backed
// (CometBFT) with Nostr relays as the transport, and its kinds are NIP-01
// *regular* kinds (1000–9999) so a khatru relay stores them and replays them on
// subscription. The ephemeral range was fatal: a khatru relay refuses such an
// EVENT with no live subscriber ("mute: no one was listening for this") and does
// not buffer it.
//
// Frozen in, and only in:
//   notes/DECISION-auction-kinds-and-editable-allowlist.md
//   notes/REPLY-nostr-verdict-contract.md
//
// Every number lives in exactly one place — this block and the
// `ARENA_AUCTION_KINDS` map below.
// =========================================================================

/** Kind 1440 — arena auction create / root (regular, seller-signed). The POC's `KindCreate`. */
export const ARENA_AUCTION_CREATE_KIND = 1440 as AuctionKind

/** Kind 1441 — arena bid (regular, bidder-signed). */
export const ARENA_AUCTION_BID_KIND = 1441 as AuctionKind

/** Kind 1442 — arena auction chat. NOT ours: the POC already uses it; never reuse for anything of ours. */
export const ARENA_AUCTION_CHAT_KIND = 1442 as AuctionKind

/** Kind 1443 — arena refund (regular, renumbered out of the ephemeral range). */
export const ARENA_AUCTION_REFUND_KIND = 1443 as AuctionKind

/** Kind 1444 — arena settle (regular, renumbered out of the ephemeral range). */
export const ARENA_AUCTION_SETTLE_KIND = 1444 as AuctionKind

/** Kind 1445 — validator verdict / outcome (regular). Anchor (height + block_hash) is MANDATORY. */
export const ARENA_VERDICT_KIND = 1445 as AuctionKind

/** Kind 1446 — funding abort (regular, renumbered out of the ephemeral range). */
export const ARENA_FUNDING_ABORT_KIND = 1446 as AuctionKind

/** Kind 1447 — periodic state commitment (regular). Anchor (height + app_hash) is MANDATORY. */
export const ARENA_STATE_COMMITMENT_KIND = 1447 as AuctionKind

/** Kind 1448 — validator-committed escrow params (regular). Anchor (height + app_hash) is MANDATORY. */
export const ARENA_PARAMS_KIND = 1448 as AuctionKind

/**
 * Kind 1449 — the lot's **committed end** (`arena.lot.v1`), published by the
 * validator that committed the bid which moved it, **while the lot is still
 * open**. Anchor (height + block_hash) is MANDATORY; the `extensions` field is
 * the per-bid ORDINAL, never the lot's running count.
 */
export const ARENA_LOT_STATE_KIND = 1449 as AuctionKind

/** Kind 1450 — a **create** the chain refused (`arena.refused.v1`), with the chain's own reason. Anchor (height + block_hash) is MANDATORY. */
export const ARENA_REFUSED_KIND = 1450 as AuctionKind

/**
 * Kind 1451 — the committee (FROST) signature over one committed outcome's
 * `SIG_ALL` digest (`arena.committee_signature.v1`), published by the elected
 * coordinator validator under its own verdict key. Anchor (height + hash of a
 * committed block) is MANDATORY. This is what lets anyone (facilitator, or the
 * recipient's wallet) execute the committed swap at the mint.
 */
export const ARENA_COMMITTEE_SIGNATURE_KIND = 1451 as AuctionKind

/**
 * Kind 1452 — a carried settlement transaction (`arena.settlement.v1`), signed
 * by any key (the courier). **No anchor**: the chain's acceptance is the
 * `settle:` transaction the carrier commits. It carries the unblinded results
 * of the committed swap and the committee signature.
 */
export const ARENA_SETTLEMENT_CARRIER_KIND = 1452 as AuctionKind

/**
 * The arena 1440-series kinds in one frozen record — the single place the
 * numbers are written, so a future renumber is one edit. Matches the
 * "one exported map" rule in the decision note.
 */
export const ARENA_AUCTION_KINDS = {
	create: ARENA_AUCTION_CREATE_KIND,
	bid: ARENA_AUCTION_BID_KIND,
	chat: ARENA_AUCTION_CHAT_KIND,
	refund: ARENA_AUCTION_REFUND_KIND,
	settle: ARENA_AUCTION_SETTLE_KIND,
	verdict: ARENA_VERDICT_KIND,
	fundingAbort: ARENA_FUNDING_ABORT_KIND,
	stateCommitment: ARENA_STATE_COMMITMENT_KIND,
	params: ARENA_PARAMS_KIND,
	lotState: ARENA_LOT_STATE_KIND,
	refused: ARENA_REFUSED_KIND,
	committeeSignature: ARENA_COMMITTEE_SIGNATURE_KIND,
	settlementCarrier: ARENA_SETTLEMENT_CARRIER_KIND,
} as const

export type ArenaAuctionKind = (typeof ARENA_AUCTION_KINDS)[keyof typeof ARENA_AUCTION_KINDS]

// ---------- Arena content schemas (frozen wire contract) ------------------

/** `schema` value inside a kind-1445 verdict's JSON content. */
export const ARENA_VERDICT_SCHEMA = 'arena.verdict.v1'

/** `schema` value inside a kind-1447 state commitment's JSON content. */
export const ARENA_STATE_COMMITMENT_SCHEMA = 'arena.statecommit.v1'

/** `schema` value inside a kind-1443 refund-receipt event's JSON content. */
export const ARENA_REFUND_SCHEMA = 'arena.refund.v1'

/** `schema` value inside a kind-1444 settle-receipt event's JSON content. */
export const ARENA_SETTLE_SCHEMA = 'arena.settle.v1'

/** `schema` value inside a kind-1448 escrow-params event's JSON content. */
export const ARENA_PARAMS_SCHEMA = 'arena.params.v1'

/** `schema` value inside a kind-1449 lot-state (committed end) event's JSON content. */
export const ARENA_LOT_SCHEMA = 'arena.lot.v1'

/**
 * `schema` value inside a kind-1449 **bid-admission** event's JSON content — the
 * chain's own record that it ADMITTED one bid (R4). Kind 1449 carries **two**
 * schemas (`arena.lot.v1`, a lot's committed end; `arena.bidadmit.v1`, a single
 * bid's admission), so a reader dispatches on `content.schema`, never on the
 * kind alone. Chain side: `~/work/wt-validator` `chain/lotevents.go`
 * (`BidAdmitSchema`, `BuildBidAdmitEvent`, `ParseBidAdmitEvent`).
 */
export const ARENA_BID_ADMIT_SCHEMA = 'arena.bidadmit.v1'

/**
 * `schema` value inside a kind-1449 **create-admission** event's JSON content —
 * the chain's own record that it **accepted** one create (the positive twin of
 * the kind-1450 refusal). Kind 1449 carries **three** schemas (`arena.lot.v1` a
 * lot's committed end, `arena.bidadmit.v1` a bid's admission, `arena.createadmit.v1`
 * a create's acceptance), so a reader dispatches on `content.schema`, never on the
 * kind alone. Anchor (height + block_hash) is MANDATORY; tags `e` = the create's
 * root event id, `auction` = the coordinate, `p` = the signing validator.
 */
export const ARENA_CREATE_ADMIT_SCHEMA = 'arena.createadmit.v1'

/** `schema` value inside a kind-1451 committee-signature event's JSON content. */
export const ARENA_COMMITTEE_SIGNATURE_SCHEMA = 'arena.committee_signature.v1'

/**
 * `schema` value inside a kind-1452 settlement-carrier event's JSON content.
 * Distinct from {@link ARENA_SETTLE_SCHEMA} (the 1444 receipt): the carrier
 * carries the unblinded swap results, the receipt the chain's own record.
 */
export const ARENA_SETTLEMENT_CARRIER_SCHEMA = 'arena.settlement.v1'

/** `schema` value inside a kind-1450 refusal event's JSON content. */
export const ARENA_REFUSED_SCHEMA = 'arena.refused.v1'

/** The only `outcome` values a kind-1445 verdict may carry. */
export const ARENA_VERDICT_OUTCOMES = ['winner', 'reserve_not_met', 'cancelled', 'aborted'] as const

export type ArenaVerdictOutcome = (typeof ARENA_VERDICT_OUTCOMES)[number]
