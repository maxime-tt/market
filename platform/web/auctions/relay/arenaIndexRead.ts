/**
 * `arenaIndexRead.ts` — the platform-side seam between the RabbitHole auction
 * **lots index** and the arena list surfaces.
 *
 * ## Why this is separate from `auctionSurfacesRead.ts`
 *
 * `auctionSurfacesRead.ts` consumes a **relay read** and projects it into
 * `ArenaAuctionSnapshot` / `ArenaAuctionView`, because a relay answer is a
 * stream of raw events that must be decoded, deduped and health-checked before
 * anything may be stated about it. The lots index is the opposite shape: it
 * aggregates at ingest and answers ONE frame of already-settled summary rows
 * (`AuctionSummary`). There is nothing to decode and nothing to stream, so the
 * only work left here is the projection those rows need to become the card model
 * the surfaces already render — plus the provider gate that decides whether this
 * source is used at all.
 *
 * ## The provider gate, and why it is read here and not at import
 *
 * `getAuctionSearchProvider()` is a boot-time switch: `boot.ts` /
 * `publicConfigQuery.ts` apply the host's `/api/config` payload through
 * `applyAuctionSearchConfig`, which is a no-op when the host publishes no
 * `auctionsSearch` block. Reading it **per render** (not capturing it at module
 * load) is what makes an instance deployed before the index existed behave
 * exactly as before: nothing is mounted, the provider stays `local`, and
 * {@link isAuctionIndexEnabled} answers `false`.
 *
 * ## What the index cannot say, and therefore what the card does not claim
 *
 * `AuctionSummary` carries the aggregate the service built at ingest —
 * `coordinate`, `seller`, `title`, `imageUrl`, `startingBid`, `topBidTotal`,
 * `bidCount`, `admittedCount`, `createAdmitted` (the discovery gate, folded from
 * kind-1449 `arena.createadmit.v1`), `endsAt` (the **committed** end), the
 * create-derived end, the verdict outcome and its count, and the relays the lot
 * was seen on. It does **not** carry per-bid rows, per-bidder positions, the
 * create-admission event itself, or a relay health answer. So the card this
 * module builds states only what the index stated:
 *
 *   - `bidsWithoutAmount` is `0` — the service aggregated amounts at ingest and
 *     carries no "unreadable amount" count, so this projection cannot invent one;
 *   - `validatorCount` is `0` — the index carries a verdict **count**, not the
 *     distinct validator keys;
 *   - `divergent` is `false` — divergence is a property of two relay answers, and
 *     the index is one answer;
 *   - `committedEndHeight` / `committedEndOrdinal` are `null` — the index states
 *     the committed **end time**, not the anchored height or the extension ordinal.
 *
 * The one gate the card does apply is the discovery rule every public surface
 * already applies (`followedAuctionViews` on the relay side): a coordinate the
 * chain has not admitted is not a discovery result. The index states that as
 * `createAdmitted` — the chain's own acceptance of the lot's **create** — so a
 * hit whose lot is not create-admitted is dropped rather than rendered as a lot
 * nobody accepted. (`admittedCount` is *bid* admission, a different fact, and is
 * `0` for a normal open lot with no bids yet.)
 */

import { auctionSearchQueryOptions, getAuctionSearchProvider } from '@platform/web/browse/auctionSearchQuery'
import type { AuctionSummary } from '@platform/web/browse/rabbitholeAuctionsClient'
import { useQuery } from '@tanstack/react-query'
import type { ArenaAuctionCardModel, ArenaAuctionPhase, ArenaRelayCounts, ArenaSurfaceStatus } from '@sdk/commerce/auctions/arena'

/** Whether the lots index is the configured source for auction list surfaces. */
export function isAuctionIndexEnabled(): boolean {
	return getAuctionSearchProvider() === 'rabbithole'
}

/**
 * The page size a list surface asks the index for: the service's own maximum
 * (`RABBITHOLE_AUCTIONS_LIMITS.maxLimit`). A discovery list wants every lot it
 * can get in one frame; the index streams a single summary frame, so a larger
 * page is a larger frame, not more round trips.
 */
export const AUCTION_INDEX_LIST_LIMIT = 100

/**
 * The card phase from the index's end and the client clock.
 *
 * The index states no phase; it states ends. `null` is `unknown`, never
 * `ended`: a lot with no stated end has no position in time, and "ended" would
 * be a claim about a clock nobody stated. The committed end is preferred
 * (`hit.endsAt`) and the create-derived end is the fallback, exactly the order
 * `auctionEndsAt` uses on the relay side.
 */
export function indexCardPhase(endsAt: number | null, now: number): ArenaAuctionPhase {
	if (endsAt === null) return 'unknown'
	return now < endsAt ? 'open' : 'ended'
}

/**
 * `1440:<seller>:<d>` → its `d` tag.
 *
 * The coordinate is the lot's identity and the `d` is the addressable tail; the
 * prefix is stripped against the hit's own `seller` (not a fixed length), so a
 * seller value with a colon in it cannot shift the split. A coordinate that does
 * not carry the expected prefix falls back to the third-and-later segments,
 * which is the same address the rest of the app derives from a coordinate.
 */
export function auctionHitD(hit: AuctionSummary): string {
	const prefix = `1440:${hit.seller}:`
	if (hit.coordinate.startsWith(prefix)) return hit.coordinate.slice(prefix.length)
	return hit.coordinate.split(':').slice(2).join(':')
}

/**
 * One index hit → the list card model, or `null` for a lot discovery must not
 * show — a lot the chain has not **create**-admitted (`createAdmitted`), the
 * same discovery gate every public surface applies (`isFollowedAuction` /
 * `followedAuctionViews` on the relay side). `admittedCount` is *bid* admission
 * and is `0` for a normal open lot, so it must never be the gate.
 */
export function auctionHitToCard(hit: AuctionSummary, now: number): ArenaAuctionCardModel | null {
	if (!hit.createAdmitted) return null
	// The countdown's end: the committed end the chain published, else the
	// create-derived end — the same order `auctionEndsAt` uses on the relay side.
	const endsAt = hit.endsAt ?? hit.createDerivedEndsAt
	return {
		coordinate: hit.coordinate,
		seller: hit.seller,
		d: auctionHitD(hit),
		title: hit.title.trim().length > 0 ? hit.title : null,
		imageUrl: hit.imageUrl,
		startingBid: hit.startingBid,
		topBidTotal: hit.topBidTotal,
		bidCount: hit.bidCount,
		// The index aggregates amounts at ingest; it carries no unreadable-amount
		// count, so this projection states none rather than inventing one.
		bidsWithoutAmount: 0,
		endsAt,
		endSource: hit.endsAt !== null ? 'committed' : hit.createDerivedEndsAt !== null ? 'create-derived' : 'unknown',
		createDerivedEndsAt: hit.createDerivedEndsAt,
		// The index states the committed end time, not its anchor or ordinal.
		committedEndHeight: null,
		committedEndOrdinal: null,
		phase: indexCardPhase(endsAt, now),
		verdict: hit.verdict,
		verdictCount: hit.verdictCount,
		// A verdict count is not a validator count; the index carries no validator keys.
		validatorCount: 0,
		// Divergence is a property of two relay answers; the index is one answer.
		divergent: false,
		relayCount: hit.relaysSeen.length,
	}
}

/** Every hit the index may show as a card, in the index's own order. */
export function auctionHitsToCards(hits: readonly AuctionSummary[], now: number): ArenaAuctionCardModel[] {
	const cards: ArenaAuctionCardModel[] = []
	for (const hit of hits) {
		const card = auctionHitToCard(hit, now)
		if (card !== null) cards.push(card)
	}
	return cards
}

/**
 * The curated lots, in the curator's order, resolved against the index's answer.
 *
 * `hits === null` is the index still reading, so nothing is resolved yet — the
 * strip shows its read state, not an empty answer. A coordinate the index did
 * not return (or returned without an admission) is simply absent: the relay path
 * states that as an `unread` / `unaccepted` / `missing` entry, and the index path
 * — which has only summaries — omits it rather than guessing which it was.
 */
export function featuredCardsFromIndex(
	coordinates: readonly string[],
	hits: readonly AuctionSummary[] | null,
	now: number,
): ArenaAuctionCardModel[] {
	if (hits === null) return []
	const byCoordinate = new Map(auctionHitsToCards(hits, now).map((card) => [card.coordinate, card]))
	const cards: ArenaAuctionCardModel[] = []
	for (const coordinate of coordinates) {
		const card = byCoordinate.get(coordinate)
		if (card !== undefined) cards.push(card)
	}
	return cards
}

/** The index read state a list surface composes from. */
export interface AuctionIndexReadState {
	/** The hits the index returned, or `null` before its first answer. */
	hits: readonly AuctionSummary[] | null
	/**
	 * The read's own state. The index answers all-or-nothing — one summary frame
	 * and a terminal outcome, or a failure — so the only states it can be in are
	 * `loading`, `settled` and `error`; the relay's `incomplete` / `no-relays`
	 * states describe a fan-out the index does not do.
	 */
	status: ArenaSurfaceStatus
	/**
	 * Always `0 / 0`: the index is not a relay fan-out, so there is no relay
	 * health to state. A surface that shows an "N of M relays answered" footnote
	 * shows none for the index, which is the honest reading — no relay was asked.
	 */
	relayHealth: ArenaRelayCounts
}

const EMPTY_INDEX_STATE: AuctionIndexReadState = { hits: null, status: 'loading', relayHealth: { answered: 0, total: 0 } }

export interface AuctionIndexReadOptions {
	/** Page size; defaults to {@link AUCTION_INDEX_LIST_LIMIT}. */
	limit?: number
	/** Index sorts, e.g. `['endsAt:asc']`; omitted → the index's own order. */
	sort?: string[]
}

/**
 * The index read for a list surface.
 *
 * The query is disabled while the provider is `local` (`auctionSearchQueryOptions`
 * owns that gate and re-checks it in `queryFn`), so a surface that mounts this
 * before the switch is applied stays `loading` and dials nothing. The provider is
 * read per render; the switch itself is applied once at boot.
 */
export function useAuctionIndexRead(options: AuctionIndexReadOptions = {}): AuctionIndexReadState {
	const { limit = AUCTION_INDEX_LIST_LIMIT, sort } = options
	const query = useQuery(auctionSearchQueryOptions({ limit, ...(sort && sort.length > 0 ? { sort } : {}) }))

	if (query.isSuccess) {
		return { hits: query.data.auctions, status: 'settled', relayHealth: EMPTY_INDEX_STATE.relayHealth }
	}
	if (query.isError) {
		return { hits: null, status: 'error', relayHealth: EMPTY_INDEX_STATE.relayHealth }
	}
	return EMPTY_INDEX_STATE
}
