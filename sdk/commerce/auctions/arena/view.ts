/**
 * `view.ts` — the arena 1440-series **view shapes**: the read-models the auction
 * surfaces render, plus the pure derivation over them. Lifted out of
 * `ui/auction/arena/model.ts` along the layering rule — `sdk/` owns the logic and
 * the *shapes* that logic produces, `ui/` owns what shows up on a screen. These
 * types are what the read produces, so the web read and any other surface share
 * one declaration instead of each re-declaring it. The user-visible copy, the
 * display formatters and the tones stay in the ui module (`ui/auction/arena/model.ts`),
 * because those are what a screen shows, not what the logic produces.
 *
 * These are **plain data**: an auction read by
 * `platform/web/auctions/relay/arenaAuctionRead.ts` through the verified
 * `arenaAuctionRead` adapter, projected into exactly the fields a view can show.
 * `ui/` never sees a relay, an event or a promise (`ui/AGENTS.md:18-28`,
 * `ui/AGENTS.md:120`).
 *
 * ## Why `null` is load-bearing in every one of these shapes
 *
 * The adapter reports what the relay said. A create with no
 * `duration_seconds` has **no end time** — not a zero-length auction. A bid
 * whose `amount` is not a number contributes **no** position — it does not
 * contribute zero. A leg a kind-1443 refund receipt names is dead and
 * contributes no position either; a leg whose liveness the read could not
 * determine (`arenaAuctionRead.ts`) makes its bidder's position **unknown** —
 * not a partial sum, and not a `0`. A verdict that was never published is
 * **unknown**, which is not the same claim as "no outcome". Every `null` below
 * carries that meaning, and the views say so in words rather than rendering a
 * `0`.
 *
 * **Pure: no network, no React, no relay.**
 */

// =========================================================================
// Read state
// =========================================================================

/**
 * The state of the read that produced a surface.
 *
 * Deliberately the same five words the storefront auction block uses
 * (`ui/storefront/blocks/AuctionListBlock.tsx:67-76`), because it is the same
 * read and two vocabularies for one truth is how a page starts lying:
 *
 * - `loading`   — still running; anything shown is what arrived *so far*;
 * - `settled`   — every relay has been accounted for (answered, refused the
 *                 subscription, or unreachable), so an empty result is a verdict;
 * - `incomplete` — the read stopped while some relay had not been heard from at
 *                 all;
 * - `no-relays` — nothing answered; this is not "there is no auction";
 * - `error`     — the read threw, or no host supplied data.
 */
export type ArenaSurfaceStatus = 'loading' | 'settled' | 'incomplete' | 'no-relays' | 'error'

/**
 * Relays that answered, out of the relays the read opened — the summary a
 * surface may state. Named "counts" to keep it distinct from the sdk read's own
 * per-relay `ArenaRelayHealth` (url/status/events/refusals/eose/error), the
 * domain record this is derived from.
 */
export interface ArenaRelayCounts {
	answered: number
	total: number
}

/**
 * An auction's time phase.
 *
 * `unknown` is a real answer, not a fallback: a 1440 that states no
 * `duration_seconds` has no end to compute, and a surface that guessed one
 * would be inventing a deadline the protocol never agreed to.
 *
 * `unaccepted` is the app's **gate**: the chain publishes a create-admission
 * fact (`arena.createadmit.v1`, kind 1449) when it accepts a create, and a lot
 * with no such fact read is **not followed** at all. It is not "ended" (nothing
 * closed), not "open" (nothing may be bid on it) and not `unknown` (which is
 * about the end, not about the chain's word) — so it gets its own word, and the
 * lot's surfaces state which constraint failed.
 */
export type ArenaAuctionPhase = 'open' | 'ended' | 'unknown' | 'unaccepted'

/**
 * Where a lot's displayed end came from. This is the distinction the increment
 * exists for: the create-derived end is what the create states, and the
 * committed end is what the chain has actually committed after a bid moved it.
 */
export type ArenaEndSource = 'committed' | 'create-derived' | 'unknown'

// =========================================================================
// Card
// =========================================================================

/** One auction, as a list card renders it. */
export interface ArenaAuctionCardModel {
	/** `1440:<seller>:<d>`. */
	coordinate: string
	seller: string
	/** The auction's `d` tag; the label of last resort when no title was published. */
	d: string
	title: string | null
	imageUrl: string | null
	startingBid: number | null
	/**
	 * The best **derived** position: bid *deltas* summed per bidder over the
	 * bidder's **live** legs. Not the outcome — the 1445 verdict is the authority
	 * on who won, and the mint is the authority on whether money moved. `null`
	 * when no top can be named: no bids, or a bidder whose position is not known
	 * (a leg's liveness could not be determined) who could be above the best
	 * known one.
	 */
	topBidTotal: number | null
	bidCount: number
	/** Bids whose `amount` was not a finite number, so the positions above are incomplete. */
	bidsWithoutAmount: number
	/**
	 * The end the countdown uses: the **committed end** (kind 1449) when the
	 * chain published one, otherwise the create-derived end
	 * (`root.created_at + duration_seconds`). `null` when neither is known.
	 * {@link ArenaAuctionCardModel.endSource} says which it is — the two must
	 * never be presented as one.
	 */
	endsAt: number | null
	/**
	 * Where {@link ArenaAuctionCardModel.endsAt} came from:
	 * `committed` a kind-1449 the chain published (the end a bid moved to),
	 * `create-derived` the create's own `root.created_at + duration_seconds`,
	 * `unknown` neither. Never blur these: a create-derived end shown as
	 * committed would state a deadline the chain has already moved.
	 */
	endSource: ArenaEndSource
	/**
	 * The create-derived end (`root.created_at + duration_seconds`), or `null`
	 * when the create stated no positive duration. Carried **always**, so a
	 * surface can label the create-derived end as such even when a committed end
	 * overrides it in the countdown.
	 */
	createDerivedEndsAt: number | null
	/** The anchored height of the committed end, or `null` when none was read. */
	committedEndHeight: number | null
	/**
	 * The **per-bid ordinal** of the extension that produced the committed end —
	 * NOT the lot's running count. `null` when no committed end was read, or the
	 * event stated none. Never render as "extended N times".
	 */
	committedEndOrdinal: number | null
	phase: ArenaAuctionPhase
	/** The relay-reported verdict outcome, or `null` when none was read. */
	verdict: string | null
	/** How many verdict events were read — a count of events, never of validators. */
	verdictCount: number
	/** Validators that published at least one verdict — the count a reader actually wants. */
	validatorCount: number
	/** Two relays reported different outcome sets for this auction. A signal, not proof. */
	divergent: boolean
	/** Relays that delivered this auction's events. */
	relayCount: number
}

// =========================================================================
// Detail
// =========================================================================

/**
 * One row of the **V4V split** a create commits (`MERGED-PROTOCOL-SPEC.md` §6):
 * a role (`validator` | `v4v`), the recipient's pubkey, and an integer share of
 * the settle in basis points. The seller receives the remainder
 * (`10000 − Σ allocationBps`, §6).
 */
export interface ArenaV4vSplitRow {
	role: string
	recipientPubkey: string
	allocationBps: number
}

/**
 * The seller's share of a committed split, in bps: `10000 − Σ allocations`,
 * floored at 0 so a malformed over-allocation reads as "no remainder" rather
 * than a negative number.
 */
export function sellerRemainderBps(v4vSplit: readonly ArenaV4vSplitRow[]): number {
	const allocated = v4vSplit.reduce((sum, row) => sum + (Number.isFinite(row.allocationBps) ? row.allocationBps : 0), 0)
	return Math.max(0, 10_000 - allocated)
}

export interface ArenaAuctionBidModel {
	eventId: string
	bidder: string
	createdAt: number
	/** The **delta** this bid added, or `null` when the content carried no readable amount. */
	amount: number | null
	relays: string[]
}

/** One derived per-bidder position. */
export interface ArenaAuctionPositionModel {
	bidder: string
	/**
	 * The sum of the bidder's **live** legs, or `null` when the position is not
	 * known: a leg's liveness could not be determined (the read could not vouch
	 * for the refund receipts it read). `null` is never a `0` — a surface says so
	 * in words (`ARENA_POSITION_UNKNOWN_LABEL`, in the ui module).
	 */
	total: number | null
}

/** One destination of a money receipt, as a surface may state it. */
export interface ArenaReceiptOutputModel {
	/** Compressed wallet pubkey, or `null` when unreadable. */
	recipient: string | null
	amount: number | null
	/** The mint's keyset id, or `null`. */
	id: string | null
}

/**
 * One money receipt (kind 1443 refund / 1444 settle), as a surface renders it.
 *
 * Distinct from {@link ArenaVerdictRow} on purpose: a verdict is a **claim**,
 * a receipt is **money that moved**. The proof secrets (`secret`/`C`/`dleq`)
 * are deliberately absent here — this shape is display only; the claim work
 * reads them from the read adapter's own receipt.
 */
export interface ArenaReceiptModel {
	eventId: string
	/** The 1441 event id whose escrow moved. */
	bidId: string
	outcome: 'refund' | 'settle'
	height: number
	blockHash: string
	settledAt: number | null
	/** The params digest in force — an opaque token, recorded, never a refusal. */
	paramsVersion: string | null
	/** `true` when a held params reading disagrees; `null` when no comparison was possible. */
	paramsVersionMismatch: boolean | null
	outputs: ArenaReceiptOutputModel[]
	/** `Σ out[].amount` over the readable amounts; `null` when none was readable. */
	total: number | null
	/** How many committed destinations the move paid. */
	destinationCount: number
	/** Outputs whose `amount` was unreadable, so `total` is partial when > 0. */
	outputsWithoutAmount: number
}

/** One gallery item: a photo, a recorded video, or a live stream. */
export interface ArenaLotMediaItem {
	type: 'image' | 'video' | 'live'
	url: string
}

/** One auction in full. */
export interface ArenaAuctionDetailModel extends ArenaAuctionCardModel {
	description: string | null
	/**
	 * The whole gallery in display order: the main photo (`imageUrl`) first, then the
	 * create's `media` items. Empty when the lot published no safe image.
	 */
	media: ArenaLotMediaItem[]
	/**
	 * The create's published `min_increment` in sats, or `null` when the create
	 * stated none. This is a **create term** — a suggested step and a display
	 * fact — **not** the raise rule: the chain derives the required raise from
	 * {@link minIncrementBps} and does not use this field for it.
	 */
	minIncrement: number | null
	/**
	 * The **effective** `min_increment_bps` the chain enforces at bid admission
	 * (`Params.MinIncrementBps`, carried by the kind-1448 params event as
	 * `min_increment_bps`): the required raise on a top is
	 * `top + arenaRequiredRaise(top, minIncrementBps)`. `null` when the params
	 * have **not** been read — the floor then refuses rather than inventing a
	 * raise (see `bid-rules.ts` `arenaBidFloor`).
	 */
	minIncrementBps: number | null
	/** `fixed` | `antisnipe`, or `null` when the create stated no mode. */
	mode: string | null
	/**
	 * The anti-snipe window in seconds. On an `antisnipe` lot an accepted bid
	 * inside the window pushes the end to `now + windowSec`; there is no cap and
	 * no hard end. `null` when the create stated none.
	 */
	windowSec: number | null
	/** The lot's stated duration in seconds; `null` when the create stated none. */
	durationSec: number | null
	/** The seller's wallet key the settle locks value to; `null` when unstated. */
	sellerWallet: string | null
	/** The committed V4V split (§6), or `null` when the create stated none. */
	v4vSplit: ArenaV4vSplitRow[] | null
	/** How many 1440 versions exist — accepted or not. A display aid, never a count of edits accepted. */
	versions: number
	/** The first 1440 for `(seller, d)`; bids bind to this id, not to a version. */
	rootEventId: string
	/** The latest version that passed the immutable check. */
	canonicalEventId: string
	/** The root's `created_at` — when the auction started, as opposed to when it was last edited. */
	rootCreatedAt: number
	bids: ArenaAuctionBidModel[]
	positions: ArenaAuctionPositionModel[]
	/**
	 * The auction's money receipts (kinds 1443/1444), earliest anchored height
	 * first. A verdict is a claim; these are money that moved.
	 */
	receipts: ArenaReceiptModel[]
	/**
	 * The earliest refund height per bidder pubkey, for a position line. A bidder
	 * with no refund receipt is absent — a missing receipt is *no receipt read*,
	 * never a `null` height on the position.
	 */
	refundsByBidder: Record<string, number>
	/**
	 * The earliest anchored refund height per **bid event id** (the receipt's
	 * `bidId`). A refund receipt names one bid event, not a bidder: it voids that
	 * leg only, so a bidder with a refunded leg and a live leg keeps the pill on
	 * the refunded row alone. Absent means no refund receipt names that bid.
	 */
	refundsByBid: Record<string, number>
	/** The lot-level settle: the earliest-anchored 1444, or `null` when none was read. */
	settleReceipt: ArenaReceiptModel | null
	/**
	 * The chain's refusal of this lot's **create** (a kind-1450 naming the root
	 * create's event id), with the chain's own reason verbatim, or `null` when
	 * the chain did not refuse it (or no 1450 was read). A surface that shows
	 * this must state the chain's words, never "not found".
	 */
	createRefusal: ArenaCreateRefusalModel | null
	/**
	 * The chain's **acceptance** of this lot's create (kind 1449,
	 * `arena.createadmit.v1`) — the fact the app follows a lot on. `accepted:
	 * false` is *no acceptance read*: the surfaces say "still reading", never
	 * "accepted" and never "refused". Only an accepted lot offers anything that
	 * moves money.
	 */
	acceptance: ArenaCreateAcceptanceModel
	/**
	 * The chain's refusals of this lot's **bids**, keyed by the refused bid's
	 * event id, with the chain's own reason verbatim.
	 *
	 * A bid is named here only when the chain refused it **at delivery** (the
	 * late family, the block-time locktime floor, a duplicate). A bid refused at
	 * admission is discarded in `CheckTx` and leaves no record, so an absent
	 * entry is *no refusal read* — never "accepted", and never a reason invented
	 * for it (owner ruling, `notes/DECISION-2026-11-18-refused-bids-are-not-committed.md`).
	 */
	bidRefusals: Record<string, ArenaCreateRefusalModel>
	/**
	 * The chain's **admissions** of this lot's bids (kind 1449,
	 * `arena.bidadmit.v1`), keyed by the admitted bid's event id. This is the one
	 * map a bid submission consults to know the chain took the bid, and it carries
	 * the chain's own `position`/`highBid` at the bid's height.
	 *
	 * An absent entry is *no admission read* — never "the chain rejected it". The
	 * chain publishes nothing about a leg it never admitted or one it immediately
	 * outbid (`~/work/wt-validator` `docs/ADDITIVE-REBID-2026-11-19-RESULT.md` §2),
	 * so the absence is a fact about what the chain published, not a verdict.
	 */
	admissions: Record<string, ArenaBidAdmissionModel>
}

/** The chain's refusal of a create, as a surface may state it. */
export interface ArenaCreateRefusalModel {
	/** The chain's own reason, verbatim — never invented, never re-worded. */
	reason: string
	/** The anchored height the refusal names. */
	height: number
	/** The refusal event's id. */
	refusalEventId: string
}

/**
 * The chain's **acceptance** of this lot's create (kind 1449,
 * `arena.createadmit.v1`), as a surface may state it, or the absence of one.
 *
 * `accepted === false` is *no acceptance read*: the chain has published no
 * create-admission fact this read saw. It is **not** a refusal — that is
 * {@link ArenaAuctionDetailModel.createRefusal}, in the chain's own words — and
 * it is **not** an acceptance. Absent facts read as "still reading", never as
 * either.
 */
export interface ArenaCreateAcceptanceModel {
	/** The chain published a create-admission fact this read delivered for this lot. */
	accepted: boolean
	/** The height the chain states it accepted the create at, or `null` while none was read. */
	acceptedHeight: number | null
	/** The create-admission event's id, or `null` while none was read. */
	admitEventId: string | null
}

/**
 * The chain's **admission** of one bid (kind 1449, `arena.bidadmit.v1`), as a
 * surface may state it. This is the one fact that says the chain took the bid;
 * an ACK, a timeout or a `highAmount` is not it.
 *
 * `position` is the position the bid **belongs to** — the sum of its bidder's
 * live legs, and the number the chain's floor was compared against. `highBid` is
 * the leg that set that position (the chain's `Winner` on close); a leg that was
 * alone for a moment carries the position at publication, which a surface can
 * tell apart by `highBid === bidId`.
 */
export interface ArenaBidAdmissionModel {
	/** The admitted bid's event id. */
	bidId: string
	/** The bidder's pubkey. */
	bidder: string
	/** This leg's delta, in sats. */
	amount: number
	/** The position the bid belongs to (≥ `amount`). */
	position: number
	/** The leg that set that position. */
	highBid: string
	/** The bid's own committed height (the anchor). */
	height: number
	/** The anchored block hash. */
	blockHash: string
	/** The admission event's id. */
	eventId: string
	/** The signing validator. */
	validatorPubkey: string
}

// =========================================================================
// Verdict panel
// =========================================================================

/** One published validator verdict, as the panel renders it. */
export interface ArenaVerdictRow {
	/** The signing validator, or `null` when the event carried no `p` tag. */
	validator: string | null
	outcome: string
	/** The anchored height the verdict claims. */
	height: number
	/** The anchored block hash the verdict claims. */
	blockHash: string
	/** `null` when the auction had no bid (no-bid / aborted). */
	bidId: string | null
	/** `null` when no payout exists. A *claim*, not a receipt. */
	payoutTokenSha256: string | null
	/** Always `committed_state` in the frozen contract; surfaced verbatim. */
	derivedFrom: string
}

/** Two relays returned different outcome sets for one auction. */
export interface ArenaVerdictRelayDivergence {
	auctionId: string
	/** Relay url → the distinct outcomes it reports, sorted. */
	byRelay: Record<string, string[]>
}

export interface ArenaVerdictPanelModel {
	auctionId: string
	/**
	 * The lot's phase, from the same end the countdown shows
	 * ({@link ArenaAuctionCardModel.endsAt}). The panel needs it to say *why*
	 * it has no rows: an open lot has no verdict yet because the chain has not
	 * closed it, which is a fact about the lot, not an absence in the read.
	 */
	phase: ArenaAuctionPhase
	rows: ArenaVerdictRow[]
	/** Distinct validator keys among `rows`, ignoring rows with no `p` tag. */
	validatorCount: number
	/** Distinct outcomes among `rows`, sorted. More than one means the validators disagree. */
	outcomes: string[]
	/** Relay-level disagreement, as the read adapter computed it. */
	divergence: ArenaVerdictRelayDivergence | null
}

// =========================================================================
// Chain clock
// =========================================================================

/**
 * How fresh the anchored chain time is, against how far wall clock has moved
 * since it. `unknown` means no chain time arrived at all — never a `0`, never
 * `now`.
 */
export type ArenaChainClockFreshness = 'unknown' | 'fresh' | 'stale'

/**
 * The arena **chain clock**: the anchored chain time the *rules* judge against,
 * with the freshness a surface must show and the refusals it must explain.
 *
 * The clock is a combination of wall time and block time: the route's ticking
 * `now` drives the *display*, and this anchored value drives the *rules* — is
 * the window open, has the end passed, is a lock settleable. It is "as of height
 * N", so it always carries its age; an old time is never presented as now, a
 * missing one is `null` (rendered `unknown`), and a refused (forked or
 * regressive) reading is carried, not silently dropped.
 *
 * Every field is plain data; a surface reads it and says the words.
 */
export interface ArenaChainClockModel {
	/** The anchored chain time (unix seconds), or `null` when none arrived. */
	time: number | null
	/** The height the chain time is anchored at, or `null`. */
	height: number | null
	/** The validator that signed the anchor, or `null`. */
	validatorPubkey: string | null
	/** Every relay that delivered the anchor. */
	relays: string[]
	/** How far wall clock has moved since the anchored time, or `null` when it is unknown. */
	ageSec: number | null
	/** `unknown` (no anchor) | `fresh` (within the threshold) | `stale` (past it). */
	freshness: ArenaChainClockFreshness
	/** The instant the **rules** judge against — the anchored time at the highest *agreed* height, or `null`. */
	rulesTime: number | null
	/** The height the rules time is anchored at, or `null`. */
	rulesHeight: number | null
	/** Heights the clock refused to advance on because relays disagreed (commitmentForks), highest first. */
	refusedHeights: number[]
	/** True when the newest reading would have moved the clock backwards and was refused. */
	regressionRefused: boolean
}

// =========================================================================
// Read-state messages
// =========================================================================

/** A two-part honest message: a short title and the reason under it. */
export interface ReadMessage {
	title: string
	detail: string
}
