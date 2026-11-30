/**
 * platform/web/browse/rabbitholeClient.ts — The RabbitHole search client.
 *
 * The search service answers **one request, one streamed NDJSON response**
 * (handover `notes/HANDOVER-RABBITHOLE-SEARCH.md` §1): a `POST /search` returns
 * `application/x-ndjson`, one JSON object per line. The body must be read as a
 * stream — `await response.json()` fails on a multi-line body. The five frame
 * types, in arrival order:
 *
 *   - `search`   always first; the index hits, rendered immediately
 *   - `relay`    a relay subscription starting (`querying`) or settling
 *                (`answered` / `failed`) — the "why is this partial" signal
 *   - `event`    a full kind-30402 payload, the moment it arrives
 *   - `dropped`  a payload discarded (duplicate / expired), with the reason
 *   - `outcome`  always last; `status` is `"complete"` or `"partial"`
 *
 * RabbitHole **bypasses** the NIP-50 seam gap for list queries: the SDK
 * `EventFilter` has no `search` field, so the local path matches the query in
 * memory. RabbitHole pushes the query to an index and dials the relays for us.
 * This client deliberately lives in `platform/web` and does NOT widen
 * `sdk/core`'s `EventFilter`.
 *
 * The one rule that must not be flattened: a `partial` outcome (a relay failed
 * or timed out) keeps its failed relays in the seam's `pending` array — the
 * relay-failure state the Browse UI already renders (`RelayIndicator`'s pending
 * breakdown) — never in `eose`, and never dropped.
 */

import {
	collapseProductFamilyEvents,
	isProductFamilyEvent,
	mapProduct,
	browseProductHref,
	type BrowseProduct,
	type BrowseSearchResult,
	type BrowseSearchRow,
	type BrowseSearchScope,
	type RelayStat,
	type RelayStatState,
	type UnavailableListing,
	type UnresolvedReason,
} from './browseProductMap'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
// The app's own short-pubkey label, for a seller the index knows no name for.
import { formatPubkeyShort } from '@sdk/core/nostr/pubkeyDisplay'

// ---------------------------------------------------------------------------
// Wire types (the five frame types + the in-stream error frame)
// ---------------------------------------------------------------------------

/**
 * One listing row in the `search` frame: the slim index document, no tags.
 *
 * The `type` marker is required here because a hit is now a UNION — a frame may
 * interleave sellers, collections and categories with its listings, and a row
 * that does not say which it is cannot be rendered.
 */
interface RabbitHoleListingHit {
	type: 'listing'
	coordinate?: string
	event_id?: string
	title?: string
	pubkey?: string
	price_amount?: number
	currency?: string | null
	category_tags?: string[]
	relays_seen?: string[]
	has_image?: boolean
	/**
	 * The listing's first plausible `image` tag URL, as the index restates it.
	 * Absent when the listing has no image the index could state — `has_image`
	 * alone says a photo EXISTS, never which, and that gap is why a card whose
	 * relays never answer kept the art tile.
	 */
	image_url?: string
	created_at?: number
	/**
	 * The index's own verdict on whether the listing is still reachable on the
	 * relays that carried it. ADDITIVE: absent on an older service, in which case
	 * nothing is excluded from the paint for this reason.
	 *
	 * `missing` means the index walked the listing's OWN relays and every one
	 * that ANSWERED has dropped the revision. `unknown` means a relay could not
	 * be asked (or was never dialed), so nothing is known; `reachable` means one
	 * still holds it. Only the literal `'missing'` is read as a mark — a typo, or
	 * a provider's fourth verdict, is not one.
	 */
	reachability?: 'reachable' | 'missing' | 'unknown'
	/** When `reachability` was established, ms since the epoch — the claim's age. */
	reachability_checked_at?: number
}

/**
 * A seller row: a SCOPE, not a listing. It has no `coordinate` and no
 * `event_id`, so it can never be painted as a listing card — it is a heading,
 * a destination (`/profile/<pubkey>`) and the sample of its own listings.
 */
interface RabbitHoleSellerHit {
	type: 'seller'
	pubkey: string
	name: string | null
	display_name: string | null
	/** Listings this seller has in the index. */
	listing_count: number
	/**
	 * DISTINCT products this seller has — one per product family, so a shop's
	 * variations do not inflate it. Absent from an index built before the service
	 * derived it, in which case the row states listings alone.
	 */
	product_count?: number
	/** Coordinates of the listing rows collapsed into this row, best first. */
	grouped_listings?: string[]
	/** How many listing rows were collapsed. */
	grouped_count?: number
	/** The scope's own listings, in index order — the row's sample cards. */
	sample?: RabbitHoleListingHit[]
}

/** A NIP-99 collection: it HAS a coordinate, and the `type` marker is what identifies it. */
interface RabbitHoleCollectionHit {
	type: 'collection'
	coordinate: string
	pubkey: string
	d_tag: string
	title: string
	summary: string | null
	image: string | null
	product_refs: string[]
	sample?: RabbitHoleListingHit[]
}

/** A category scope: a heading and the population the index counted for it. */
interface RabbitHoleCategoryHit {
	type: 'category'
	title: string
	category_top: string
	count: number
	sample?: RabbitHoleListingHit[]
}

/** A brand scope: no listing, no destination, no sample the page renders — so it is not a row. */
interface RabbitHoleBrandHit {
	type: 'brand'
	title: string
	count: number
}

/**
 * One index hit in the `search` frame: a listing, or one of the interleaved
 * scopes. Discriminated on `type`, in the frame's own order.
 */
type RabbitHoleHit = RabbitHoleListingHit | RabbitHoleSellerHit | RabbitHoleCollectionHit | RabbitHoleCategoryHit | RabbitHoleBrandHit

interface RabbitHoleSearchFrame {
	type: 'search'
	configHash?: string
	query?: string
	candidateCount?: number
	/** The interleaved page: listing rows and scope rows share one order. */
	hits?: RabbitHoleHit[]
	/**
	 * The rows the page's diversity caps kept OUT of the page, best-ranked first.
	 * ADDITIVE: `hits` is exactly the page, and this is where the rows a cap
	 * pushed down stay reachable. Only its LENGTH is used here (the footer's
	 * honest "first N of M"); the rows themselves are not rendered.
	 */
	overflow?: unknown[]
	/**
	 * The rows actually in the page — the service states `hits.length`. Kept
	 * because a caller should read the page's own count, not re-derive it.
	 */
	pageRows?: number
	/** The full-set scan could not read the whole index (its `maxTotalHits` cap). */
	truncated?: boolean
	/** How many documents the scan reached; short of `candidateCount` exactly when `truncated`. */
	scanned?: number
	/**
	 * The narrowing options the service derived over the SAME documents the page
	 * was built from — one mechanism for the three dimensions, each value
	 * carrying the exact count of documents in the scanned set that bear it.
	 * ADDITIVE: an older service states none, and a caller then has no buckets
	 * rather than a fabricated one. Validated on read ({@link asBuckets}).
	 */
	buckets?: unknown[]
	searchTimeMs?: number
	candidatesWithHints?: number
}

type RabbitHoleRelayState = 'querying' | 'answered' | 'failed'

interface RabbitHoleRelayFrame {
	type: 'relay'
	relay: string
	state: RabbitHoleRelayState
	reason?: string
}

interface RabbitHoleEventFrame {
	type: 'event'
	sequence?: number
	event?: NostrEventLike
}

interface RabbitHoleDroppedFrame {
	type: 'dropped'
	sequence?: number
	dropped?: string
	id?: string
}

/**
 * One fan-out coordinate the read delivered nothing for, as the service states
 * it. `relays` is every relay hinted for the coordinate (the same set a caller
 * may state beside the reason). Mirrors {@link UnavailableListing} minus the
 * title/href the client derives by restating the index hit.
 */
interface UnresolvedHit {
	coordinate: string
	reason: UnresolvedReason
	relays: string[]
}

interface RabbitHoleOutcome {
	relaysQueried: string[]
	relaysAnswered: string[]
	/**
	 * NOT a `string[]`, however much the name suggests it. The service states each
	 * failure as an OBJECT — `{ relay, reason }` — and declaring it as a string
	 * array here is what let the mistake compile: the array flowed into the seam's
	 * `pending: string[]`, BrowseIndexHost wrapped each entry as
	 * `{ relay: <entry>, status }`, and the relay popover rendered the object as a
	 * React child. That is a crash (React error #31), and it took a click on the
	 * "pending" chip to reach it. Type the wire, not the wish.
	 */
	relaysFailed: Array<{ relay: string; reason?: string }>
	/**
	 * Per-relay status, with the coordinates each relay was asked for and the
	 * products it is a source of. OPTIONAL: an older service does not send it,
	 * and a caller then synthesises the list from `relaysAnswered` /
	 * `relaysFailed` above (never by reading an absent array as "no relays").
	 *
	 * Validated structurally on read ({@link asRelayStats}) for the same reason
	 * `relaysFailed` is typed rather than wished: the wire is untrusted, and one
	 * malformed entry must be dropped, not handed to a renderer.
	 */
	relays?: RelayStat[]
	/**
	 * The fan-out coordinates that produced NO delivered product, with why and
	 * the relays hinted. OPTIONAL: absent on an older service, in which case the
	 * client derives the reason from the index hit's own relay hints.
	 */
	unresolved?: UnresolvedHit[]
	deadlineHit?: boolean
	eventsDelivered?: number
	eventsDeduped?: number
	eventsExpired?: number
	elapsedMs?: number
}

/** The verdict. `partial` means a relay failed or timed out — the delivered events are real but the set is not known to be whole. */
interface RabbitHoleOutcomeFrame {
	type: 'outcome'
	status: 'complete' | 'partial'
	outcome?: RabbitHoleOutcome
}

/** An error that arrives AFTER the stream has started — it is a frame, not an HTTP status. */
interface RabbitHoleErrorFrame {
	type: 'error'
	message?: string
	code?: string
}

/** One line of the NDJSON body; unknown types are ignored, not fatal. */
type RabbitHoleFrame =
	| RabbitHoleSearchFrame
	| RabbitHoleRelayFrame
	| RabbitHoleEventFrame
	| RabbitHoleDroppedFrame
	| RabbitHoleOutcomeFrame
	| RabbitHoleErrorFrame

const FRAME_TYPES: readonly string[] = ['search', 'relay', 'event', 'dropped', 'outcome', 'error']

function isRabbitHoleFrame(value: unknown): value is RabbitHoleFrame {
	if (typeof value !== 'object' || value === null || !('type' in value) || typeof value.type !== 'string') return false
	return FRAME_TYPES.includes(value.type)
}

/** The three relay states, as the wire spells them. */
const RELAY_STATES: readonly string[] = ['answered', 'failed', 'skipped']

/** The three unresolved reasons, as the wire spells them. */
const UNRESOLVED_REASONS: readonly string[] = ['absent', 'unknown', 'no_reachable_relay']

/**
 * The `outcome.relays` array, validated entry by entry.
 *
 * The wire is untrusted and the field is new: a malformed entry is DROPPED
 * rather than handed to a renderer (the crash the untyped `relaysFailed` caused,
 * this time without a compiler's help). `undefined` when the service sent no
 * array at all — the caller then synthesises from `relaysAnswered` /
 * `relaysFailed`, and never reports "0 relays" about a service that simply did
 * not say.
 */
function asRelayStats(value: unknown): RelayStat[] | undefined {
	if (!Array.isArray(value)) return undefined
	const stats: RelayStat[] = []
	for (const entry of value) {
		if (typeof entry !== 'object' || entry === null) continue
		// One cast at the boundary; every field the code then reads is checked.
		const candidate = entry as Partial<RelayStat> & { reason?: unknown; asked?: unknown; products?: unknown }
		if (typeof candidate.relay !== 'string' || typeof candidate.state !== 'string' || !RELAY_STATES.includes(candidate.state))
			continue
		stats.push({
			relay: candidate.relay,
			state: candidate.state as RelayStatState,
			...(typeof candidate.reason === 'string' ? { reason: candidate.reason } : {}),
			...(typeof candidate.asked === 'number' ? { asked: candidate.asked } : {}),
			...(typeof candidate.products === 'number' ? { products: candidate.products } : {}),
		})
	}
	return stats
}

/**
 * The `outcome.unresolved` array, validated the same way. An entry whose reason
 * is not one of the three known words is dropped — a fourth reason is never
 * invented, and a typo must not become one.
 */
function asUnresolvedHits(value: unknown): UnresolvedHit[] | undefined {
	if (!Array.isArray(value)) return undefined
	const hits: UnresolvedHit[] = []
	for (const entry of value) {
		if (typeof entry !== 'object' || entry === null) continue
		const candidate = entry as { coordinate?: unknown; reason?: unknown; relays?: unknown }
		if (typeof candidate.coordinate !== 'string' || typeof candidate.reason !== 'string' || !UNRESOLVED_REASONS.includes(candidate.reason))
			continue
		const relays = candidate.relays
		hits.push({
			coordinate: candidate.coordinate,
			reason: candidate.reason as UnresolvedReason,
			relays: Array.isArray(relays) ? relays.filter((relay): relay is string => typeof relay === 'string') : [],
		})
	}
	return hits
}

/**
 * One narrowing option the frame states: the dimension, the value a caller adds
 * to its query, and the EXACT count of documents in the scanned set carrying it.
 *
 * WHY a bucket and not a facet: the service computes these over the documents
 * the page itself was built from, so the count and the page cannot disagree —
 * a Meilisearch facet distribution is computed over a candidate SUPERSET (the
 * service measured +9% on `bitcoin` and +22% on `clothing`) and is a signal that
 * a value exists, not a number to show a person.
 */
export interface RabbitHoleBucket {
	dimension: 'label_tags' | 'category_tags' | 'seller'
	value: string
	count: number
	share: number
	/** The display name to show, for a seller bucket. */
	label?: string
}

/** The three dimensions, as the wire spells them. */
const BUCKET_DIMENSIONS: readonly string[] = ['label_tags', 'category_tags', 'seller']

/**
 * The `search` frame's `buckets`, validated entry by entry for the same reason
 * the outcome's arrays are: the wire is untrusted and the field is additive. An
 * entry whose dimension is not one of the three known words is dropped — a
 * fourth kind must not become one here — and one malformed entry never costs the
 * caller the rest of the list. `undefined` when the service sent no array.
 */
function asBuckets(value: unknown): RabbitHoleBucket[] | undefined {
	if (!Array.isArray(value)) return undefined
	const buckets: RabbitHoleBucket[] = []
	for (const entry of value) {
		if (typeof entry !== 'object' || entry === null) continue
		// One cast at the boundary; every field the code then reads is checked.
		const candidate = entry as { dimension?: unknown; value?: unknown; count?: unknown; share?: unknown; label?: unknown }
		if (typeof candidate.dimension !== 'string' || !BUCKET_DIMENSIONS.includes(candidate.dimension)) continue
		if (typeof candidate.value !== 'string' || typeof candidate.count !== 'number') continue
		buckets.push({
			dimension: candidate.dimension as RabbitHoleBucket['dimension'],
			value: candidate.value,
			count: candidate.count,
			share: typeof candidate.share === 'number' ? candidate.share : 0,
			...(typeof candidate.label === 'string' ? { label: candidate.label } : {}),
		})
	}
	return buckets
}

/**
 * Why a listing the index named and no relay delivered was not delivered —
 * derived CLIENT-SIDE, only when the service states no `unresolved` record
 * (an older service).
 *
 * The rule is the one the service's own vocabulary encodes, read from the data
 * already in hand: a hint from a relay that ANSWERED (and held nothing) means
 * `absent`; a hint from a relay the read ASKED but which did not answer means
 * `unknown`; a listing whose hints were never dialed at all means
 * `no_reachable_relay`. Never a fourth reason.
 */
function deriveUnresolvedReason(
	relaysSeen: readonly string[],
	relaysAnswered: ReadonlySet<string>,
	relaysQueried: ReadonlySet<string>,
): UnresolvedReason {
	if (relaysSeen.some((relay) => relaysAnswered.has(relay))) return 'absent'
	if (relaysSeen.some((relay) => relaysQueried.has(relay))) return 'unknown'
	return 'no_reachable_relay'
}

/** A delivered event's canonical address (`30402:<pubkey>:<d>`), or undefined when it carries no address. */
function eventAddress(event: NostrEventLike): string | undefined {
	const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1]
	return dTag && event.pubkey ? `30402:${event.pubkey}:${dTag}` : undefined
}

// ---------------------------------------------------------------------------
// The index hit, restated as the event shape the shared mapper reads
// ---------------------------------------------------------------------------

/**
 * What the index counts as a listing's image: the first `image` tag whose value
 * is an absolute http(s) URL. The service applies the same rule when it derives
 * `image_url` (`src/harvest/pointer.ts`), so what arrives here is already
 * filtered — the check is repeated because the wire is untrusted and a card must
 * never be handed a `src` that is not a URL.
 */
const IMAGE_URL_PATTERN = /^https?:\/\//

/**
 * The `d` tag inside a listing coordinate (`30402:<pubkey>:<d>`).
 *
 * The index documents carry the real `d` tag — the coordinate is built from it
 * at ingestion — but the hit projects only the coordinate. Splitting on the two
 * leading colons (not `split(':')`) keeps a `d` that itself contains a colon
 * intact, which is the same rule `getProductAddress` obeys.
 *
 * An empty `d` returns `undefined` so the listing is treated as one published
 * without a `d` tag: the mapper then falls back to the event id, exactly as it
 * does for the real event.
 */
function coordinateDTag(coordinate: string | undefined): string | undefined {
	if (!coordinate) return undefined
	const first = coordinate.indexOf(':')
	const second = coordinate.indexOf(':', first + 1)
	if (first === -1 || second === -1) return undefined
	if (coordinate.slice(0, first) !== '30402') return undefined
	return coordinate.slice(second + 1) || undefined
}

/**
 * A slim index hit restated as a kind-30402 event.
 *
 * WHY this exists rather than a second, hit-shaped mapper: the `search` frame
 * is the only frame that arrives before any relay answers, and the grid must
 * paint from it. Two mappers would be free to drift, and a card painted from
 * the index would then contradict the same card painted from its relay event —
 * the exact disagreement this restatement rules out. So the hit is turned into
 * the input the ONE mapper (`mapProduct`, via the settled path's own
 * `collapseProductFamilyEvents`) already understands, and nothing else maps a
 * hit.
 *
 * Deliberately ABSENT, never invented: any field the index does not carry
 * (`stock`, `location`). They stay absent on the painted card and are filled in
 * when the real event lands; fabricating them would be a claim the settled card
 * then has to retract. The image is the one exception, and only because the
 * index now STATES it: `has_image` alone says a photo exists but not which, so
 * that boolean stays unread; `image_url` is restated as the same `image` tag the
 * real event carries, which is what lets the index-painted card show the photo
 * at first paint instead of waiting for a relay that may never answer.
 *
 * A hit with no `event_id` or no `pubkey` is not paintable: it could not be
 * correlated with the event that later enriches it, so it would paint a card
 * that the settled read cannot account for.
 */
function indexHitToEvent(hit: RabbitHoleListingHit): NostrEventLike | undefined {
	if (!hit.event_id || !hit.pubkey) return undefined

	const tags: string[][] = []
	const dTag = coordinateDTag(hit.coordinate)
	if (dTag) tags.push(['d', dTag])
	if (hit.title) tags.push(['title', hit.title])
	// The service states the listing's FIRST plausible image — the same tag the
	// real event carries. Only an absolute http(s) URL is an image a card can
	// paint; anything else (empty, a bare filename, a `data:` blob) is dropped
	// rather than handed to the renderer as a source.
	if (hit.image_url && IMAGE_URL_PATTERN.test(hit.image_url)) tags.push(['image', hit.image_url])
	if (typeof hit.price_amount === 'number') {
		// The price tag's third element is the unit. A null currency states
		// none — the same shape as a listing whose tag omits it — so the card
		// never labels a fiat amount "sats".
		tags.push(hit.currency ? ['price', String(hit.price_amount), hit.currency] : ['price', String(hit.price_amount)])
	}
	// The seller's own `t` tags, which is what the mapper reads into
	// `categories`. The index's `all_tags` also carries labeller tags, which
	// the event-painted card would not have — so they stay out of the card.
	//
	// Owner ruling (2026-11-12), the ranking rule: **filters narrow, ranking
	// orders.** A category or tag filter only removes results; the order of
	// whatever survives is the service's own ranking and is never recomputed
	// here. And no ordering may be derived from `all_tags` — it is the union
	// with the seller's own vocabulary, so ranking on it would hand ranking to
	// the sellers. If ranking on tags is ever added, the field to name is the
	// labeller's `label_tags`, not this union.
	for (const category of hit.category_tags ?? []) tags.push(['t', category])

	return {
		id: hit.event_id,
		pubkey: hit.pubkey,
		kind: 30402,
		created_at: hit.created_at ?? 0,
		content: '',
		tags,
	}
}

// ---------------------------------------------------------------------------
// The frame's hits -> the page's rows
// ---------------------------------------------------------------------------

/**
 * One SAMPLE listing hit -> the product its card paints, through the ONE
 * mapper.
 *
 * Only a scope's `sample` uses this. A listing hit that the frame interleaves
 * as its own row does NOT: that row resolves to the SETTLED product instead
 * (see {@link rowsFromHits}), because the settled pipeline is what collapses
 * families, dedupes coordinates and lets the relay payload enrich the row in
 * place. A sample never states a row of its own, but the read CAN deliver the
 * same listing's payload as an `event` frame — the live index samples a
 * revision the relay line also carries — so {@link scopeRowFromHit} prefers the
 * settled product for a matching sample and falls back to this hit-mapped one
 * only when nothing was delivered. That fallback keeps the hit's OWN
 * `relays_seen`, the way the settled rows carry theirs.
 */
function indexHitToProduct(hit: RabbitHoleListingHit): BrowseProduct | undefined {
	const event = indexHitToEvent(hit)
	if (!event) return undefined
	const product = mapProduct(event)
	if (!product) return undefined
	return hit.relays_seen && hit.relays_seen.length > 0 ? { ...product, relays: [...hit.relays_seen] } : product
}

/**
 * A seller's page: the same `/profile/<pubkey>` convention as
 * `BrowseIndexHost.sellerHrefFor` and `ui/nostr/identity.tsx`. Restated here
 * because this is the layer that states the row's destination — the seam's
 * `href`, not a link the UI builds a second way.
 */
function sellerHrefFor(pubkey: string): string {
	return `/profile/${encodeURIComponent(pubkey)}`
}

/** The scope variant of a page row — the only thing {@link scopeRowFromHit} states. */
type BrowseScopeRow = Extract<BrowseSearchRow, { kind: 'scope' }>

/**
 * One scope hit -> its row: the heading, the scope's own destination, the
 * population the service counted, and the sample cards.
 *
 * The sample resolves through the SETTLED products first — the read's delivered
 * payload for the same listing — and only falls back to
 * {@link indexHitToProduct} when the read delivered nothing for it. Either way
 * a scope's cards are shaped exactly like the page's own listing cards, so the
 * same image pipeline feeds both. `title` falls back the way the rest of the app
 * names a nameless key: the seller's `display_name`, then `name`, then the short
 * npub.
 */
function scopeRowFromHit(
	hit: RabbitHoleSellerHit | RabbitHoleCollectionHit | RabbitHoleCategoryHit,
	byEventId: ReadonlyMap<string, BrowseProduct>,
	byCoordinate: ReadonlyMap<string, BrowseProduct>,
): BrowseScopeRow {
	const scope: BrowseSearchScope = hit.type
	// A sample is never a row of its own, but a listing whose payload the read
	// DID deliver resolves to that SETTLED product — the delivered payload is
	// what carries the image the slim hit omits. Matching is by event id first,
	// then by coordinate, since the index and the relay can name the same
	// listing address by different revisions.
	const products = (hit.sample ?? [])
		.map((sampleHit) => {
			const delivered =
				(sampleHit.event_id ? byEventId.get(sampleHit.event_id) : undefined) ??
				(sampleHit.coordinate ? byCoordinate.get(sampleHit.coordinate) : undefined)
			if (delivered) return delivered
			// The index confirmed this listing gone from every relay that answered
			// and this read delivered nothing for it: a preview tile would be the
			// same "findable" claim the grid's own mark rules out. A delivery would
			// have won above, so the mark is never a veto — it only stops the
			// undelivered one from painting.
			if (sampleHit.reachability === 'missing') return undefined
			return indexHitToProduct(sampleHit)
		})
		.filter((product): product is BrowseProduct => product !== undefined)

	if (hit.type === 'seller') {
		return {
			kind: 'scope',
			scope,
			title: hit.display_name || hit.name || formatPubkeyShort(hit.pubkey),
			href: sellerHrefFor(hit.pubkey),
			// The seller IS the key here, so the row carries it: the host resolves
			// the seller's kind-0 name and avatar from it, and `title` above is the
			// fallback heading for a seller whose kind-0 states none.
			pubkey: hit.pubkey,
			count: hit.listing_count,
			productCount: hit.product_count,
			products,
		}
	}
	if (hit.type === 'collection') {
		return {
			kind: 'scope',
			scope,
			title: hit.title,
			// The app's own collection path takes the `d` tag — the same id
			// `CollectionCardHost` links — so the row reuses that convention
			// rather than inventing a coordinate form of its own.
			href: hit.d_tag ? `/collection/${encodeURIComponent(hit.d_tag)}` : undefined,
			products,
		}
	}
	// A category's destination is the browse TERM (`/?q=<name>`), which the host
	// owns as navigation, not a URL this layer invents — so the row states no
	// href and the host wires the heading's own action.
	return { kind: 'scope', scope, title: hit.title, count: hit.count, products }
}

/**
 * The two identity keys every pass of {@link rowsFromHits} agrees on: the exact
 * event id, and the canonical coordinate. One listing is one entry in the page
 * however the frame spells it, and an event id can never collide with a
 * coordinate (a coordinate starts with the kind), so one set holds both.
 */
function listingIdentities(product: BrowseProduct): string[] {
	return [product.eventId, `30402:${product.pubkey}:${product.id}`]
}

/**
 * The page's rows, in the frame's OWN order, stated from the SETTLED products.
 *
 * WHY the listing rows come from `products` rather than from a fresh per-hit
 * map: the grid renders these rows, and `products` is where the read's own
 * pipeline has already run — one row per product family, one row per listing
 * address, and each row ENRICHED in place when its relay payload lands (which
 * is what fills in `stock`, `location` and the real image a slim hit cannot
 * state). Mapping the hits again here would bypass all three.
 *
 * The products are indexed two ways, exactly as the relay correlation does:
 * `eventId` (exact) and the canonical coordinate. A listing hit that matches
 * NEITHER — a collapsed child, a filtered or deleted listing — states no row:
 * the page must not show a second card for a row the settled read folded away.
 * A brand row renders nothing. Scope rows are built from their own hit, and
 * their sample cards from the sample hits — except that a sample whose listing
 * the read also delivered resolves to that SETTLED product (see
 * {@link scopeRowFromHit}), so its preview gets the payload's image, stock and
 * price the slim hit omits.
 *
 * WHY a scope row with NO products is dropped: the service's page is not the
 * app's render list. Measured on the live index, a seller row can be a
 * profile-only match (`listing_count: 0`, `sample: []`) and a collection row can
 * name listings that are not in the listings index — both render as an empty
 * full-width heading that claims a product row and shows nothing below it. A
 * scope row exists to BE that product row, so with nothing to render it states
 * no row at all (which is also what the pre-rows behaviour did with such a hit).
 * A scope row with at least one product stays, in frame order.
 *
 * WHY a listing already previewed by a scope row states no ROW of its own: the
 * service's own seller collapse moves the collapsed listings into the row and
 * drops their single slots, but the collapse does not always trigger, so a
 * frame can carry BOTH the row and those listings as listing hits (measured on
 * the live page: the seller row previewed three listings and the grid's first
 * three single slots were the same three, six cards for three products). The
 * row already draws them, so the single slot is the same card a second time.
 * Nothing is lost by dropping it: the absorbed listings ARE the products the
 * row draws. The service's ranked listing rows stay authoritative for every
 * listing a scope row does not preview — that is the only case a single slot
 * states, and it keeps the frame's own order.
 *
 * WHY a listing identity is stated at most ONCE as a slot: the index holds more
 * than one document per listing address (an edit is a new event id at the same
 * coordinate), so a frame can carry two listing hits — same coordinate,
 * different `event_id` — that both resolve to the ONE settled product (the
 * pipeline dedupes by coordinate). Measured on `q=art` at the app's own
 * `limit: 100`: the rendered page showed the same product URL three times. The
 * grid states a listing once, so the identity is tracked the way everything else
 * in this function keys it and a repeat is skipped.
 *
 * WHY the frame's hits are not the whole page: `products` is the UNION of the
 * index's page and the relay payloads the index never named (the settled read
 * appends those and ranks them last), so rows built from the hits alone would
 * drop them — measured on `q=art`, the indicator stated 74 products while the
 * rows could only name 71 listings. Every settled product no emitted row and no
 * scope row already states is therefore appended, in `products`' own order
 * (which is where those listings already sat before `rows` existed). The grid
 * then states exactly the products the read found: nothing lost, nothing twice,
 * and `products.length` — what the indicator reports — stays truthful.
 */
function rowsFromHits(hits: readonly RabbitHoleHit[], products: readonly BrowseProduct[]): BrowseSearchRow[] {
	const byEventId = new Map<string, BrowseProduct>()
	const byCoordinate = new Map<string, BrowseProduct>()
	for (const product of products) {
		byEventId.set(product.eventId, product)
		byCoordinate.set(`30402:${product.pubkey}:${product.id}`, product)
	}

	/** Every listing identity already drawn, whether it sits inside a scope row or in a slot of its own. */
	const stated = new Set<string>()

	// Pass 1 — the scope rows, and the listings each one puts on screen.
	const scopeRows = new Map<number, BrowseScopeRow>()
	for (const [index, hit] of hits.entries()) {
		if (hit.type !== 'seller' && hit.type !== 'collection' && hit.type !== 'category') continue
		const row = scopeRowFromHit(hit, byEventId, byCoordinate)
		if (row.products.length === 0) continue
		scopeRows.set(index, row)
		for (const product of row.products) for (const key of listingIdentities(product)) stated.add(key)
	}

	// Pass 2 — the frame's own order: every scope row as it stands, and a single
	// slot only for a listing no scope row and no earlier slot already draws.
	const rows: BrowseSearchRow[] = []
	for (const [index, hit] of hits.entries()) {
		const scopeRow = scopeRows.get(index)
		if (scopeRow) {
			rows.push(scopeRow)
			continue
		}
		if (hit.type === 'seller' || hit.type === 'collection' || hit.type === 'category' || hit.type === 'brand') continue
		const product =
			(hit.event_id ? byEventId.get(hit.event_id) : undefined) ?? (hit.coordinate ? byCoordinate.get(hit.coordinate) : undefined)
		if (!product) continue
		if (listingIdentities(product).some((key) => stated.has(key))) continue
		for (const key of listingIdentities(product)) stated.add(key)
		rows.push({ kind: 'product', product })
	}

	// Pass 3 — the settled listings the frame never named, in `products`' own
	// order (where the unranked ones already sit, after the ranked ones).
	for (const product of products) {
		if (listingIdentities(product).some((key) => stated.has(key))) continue
		for (const key of listingIdentities(product)) stated.add(key)
		rows.push({ kind: 'product', product })
	}
	return rows
}

// ---------------------------------------------------------------------------
// The spacing rule — how far apart a scope card sits in the results grid
// ---------------------------------------------------------------------------

/**
 * How many GRID ROWS of products must precede the FIRST scope card.
 *
 * The unit is a ROW of the results grid, not a card: the grid is 3 columns at
 * ≥1024px, 2 at ≥640px and 1 below, and the HOST measures that column count and
 * passes it to {@link spaceScopeRows}. A grid row is therefore `columns` cards,
 * which is why this number is multiplied by the measured count.
 */
export const SCOPE_ROWS_BEFORE_FIRST = 3

/** How many GRID ROWS of products must separate two scope cards (same unit as {@link SCOPE_ROWS_BEFORE_FIRST}). */
export const SCOPE_ROWS_BETWEEN = 2

/**
 * The page's rows, with every scope row placed where the grid can hold it.
 *
 * WHY this runs in the host and not here: only the renderer knows how many
 * columns the grid has right now, and the rule is stated in GRID ROWS —
 * {@link SCOPE_ROWS_BEFORE_FIRST} rows of products before the first scope row
 * and {@link SCOPE_ROWS_BETWEEN} rows between any two. The host measures the
 * column count and calls this; the client states the frame's own order.
 *
 * The product rows never move: same order, same positions. A scope row is never
 * dropped and never overtaken — it waits in a FIFO queue, in frame order, and is
 * placed at the FIRST position where the gap is satisfied:
 * `SCOPE_ROWS_BEFORE_FIRST * columns` products since the top of the page for the
 * first card, and `SCOPE_ROWS_BETWEEN * columns` since the previous placed one
 * for any later card. A card the frame states too early is therefore PUSHED
 * DOWN, not sent to the end: the counter resets on every placement, so each card
 * keeps its own distance instead of the next one riding the surplus.
 *
 * The trailing append only ever runs for a page that RUNS OUT of products —
 * whatever is still waiting then goes after the last product row, in frame
 * order.
 *
 * `columns < 1` is treated as 1: a caller that has not measured the grid yet
 * gets the single-column rule rather than a page whose scope rows all pile up at
 * the bottom.
 *
 * Pure and total: the output is the input's rows, permuted — never dropped,
 * never duplicated.
 */
export function spaceScopeRows(rows: BrowseSearchRow[], columns: number): BrowseSearchRow[] {
	const perRow = columns < 1 ? 1 : Math.floor(columns)
	const placed: BrowseSearchRow[] = []
	const pending: BrowseSearchRow[] = []
	// Products placed since the last PLACED scope row — what the card at the head
	// of the queue is measured against.
	let productsSinceScope = 0
	let scopesPlaced = 0
	/** Place from the queue, one card at a time, while the head's gap is satisfied. */
	const flush = (): void => {
		for (;;) {
			const next = pending[0]
			if (next === undefined) return
			const required = (scopesPlaced === 0 ? SCOPE_ROWS_BEFORE_FIRST : SCOPE_ROWS_BETWEEN) * perRow
			if (productsSinceScope < required) return
			pending.shift()
			placed.push(next)
			scopesPlaced++
			productsSinceScope = 0
		}
	}
	for (const row of rows) {
		if (row.kind === 'scope') {
			pending.push(row)
			flush()
			continue
		}
		placed.push(row)
		productsSinceScope++
		flush()
	}
	// The page ran out of products: the cards still waiting go after the last
	// product row, in frame order. Never dropped.
	placed.push(...pending)
	return placed
}

// ---------------------------------------------------------------------------
// Request / response
// ---------------------------------------------------------------------------

export interface RabbitHoleSearchRequest {
	/** The free-text query (≤ 512 chars, enforced below the first byte). */
	q: string
	/** Result cap, clamped to 1–100 on the wire (an over/under-limit caller value is corrected, not rejected). */
	limit?: number
	/** Index filters (≤ 8), e.g. `category_tags = "pottery"`. */
	filters?: string[]
	/** Index the query without dialing any relay — only the `search` frame is returned. */
	indexOnly?: boolean
}

/** Limits the service enforces before the first byte; enforced here too so a bad request never reaches the wire. */
export const RABBITHOLE_LIMITS = {
	maxQueryLength: 512,
	maxFilters: 8,
	minLimit: 1,
	maxLimit: 100,
} as const

/**
 * The SERVICE's own worst-case budget, mirrored here. NOT settable from this
 * side: it is read from `rabbithole/config/rabbithole.config.json` → `fetch`:
 *
 *   per_relay_timeout_ms: 6000   one hanging relay may burn 6 s
 *   total_deadline_ms:    12000  the service stops the fan-out at 12 s, and only
 *                                THEN sends its `outcome` frame
 *
 * The two numbers live in two repositories with nothing else tying them
 * together, so they are restated here with their source and the client's
 * default is derived from them (asserted in `rabbitholeClient.test.ts`). If the
 * service's config moves, this constant moves with it — the test fails instead
 * of the client silently cutting reads off again.
 */
export const RABBITHOLE_SERVICE_TOTAL_DEADLINE_MS = 12_000

/** Headroom over the service's deadline for the proxy hop between this client and the service. */
export const RABBITHOLE_TIMEOUT_HEADROOM_MS = 3_000

/**
 * The client's whole-request deadline: the service's 12 s total deadline plus
 * 3 s of proxy headroom = 15 s.
 *
 * MEASURED, and the reason this is not 8000 ms any more — the two deadlines
 * were INVERTED. The client gave up at 8 s on a service allowed 12 s, so every
 * search with one slow relay was cut off mid-stream by construction, not by
 * the service being slow. On the live page the results request ran 8,010 ms and
 * the client aborted it — `AbortError: The user aborted a request` surfaced on
 * the response-body read while the upstream was still streaming — while a warm
 * identical request returned 75 KB in 0.8–1.2 s, and the service's own outcome
 * frames reported `elapsedMs` 715 / 778 / 1119 with `deadlineHit: false` once a
 * bad relay failed fast instead of hanging. The slowness is one relay spending
 * its 6 s per-relay budget, inside a budget the client was refusing to wait for.
 *
 * A read that still misses this deadline is reported as incomplete with
 * everything that arrived (see {@link RabbitHoleError.partial}), never as a
 * verdict and never by substituting the local stream's answer.
 */
export const RABBITHOLE_DEFAULT_TIMEOUT_MS = RABBITHOLE_SERVICE_TOTAL_DEADLINE_MS + RABBITHOLE_TIMEOUT_HEADROOM_MS

/**
 * The base the browser posts to when the caller passes none.
 *
 * The service binds loopback on the SERVER's box, and a page on a public origin
 * that dials `127.0.0.1` reaches the visitor's own machine and trips Chrome's
 * local-network permission prompt. The same-origin proxy is the only base the
 * browser may use; server-side callers always pass their own base explicitly.
 */
export const RABBITHOLE_DEFAULT_BASE = '/api/browse-search'

/**
 * A snapshot of a read that is still running.
 *
 * `complete` is typed as the literal `false`, not `boolean`: a caller cannot
 * present a streamed snapshot as a verdict without a type error. The verified
 * result is the one `rabbitholeSearch` resolves with, never one of these.
 */
export interface RabbitHoleStreamStats {
	/** Raw `event` frames accepted so far, before the family collapse. */
	eventsDelivered: number
	/** Relays that have answered so far, first-seen wire order. */
	relaysAnswered: string[]
	/** Every relay the read has seen a `relay` frame for so far (`querying`/`answered`/`failed`). */
	relaysSeen: string[]
	/** Always `false`: this snapshot is not a verdict. */
	complete: false
	/**
	 * The page's own rows so far, in the frame's own order — the SAME composer
	 * and the same rules the settled result's `rows` use ({@link rowsFromHits}),
	 * over the products this snapshot states.
	 *
	 * WHY it rides the snapshot: a scope row is made of a `search` frame's own
	 * scope hit, and those hits are on the wire before any relay answers. A host
	 * that had to wait for the settled result could paint the bucket cards only
	 * at the end of the read — exactly the gating the index paint removes.
	 *
	 * `undefined` until a `search` frame has arrived: a scope row exists only in
	 * that frame's own order, so there is no page to state before it.
	 */
	rows?: BrowseSearchRow[]
}

/** What a read had delivered when it stopped before its verdict. */
export interface RabbitHolePartialResult {
	/** Products mapped exactly as the settled result maps them (same mapper, same collapse rules). */
	products: BrowseProduct[]
	/** Raw `event` frames accepted before the read stopped. */
	eventsDelivered: number
	/**
	 * The raw relay `event` frames the read accepted, in arrival order — the same
	 * payloads the products were mapped from. NEVER the index's restated hits: a
	 * slim hit has no content or tags, so caching one as a product would hand a
	 * reader a listing it cannot parse.
	 *
	 * WHY they ride along: the caller paints cards from these payloads, and the
	 * product detail page resolves a card's URL code against the product query
	 * cache. A listing only ever seen on relays that never answered has no other
	 * way to reach that cache, and its card's link was dead because of it.
	 */
	events: NostrEventLike[]
	/** Relays that had answered. */
	relaysAnswered: string[]
	/** Every relay seen on the wire (the not-answered ones are the honest `pending`). */
	relaysSeen: string[]
}

/**
 * The settled RabbitHole read: the seam's `BrowseSearchResult` plus the raw
 * relay `event` frames it accepted.
 *
 * `events` is deliberately the RELAY payloads only — never a hit restated from
 * the index. The caller uses it to seed the product query cache (so a card's
 * detail link resolves without a relay read); an index-restated hit has no
 * content or tags and would seed a listing the reader rejects.
 */
export interface RabbitHoleResult extends BrowseSearchResult {
	/** The accepted raw `event` frames, first-seen order, unique by id. */
	events: NostrEventLike[]
	/**
	 * The `search` frame's own narrowing options — the count of documents in the
	 * scanned set for each value, in the frame's order. `[]` when the read saw no
	 * `search` frame, and empty (never fabricated) against an older service that
	 * states none.
	 */
	buckets: RabbitHoleBucket[]
	/**
	 * The `search` frame's listing hits, restated as the events the ONE mapper
	 * reads — the index's own answer, stated before (and without) any relay
	 * dialing, in the frame's own order.
	 *
	 * NOT a substitute for {@link RabbitHoleResult.events}: a slim hit has no
	 * content and only the fields the index carries, so a cached one would be a
	 * listing the detail reader cannot parse. It exists for callers that read the
	 * INDEX's own summary of the market — the category tiles take their pictures
	 * from it — which is not what `events` (relay payloads) can answer on a probe
	 * that dials no relay at all.
	 */
	indexEvents: NostrEventLike[]
}

export interface RabbitHoleSearchOptions {
	/** The `fetch` to use (stubbed in tests). Defaults to the global fetch. */
	fetchImpl?: typeof fetch
	/** Per-request deadline in ms. Defaults to {@link RABBITHOLE_DEFAULT_TIMEOUT_MS}. */
	timeoutMs?: number
	/** The caller's abort signal (e.g. the react-query context signal). */
	signal?: AbortSignal
	/** API base, e.g. `http://127.0.0.1:7711`. Defaults to {@link RABBITHOLE_DEFAULT_BASE}. */
	baseUrl?: string
	/**
	 * Called with the products delivered SO FAR after each chunk that changed
	 * anything — before the `outcome` frame, so the caller can render as the
	 * stream arrives instead of waiting for the read to settle.
	 *
	 * The FIRST call is normally the `search` frame alone: the index hits are
	 * restated as events and mapped through the same mapper, so the grid paints
	 * at index time (tens of milliseconds) with `eventsDelivered: 0` and no
	 * relay having answered. The relay payloads that follow replace those rows
	 * in place, id for id, and fill in what a slim hit cannot state (stock,
	 * location, the image URL).
	 *
	 * The products come from the same mapper and family collapse the settled
	 * result uses, so a streamed card and the settled card for the same event
	 * cannot disagree. `stats.rows` states the page's own rows over those
	 * products — the `search` frame's scope rows included, so a host paints the
	 * bucket cards at index time. Two honest limits:
	 *  - family rows are WITHHELD from snapshots (a family's row can still
	 *    change identity while its parent is in flight, so a partial states no
	 *    family at all; the settled result states it) — and a slim hit cannot
	 *    say whether its listing is part of a family at all, so an index-painted
	 *    card may be replaced by its family's row once the events land;
	 *  - the list can only GROW in row count, but its contents are still
	 *    provisional — `stats.complete` is `false`, always.
	 */
	onProducts?: (products: readonly BrowseProduct[], stats: RabbitHoleStreamStats) => void
}

/**
 * Thrown for a bad request, an HTTP-level failure, a mid-stream `error` frame,
 * a timeout, or a truncated stream. The caller falls back to the local stream.
 */
export class RabbitHoleError extends Error {
	/** A machine-readable code: `bad-request`, `http`, `stream-error`, `timeout`, `truncated`. */
	readonly code: 'bad-request' | 'http' | 'stream-error' | 'timeout' | 'truncated'
	/**
	 * What the read had delivered when it stopped — set for `timeout` and
	 * `truncated` only, because those are reads that were UNDER WAY and lost
	 * their result to the cut. A caller must report them as incomplete rather
	 * than substituting another provider's answer.
	 */
	partial?: RabbitHolePartialResult
	constructor(code: RabbitHoleError['code'], message: string) {
		super(message)
		this.name = 'RabbitHoleError'
		this.code = code
	}
}

function assertValidRequest(request: RabbitHoleSearchRequest): void {
	const q = request.q
	if (typeof q !== 'string') throw new RabbitHoleError('bad-request', 'RabbitHole: query must be a string')
	if (q.length > RABBITHOLE_LIMITS.maxQueryLength) {
		throw new RabbitHoleError('bad-request', `RabbitHole: query exceeds ${RABBITHOLE_LIMITS.maxQueryLength} chars (got ${q.length})`)
	}
	const filters = request.filters ?? []
	if (filters.length > RABBITHOLE_LIMITS.maxFilters) {
		throw new RabbitHoleError('bad-request', `RabbitHole: at most ${RABBITHOLE_LIMITS.maxFilters} filters (got ${filters.length})`)
	}
	// An empty query is a real request — the index answers a listing read scoped
	// by `filters` (a seller's own listings, which send no term) and an
	// `indexOnly` probe. What is never valid is an empty query with nothing else
	// to narrow it.
	if (q.trim() === '' && filters.length === 0 && !request.indexOnly) {
		throw new RabbitHoleError('bad-request', 'RabbitHole: query must be non-empty unless filters are supplied')
	}
	const limit = request.limit
	if (limit !== undefined && (!Number.isInteger(limit) || limit < RABBITHOLE_LIMITS.minLimit || limit > RABBITHOLE_LIMITS.maxLimit)) {
		throw new RabbitHoleError(
			'bad-request',
			`RabbitHole: limit must be an integer in ${RABBITHOLE_LIMITS.minLimit}–${RABBITHOLE_LIMITS.maxLimit} (got ${limit})`,
		)
	}
}

/** Clamp a caller limit into the enforced 1–100 range (the service's range). */
export function clampRabbitHoleLimit(limit: number | undefined): number {
	const n = typeof limit === 'number' && Number.isFinite(limit) ? limit : RABBITHOLE_LIMITS.maxLimit
	return Math.min(RABBITHOLE_LIMITS.maxLimit, Math.max(RABBITHOLE_LIMITS.minLimit, Math.trunc(n)))
}

// ---------------------------------------------------------------------------
// The search
// ---------------------------------------------------------------------------

/**
 * Query RabbitHole and read the whole streamed NDJSON response.
 *
 * Resolves with {@link RabbitHoleResult}: the seam's `BrowseSearchResult` — the
 * delivered kind-30402 payloads mapped to `BrowseProduct`, plus the relay
 * verdict — extended with the raw relay payloads themselves (`events`), so the
 * caller can seed the product query cache from exactly the listings it painted.
 * `eose` holds the relays that answered and `pending` the relays that did not,
 * i.e. failed.
 * A `partial` outcome therefore keeps its failed relays in `pending` (the
 * relay-failure state) and is never flattened into `eose`.
 *
 * Rejects with {@link RabbitHoleError} when the caller should fall back to the
 * local stream: a bad request, an HTTP-level failure, a mid-stream `error`
 * frame, a timeout, or a stream that ends without its `outcome` frame. A caller
 * abort (react-query cancel) is re-thrown as-is, not treated as a fallback.
 *
 * A `timeout` or `truncated` rejection carries `err.partial` — the products the
 * read had already delivered. Those are the two codes that mean "a read was
 * under way and got cut", so the caller must report them as incomplete: it has
 * real products, and substituting the local stream's unrelated verdict for them
 * is exactly how a slow relay came to look like a finished empty search.
 */
export async function rabbitholeSearch(request: RabbitHoleSearchRequest, options: RabbitHoleSearchOptions = {}): Promise<RabbitHoleResult> {
	const fetchImpl = options.fetchImpl ?? fetch
	const timeoutMs = options.timeoutMs ?? RABBITHOLE_DEFAULT_TIMEOUT_MS
	const baseUrl = (options.baseUrl ?? RABBITHOLE_DEFAULT_BASE).replace(/\/$/, '')
	const callerSignal = options.signal

	// The request as it goes on the wire: the limit is clamped into the
	// service's 1–100 range, and the query/filter limits are enforced, all
	// before the first byte is sent.
	const body: Record<string, unknown> = { q: request.q, limit: clampRabbitHoleLimit(request.limit) }
	if (request.filters && request.filters.length > 0) body.filters = request.filters
	if (request.indexOnly) body.indexOnly = true
	assertValidRequest({ ...request, limit: body.limit as number })

	// One deadline for the whole request (headers + body): the caller's signal
	// plus a hard timeout, owned here so it is always cleared (no dangling timer).
	// Bun does not reject a stalled body read on signal abort, so each body read
	// is also raced against `deadline` in `readRabbitHoleStream`.
	const deadline = new AbortController()
	const timeoutId = setTimeout(() => deadline.abort(), timeoutMs)
	const onCallerAbort = (): void => deadline.abort()
	if (callerSignal) {
		if (callerSignal.aborted) deadline.abort()
		else callerSignal.addEventListener('abort', onCallerAbort, { once: true })
	}

	try {
		let response: Response
		try {
			response = await fetchImpl(`${baseUrl}/search`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
				signal: deadline.signal,
			})
		} catch (err) {
			if (callerSignal?.aborted) throw err // caller cancelled — propagate, no fallback
			if (deadline.signal.aborted)
				throw new RabbitHoleError('timeout', `RabbitHole: timed out after ${timeoutMs} ms before the response began`)
			throw new RabbitHoleError('http', `RabbitHole: request failed: ${err instanceof Error ? err.message : String(err)}`)
		}

		if (!response.ok || !response.body) {
			const detail = await safeResponseText(response)
			throw new RabbitHoleError('http', `RabbitHole: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`)
		}

		return await readRabbitHoleStream(response, {
			timeoutMs,
			callerSignal,
			deadline,
			indexOnly: Boolean(request.indexOnly),
			onProducts: options.onProducts,
		})
	} finally {
		clearTimeout(timeoutId)
		callerSignal?.removeEventListener('abort', onCallerAbort)
	}
}

async function safeResponseText(response: Response): Promise<string> {
	try {
		return (await response.text()).slice(0, 200)
	} catch {
		return ''
	}
}

interface StreamReadContext {
	timeoutMs: number
	callerSignal?: AbortSignal
	deadline: AbortController
	/** `indexOnly` streams return only the `search` frame and never an `outcome`. */
	indexOnly: boolean
	/** Progressive delivery — see {@link RabbitHoleSearchOptions.onProducts}. */
	onProducts?: RabbitHoleSearchOptions['onProducts']
}

/** One completed body read: a chunk, or the end of the stream. */
type ReadChunk = { done: boolean; value?: Uint8Array }

/**
 * Read the NDJSON body to its `outcome` frame, dispatching each line into a
 * `BrowseSearchResult`. A frame split mid-line across reads is reassembled by a
 * `lineBuffer` that carries the trailing partial line forward; a chunk holding
 * several frames yields them all. A `partial` verdict keeps its failed relays in
 * `pending` (the relay-failure state) and is never flattened into `eose`.
 */
async function readRabbitHoleStream(response: Response, ctx: StreamReadContext): Promise<RabbitHoleResult> {
	const { timeoutMs, callerSignal, deadline } = ctx
	const reader = response.body!.getReader()
	const decoder = new TextDecoder()

	// Relay verdict, first-seen order. The `outcome` frame is authoritative and
	// overrides the frame-derived state below; these let the indicator keep a
	// stable per-relay order.
	const relayOrder: string[] = []
	const relayState = new Map<string, RabbitHoleRelayState>()
	const noteRelay = (relay: string, state: RabbitHoleRelayState): void => {
		if (!relayState.has(relay)) relayOrder.push(relay)
		relayState.set(relay, state)
	}

	// The delivered events are collected raw and collapsed to one row per
	// family only after the stream ends — the group/relay correlation needs the
	// whole set, and a BrowseProduct no longer carries the tags to group by.
	// Progressive snapshots re-run the SAME collapse over what has arrived.
	const deliveredEvents: NostrEventLike[] = []
	// The `search` frame's hits, restated as events so they go through the SAME
	// mapper and collapse as the delivered payloads. They are collected BEFORE
	// any relay answers, which is what lets the grid paint at index time.
	const indexEvents: NostrEventLike[] = []
	/**
	 * The listing hits, restated as events AND kept beside the coordinate and
	 * relay hints the index stated for each — the raw material of the settled
	 * `unavailable` list. A listing hit that never resolves to an address or an
	 * id states no row here (it can never be a card, so it is not a "listing the
	 * read could not verify" either).
	 *
	 * `mark` is the index's own verdict when the hit said `reachability:
	 * 'missing'`: the time it checked, or `undefined` when the hit carried no
	 * mark. It travels WITH the listing so the settled entry states the index's
	 * claim rather than the read's derivation.
	 */
	const indexListings: Array<{ event: NostrEventLike; coordinate: string | undefined; relaysSeen: string[]; mark: number | undefined }> = []
	/**
	 * The page/completeness facts the `search` frame states: the index's
	 * candidate total, the rows in the page, how many the diversity caps kept
	 * out, and whether the scan could read the whole set. Kept as an object so
	 * it spreads straight onto the result; absent keys are simply not stated.
	 */
	let pageFacts: Pick<BrowseSearchResult, 'candidateCount' | 'pageRows' | 'overflowCount' | 'truncated' | 'scanned'> = {}
	/**
	 * The `search` frame's narrowing options, validated on read. `[]` until a
	 * frame states them, and `[]` against an older service that states none —
	 * never invented from the hits in hand.
	 */
	let buckets: RabbitHoleBucket[] = []
	const seenEventIds = new Set<string>()
	let outcome: RabbitHoleOutcomeFrame | null = null
	let lineBuffer = ''
	/**
	 * The `search` frame's own hit list, in the frame's interleaved order —
	 * `null` until that frame arrives.
	 *
	 * Kept as HITS (not as rows): the rows are built once the products are
	 * final, so a listing row can point at the settled product (the collapsed,
	 * deduped, payload-enriched row) instead of a second, thinner mapping of the
	 * same listing. `null` (never `[]`) so the settled result can leave `rows`
	 * undefined when no frame arrived — the same fallback the local provider
	 * relies on.
	 */
	let frameHits: RabbitHoleHit[] | null = null
	// The relays each index hit was seen on, keyed two ways so the later `event`
	// frame can carry them:
	//   - by `event_id` — the exact correlation; the hit's `event_id` is the
	//     delivered event's `id` (measured 20/20 on a live response);
	//   - by `coordinate` — a fallback for a provider that omits `event_id`.
	//     The service builds this coordinate from the listing's own `d` tag
	//     (`derivePointer`, ingestion), so it IS the canonical
	//     `30402:<pubkey>:<d>` form — which is how the hit is restated as an
	//     event. `event_id` is still preferred: a provider that slugs the
	//     coordinate would match nothing here, and only the id is exact.
	const relaysByEventId = new Map<string, string[]>()
	const relaysByCoordinate = new Map<string, string[]>()
	// The index's hit order IS the service's relevance order, and the `event`
	// frames arrive in whatever order the relays happen to answer. The rank is
	// captured here so the UI can render the service's order rather than the
	// relay's — without it the best match can land tenth because a slow relay
	// delivered its payload last.
	const hitRank = new Map<string, number>()

	/** Relays that have answered so far, in first-seen wire order. */
	const relaysAnswered = (): string[] => relayOrder.filter((relay) => relayState.get(relay) === 'answered')

	/**
	 * Map delivered events to rows — ONE function for both the progressive
	 * snapshots and the settled result, so a streamed card and the settled card
	 * for the same event cannot disagree (same collapse, same mapper, same
	 * per-listing relays from the `search` frame's hits).
	 */
	const toProducts = (events: readonly NostrEventLike[]): BrowseProduct[] =>
		collapseProductFamilyEvents(dedupeByCoordinate(events)).map((product) => {
			const relays = relaysByEventId.get(product.eventId) ?? relaysByCoordinate.get(`30402:${product.pubkey}:${product.id}`)
			return relays ? { ...product, relays } : product
		})

	/**
	 * The events a card may be painted from: the index frame's rows FIRST, in
	 * the index's own ranking order, each one replaced IN PLACE by its delivered
	 * payload as that arrives; payloads the index did not name are appended.
	 *
	 * WHY in place rather than appended: the index order is the ranking the
	 * visitor is reading. A card that moved when its event landed would look
	 * like a different product, and one that was appended would push the ranked
	 * rows down the grid.
	 */
	const paintedEvents = (): readonly NostrEventLike[] => {
		if (indexEvents.length === 0) return deliveredEvents
		const deliveredById = new Map(deliveredEvents.map((event) => [event.id, event]))
		// The index can name a revision no queried relay returned — a newer
		// revision it saw elsewhere. Matching by id alone would leave the slim
		// row in place, and `dedupeByCoordinate` would then keep it on its newer
		// `created_at`, so the card would lose every field the hit omits (the
		// image URL among them). The canonical address is the same listing, so
		// a payload for it is what the slim row should become. The greatest
		// `created_at` wins, so the freshest payload speaks for the address.
		const deliveredByAddress = new Map<string, NostrEventLike>()
		for (const event of deliveredEvents) {
			const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1]
			if (!event.pubkey || !dTag) continue
			const key = `30402:${event.pubkey}:${dTag}`
			const existing = deliveredByAddress.get(key)
			if (!existing || (event.created_at ?? 0) > (existing.created_at ?? 0)) deliveredByAddress.set(key, event)
		}
		const placed = new Set<string>()
		const events: NostrEventLike[] = []
		for (const indexEvent of indexEvents) {
			const indexDTag = indexEvent.tags.find((tag) => tag[0] === 'd')?.[1]
			const delivered =
				deliveredById.get(indexEvent.id) ??
				(indexDTag ? deliveredByAddress.get(`30402:${indexEvent.pubkey}:${indexDTag}`) : undefined)
			if (delivered) {
				// The full payload wins on every field the slim hit could not
				// state, and keeps the row's position.
				events.push(delivered)
				placed.add(delivered.id)
			} else {
				events.push(indexEvent)
			}
		}
		for (const event of deliveredEvents) if (!placed.has(event.id)) events.push(event)
		return events
	}

	/**
	 * Whether the read delivered a payload for this index row — by exact id, or
	 * by the row's canonical address (the index may name one revision, a relay
	 * another).
	 *
	 * This is the ONE rule that separates a delivered result from a placeholder:
	 * a row that was merely PAINTED from the index and never confirmed by a
	 * relay is not a result, and at settle it leaves the grid (and is reported
	 * as `unavailable`).
	 */
	const indexRowWasDelivered = (indexEvent: NostrEventLike): boolean => {
		if (deliveredEvents.some((event) => event.id === indexEvent.id)) return true
		const address = eventAddress(indexEvent)
		if (!address) return false
		return deliveredEvents.some((event) => eventAddress(event) === address)
	}

	/**
	 * The events the SETTLED result states.
	 *
	 * A caller that did not opt into progressive delivery (`onProducts`) gets
	 * exactly what it got before the index painted anything: the delivered
	 * payloads only. A caller that DID opt in keeps the rows it was shown — but a
	 * row no relay ever delivered is DEMOTED here, at settle: while the read was
	 * running it was an honest placeholder (the index's own answer, painted
	 * before the fan-out), and once the read is over it would be a claim the
	 * read cannot support. It becomes a footnote entry instead of a card
	 * ({@link unavailableListings}). The grid's paint while streaming is
	 * untouched — the demotion happens only when the verdict is in, and never on
	 * an `indexOnly` probe, which dials no relay by request.
	 *
	 * A row the index already MARKED `missing` never reaches here at all: it is
	 * kept OUT of `indexEvents`, so it is not painted for even one frame (the
	 * mark is in the first frame the read sees). A relay that delivers a revision
	 * for its address still lands — appended by `paintedEvents`, which is what
	 * makes a delivery win over the mark.
	 */
	const settledEvents = (): readonly NostrEventLike[] => {
		if (!ctx.onProducts) return deliveredEvents
		// An `indexOnly` probe dials NO relay by request, so every row is "never
		// delivered" for the trivial reason; demoting them would empty a read
		// whose whole point is the index's own answer. Its page is the index's.
		if (ctx.indexOnly) return paintedEvents()
		return paintedEvents().filter((event) => indexRowWasDelivered(event))
	}

	/**
	 * The listings the index named that are not results of this read — the
	 * settled footnote's own rows.
	 *
	 * TWO kinds of entry, and the source says which:
	 *  - the index's own MARK (an earlier settle wrote `reachability: 'missing'`):
	 *    the listing was verified against its OWN relays and every one that
	 *    answered has dropped it. It is footnoted with the time it was checked,
	 *    and it needs no fan-out at all to be stated;
	 *  - a row THIS read painted from the index and no relay delivered, with the
	 *    reason and relay list the read's own `unresolved` record states (or,
	 *    against an OLDER service that states none, derived from the data in hand
	 *    — {@link deriveUnresolvedReason} — over the hit's own `relays_seen`). A
	 *    fourth reason is never invented.
	 *
	 * A listing a relay DELIVERED is never footnoted, whatever the mark says:
	 * the mark is a claim with a timestamp, the delivery is now.
	 *
	 * `markOnly` is the `indexOnly` probe's reading: that read dials NO relay by
	 * request, so every unmarked row is "never delivered" for the trivial reason
	 * and stays a card — only the index's own mark is a fact that read did not
	 * have to establish.
	 */
	const unavailableListings = (verdict: RabbitHoleOutcome | undefined, markOnly: boolean): UnavailableListing[] => {
		if (indexListings.length === 0) return []
		const stated = new Map<string, UnresolvedHit>()
		for (const hit of asUnresolvedHits(verdict?.unresolved) ?? []) stated.set(hit.coordinate, hit)
		// The relays that answered and the ones dialed: the verdict's own lists
		// when it states them, else what the `relay` frames said.
		const answered = new Set(verdict?.relaysAnswered && verdict.relaysAnswered.length > 0 ? verdict.relaysAnswered : relaysAnswered())
		const queried = new Set(verdict?.relaysQueried ?? [])
		const unavailable: UnavailableListing[] = []
		// One entry per listing ADDRESS: the index can hold two documents for one
		// address (an edit is a new event id at the same coordinate), and the
		// footnote states a listing once, exactly as the grid does.
		const statedCoordinates = new Set<string>()
		for (const listing of indexListings) {
			if (markOnly && listing.mark === undefined) continue
			if (indexRowWasDelivered(listing.event)) continue
			// A hit that cannot be mapped (no title and no id) was never a card,
			// so it is not a listing the read failed to verify either.
			const product = mapProduct(listing.event)
			if (!product) continue
			const coordinate = listing.coordinate ?? eventAddress(listing.event) ?? listing.event.id
			if (statedCoordinates.has(coordinate)) continue
			statedCoordinates.add(coordinate)
			const wire = stated.get(coordinate)
			unavailable.push({
				coordinate,
				title: product.title,
				href: browseProductHref(product),
				relays: wire && wire.relays.length > 0 ? wire.relays : listing.relaysSeen,
				// The index's mark wins over the read's derivation: it is a
				// different, stronger claim — checked against the listing's own
				// relays, with the time it was checked.
				source:
					listing.mark !== undefined
						? { verdict: 'index', checkedAt: listing.mark }
						: { verdict: wire?.reason ?? deriveUnresolvedReason(listing.relaysSeen, answered, queried) },
			})
		}
		return unavailable
	}

	/**
	 * The read's per-relay lines, each relay's own state with the coordinates it
	 * was asked for and the products it is a source of.
	 *
	 * The service's `outcome.relays` wins when it states one (structurally
	 * validated). An OLDER service states none, so the list is SYNTHESISED from
	 * what it does state — `relaysAnswered` -> `answered`, `relaysFailed` ->
	 * `failed` with its reason — and, with no verdict at all, from the `relay`
	 * frames. A caller never has to read an absent array as "no relays".
	 */
	const relayStatsFor = (verdict: RabbitHoleOutcome | undefined): RelayStat[] => {
		const stated = asRelayStats(verdict?.relays)
		if (stated && stated.length > 0) return stated
		if (verdict) {
			return [
				...verdict.relaysAnswered.map((relay): RelayStat => ({ relay, state: 'answered' })),
				...verdict.relaysFailed.map((failure): RelayStat =>
					typeof failure === 'string'
						? { relay: failure, state: 'failed' }
						: { relay: failure.relay, state: 'failed', ...(failure.reason ? { reason: failure.reason } : {}) },
				),
			]
		}
		return relayOrder.map((relay): RelayStat =>
			relayState.get(relay) === 'answered' ? { relay, state: 'answered' } : { relay, state: 'failed', reason: 'did not answer' },
		)
	}

	/**
	 * The rows a partial may honestly state: everything EXCEPT family rows.
	 * A family's row is not stable until its parent has been delivered — the
	 * collapse promotes the first child into the family row and then swaps it
	 * for the parent — so a partial states no family at all rather than
	 * flashing a child card that collapses into a parent card a frame later.
	 * The settled result states every family once.
	 */
	const toStreamedProducts = (): BrowseProduct[] => toProducts(paintedEvents().filter((event) => !isProductFamilyEvent(event)))

	// Set by any frame that changes what a snapshot would say; flushed once per
	// chunk so a batch of frames costs one collapse, not one per frame.
	let progressDirty = false
	const emitProgress = (): void => {
		if (!progressDirty || !ctx.onProducts) return
		progressDirty = false
		const products = toStreamedProducts()
		ctx.onProducts(products, {
			eventsDelivered: deliveredEvents.length,
			relaysAnswered: relaysAnswered(),
			relaysSeen: [...relayOrder],
			complete: false,
			// The page's own rows, from the SAME composer the settled result
			// uses, over the products known at this instant. The `search` frame
			// lands first, so its scope rows are stated here — and a host paints
			// the bucket cards before any relay has answered, instead of waiting
			// for the read to settle.
			rows: frameHits ? rowsFromHits(frameHits, products) : undefined,
		})
	}

	/**
	 * What to hand back with a read that stopped early. This is the SETTLED
	 * mapping (families included) over what arrived: the read is over, so a
	 * family row is as final as it will ever get, and the caller must show it
	 * as incomplete rather than discard it.
	 *
	 * The rows are the SAME ones the caller was already painting (`paintedEvents`
	 * for an opted-in caller) — a cut read demotes nothing, because it reached no
	 * verdict and has no footnote to hand a demoted row to.
	 *
	 * A partial states NO `rows`: a scope row only exists in the `search`
	 * frame's own order, and a caller that paints early keeps `products` alone.
	 * The settled result is the one that states the page.
	 */
	const partialResult = (): RabbitHolePartialResult => ({
		// A read that STOPPED is not settled: it has no verdict, so nothing is
		// demoted here. Dropping an index row at the cut would make a card vanish
		// with no footnote to catch it — the caller reports the whole read as
		// incomplete instead, and the demotion stays a settled read's business.
		products: toProducts(ctx.onProducts ? paintedEvents() : deliveredEvents),
		eventsDelivered: deliveredEvents.length,
		// The relay payloads themselves, never the index's restated hits: only a
		// real payload can seed the product cache a detail read resolves against.
		events: [...deliveredEvents],
		relaysAnswered: relaysAnswered(),
		relaysSeen: [...relayOrder],
	})

	const dispatchLine = (line: string): void => {
		let frame: RabbitHoleFrame
		try {
			const parsed: unknown = JSON.parse(line)
			if (!isRabbitHoleFrame(parsed)) return // unknown type — ignore, not fatal
			frame = parsed
		} catch {
			throw new RabbitHoleError('stream-error', `RabbitHole: malformed NDJSON line: ${line.slice(0, 120)}`)
		}

		switch (frame.type) {
			case 'search': {
				// The index hits are the fast first paint: they carry every
				// field a card shows, so they are restated as events and run
				// through the SAME mapper the delivered payloads use. The relay
				// events that follow then ENRICH these listing rows — same id,
				// richer payload — instead of gating the grid on the fan-out.
				const hits = frame.hits ?? []
				// The frame's own order, kept for the rows built once the products
				// are final. A scope row's sample listings live in this frame —
				// though a listing whose payload the read also delivers resolves
				// its preview to that settled product once the products settle.
				frameHits = hits
				// The page's own completeness facts, read off the frame without
				// inventing any: `pageRows` falls back to the page's length only
				// because the service states exactly that (`hits.length`).
				pageFacts = {
					...(typeof frame.candidateCount === 'number' ? { candidateCount: frame.candidateCount } : {}),
					pageRows: typeof frame.pageRows === 'number' ? frame.pageRows : hits.length,
					...(Array.isArray(frame.overflow) ? { overflowCount: frame.overflow.length } : {}),
					...(typeof frame.truncated === 'boolean' ? { truncated: frame.truncated } : {}),
					...(typeof frame.scanned === 'number' ? { scanned: frame.scanned } : {}),
				}
				// The frame's own narrowing options, over the same documents the
				// page was built from. Read here (not at settle) so an `indexOnly`
				// probe — which never sees an `outcome` frame — states them too.
				buckets = asBuckets(frame.buckets) ?? []
				for (const [rank, hit] of hits.entries()) {
					// A scope row is not a listing: no `event_id`, no coordinate, no
					// fan-out. (A hit with no `type` at all is an older frame's
					// listing row, and is still treated as one.)
					if (hit.type === 'brand' || hit.type === 'seller' || hit.type === 'collection' || hit.type === 'category') continue
					const indexEvent = indexHitToEvent(hit)
					// The index's own mark: it verified the listing against its own
					// relays and every one that ANSWERED has dropped the revision.
					// Read only as the literal word PLUS a real time — a typo, or a
					// provider's fourth verdict, is not a mark.
					const mark =
						hit.reachability === 'missing' && typeof hit.reachability_checked_at === 'number'
							? hit.reachability_checked_at
							: undefined
					if (indexEvent) {
						// A marked row is NOT painted from the index: it must not look
						// findable for even one frame. It still rides the settled
						// `unavailable` list with its check time, and a relay that
						// DELIVERS a revision for the same address paints a normal card
						// instead — the mark is a claim, not a veto.
						if (mark === undefined) indexEvents.push(indexEvent)
						// Kept beside the coordinate and hints the index stated — what
						// the settled `unavailable` list needs to name the listing, link
						// it, and (against an older service) derive its reason.
						indexListings.push({
							event: indexEvent,
							coordinate: hit.coordinate,
							relaysSeen: hit.relays_seen ? [...hit.relays_seen] : [],
							mark,
						})
					}
					// Rank by position in the service's own hit list. Keyed on
					// `event_id` only — see `orderByHitRank` for why the coordinate
					// is not usable as a ranking key. A marked row keeps its rank too:
					// the payload that overrides the mark must land in the index's own
					// position, not unranked at the end.
					if (hit.event_id && !hitRank.has(hit.event_id)) hitRank.set(hit.event_id, rank)
					if (!hit.relays_seen || hit.relays_seen.length === 0) continue
					if (hit.event_id) relaysByEventId.set(hit.event_id, [...hit.relays_seen])
					if (hit.coordinate) relaysByCoordinate.set(hit.coordinate, [...hit.relays_seen])
				}
				// Painted even when it is the only frame the read ever delivers
				// — a visitor sees the index's answer without waiting for a
				// relay to answer at all. A frame of SCOPE hits alone paints
				// too: a bucket card is made of its own hit and its sample, so
				// an empty `indexEvents` is not "nothing to show".
				if (indexEvents.length > 0 || hits.length > 0) progressDirty = true
				break
			}
			case 'relay':
				if (relayState.get(frame.relay) !== frame.state) progressDirty = true
				noteRelay(frame.relay, frame.state)
				break
			case 'event': {
				const event = frame.event
				if (event && event.id && !seenEventIds.has(event.id)) {
					seenEventIds.add(event.id)
					deliveredEvents.push(event)
					progressDirty = true
				}
				break
			}
			case 'dropped':
				// A discarded payload — the `outcome` frame's `eventsDeduped` /
				// `eventsExpired` counters are the source of truth.
				break
			case 'error':
				throw new RabbitHoleError('stream-error', `RabbitHole: ${frame.message ?? frame.code ?? 'error frame'}`)
			case 'outcome':
				outcome = frame
				break
		}
	}

	const readNext = async (): Promise<ReadChunk> => {
		const pending = reader.read()
		// Swallow the read's rejection so a cancelled (hung) read never becomes
		// an unhandled promise rejection once we race past it.
		pending.catch(() => {})
		const deadlineSignal = deadline.signal
		const deadlineHit = new Promise<'timeout' | 'aborted'>((resolve) => {
			if (deadlineSignal.aborted) return resolve(callerSignal?.aborted ? 'aborted' : 'timeout')
			deadlineSignal.addEventListener('abort', () => resolve(callerSignal?.aborted ? 'aborted' : 'timeout'), { once: true })
		})
		const winner = await Promise.race([pending, deadlineHit])
		if (typeof winner === 'string') {
			// The deadline tripped before the read completed; cancel to unblock it.
			await reader.cancel().catch(() => {})
			if (winner === 'aborted' && callerSignal?.aborted) throw new DOMException('Aborted', 'AbortError')
			throw new RabbitHoleError('timeout', `RabbitHole: timed out after ${timeoutMs} ms mid-stream`)
		}
		return winner
	}

	try {
		for (;;) {
			const chunk = await readNext()
			if (chunk.done) {
				// Flush a final line that arrived without a trailing newline.
				const tail = lineBuffer.replace(/\r$/, '').trim()
				lineBuffer = ''
				if (tail.length > 0) dispatchLine(tail)
				emitProgress()
				break
			}
			lineBuffer += decoder.decode(chunk.value ?? new Uint8Array(0), { stream: true })
			const segments = lineBuffer.split('\n')
			// The last segment is a partial line (the chunk did not end in
			// '\n'); carry it forward. Everything before it is complete.
			lineBuffer = segments.pop() ?? ''
			for (const segment of segments) {
				const line = segment.replace(/\r$/, '').trim()
				if (line.length > 0) dispatchLine(line)
			}
			// Hand everything this chunk delivered to the caller BEFORE the
			// `outcome` frame is acted on, so the UI paints on arrival.
			emitProgress()
			// The `outcome` frame is always last; stop reading once it arrived.
			if (outcome) break
		}
	} catch (err) {
		// A read that was UNDER WAY and lost its result to the cut (deadline,
		// connection) keeps what it had. The caller reports it as incomplete —
		// never as a settled count, and never by substituting another
		// provider's answer.
		if (err instanceof RabbitHoleError && (err.code === 'timeout' || err.code === 'truncated') && !err.partial) {
			err.partial = partialResult()
		}
		throw err
	} finally {
		await reader.cancel().catch(() => {})
	}

	// Collapse on the RAW events before mapping: one row per product family,
	// preferring the parent. Then attach each row's own relays, from its index
	// hit — correlated by `event_id` (exact), with the hit's canonical
	// coordinate as a fallback for a provider that omits `event_id`. Never the
	// search-level fan-out set. The collapse itself is presentation grouping,
	// not a second ranking pass. (The progressive snapshots ran this same
	// function; only the family withholding differs.)
	const products: BrowseProduct[] = toProducts(settledEvents())

	// Carry the service's own ranking to the caller. The `search` frame is ordered
	// by relevance; the `event` frames are ordered by whichever relay answered
	// first. Sorting by the captured rank is what makes the list the service's
	// answer rather than the relays' race. A product the index did not rank keeps
	// its arrival position after the ranked ones.
	const ranked = orderByHitRank(products, hitRank)

	// The page's own rows, built HERE — where the products are final — so every
	// listing row IS the settled product: family-collapsed, coordinate-deduped,
	// and enriched by its relay payload. `undefined` (no `search` frame at all)
	// leaves the caller rendering `products`, exactly as the local provider does.
	const rows = frameHits ? rowsFromHits(frameHits, ranked) : undefined

	// `indexOnly` returns only the `search` frame and never an `outcome` (the
	// service never dials a relay), so an empty stream there is valid, not
	// truncated. Every other stream MUST end in its `outcome` frame.
	if (!outcome) {
		if (ctx.indexOnly)
			return {
				products: ranked,
				eose: [],
				pending: [],
				rows,
				// An `indexOnly` probe dials no relay, so it accepted no payload.
				events: [...deliveredEvents],
				// …and dialed no relay, so what IT read is the index's own rows.
				indexEvents: [...indexEvents],
				// …and dialed no relay, so it has no per-relay lines and nothing it
				// failed to reach by delivery. The index's own MARK is different:
				// it is a fact the frame stated, not a fan-out finding, so a
				// listing the index confirmed gone is still named here.
				relays: [],
				unavailable: unavailableListings(undefined, true),
				buckets,
				...pageFacts,
			}
		const truncated = new RabbitHoleError('truncated', 'RabbitHole: stream ended without an outcome frame')
		truncated.partial = partialResult()
		throw truncated
	}
	// The stream ended with its `outcome` frame — the guard above is what makes
	// that true. TypeScript cannot follow an assignment made inside `dispatchLine`
	// (it reads the variable as `never` here), so the verdict is asserted once,
	// at this boundary, rather than re-read from the wire.
	const verdict = outcome as RabbitHoleOutcomeFrame
	return {
		...toBrowseSearchResult(verdict, ranked, relayOrder, relayState),
		rows,
		// The raw payloads the read accepted — the caller seeds the product cache
		// from these so a painted card's detail link resolves without a relay read.
		events: [...deliveredEvents],
		// The index's own rows, in the frame's order: what this read saw before any
		// relay answered, and all a probe that dials none ever sees.
		indexEvents: [...indexEvents],
		// The honesty layer: what the read could not deliver, each relay's own
		// line, and the page's completeness facts. All derived from the verdict
		// (or synthesised when an older service omits the new arrays).
		relays: relayStatsFor(verdict.outcome),
		unavailable: unavailableListings(verdict.outcome, false),
		buckets,
		...pageFacts,
	}
}

/**
 * Map the `outcome` verdict onto the seam's `BrowseSearchResult`.
 *
 * `outcome.outcome` is the authoritative relay state. When it is absent (a
 * degraded service), fall back to the `relay` frames observed on the wire.
 * Either way, failed relays go to `pending` — the relay-failure state — and are
 * never moved into `eose`. A `partial` verdict therefore always leaves its
 * failed relays in `pending`, never a plain `complete`-shaped result.
 */
function toBrowseSearchResult(
	outcome: RabbitHoleOutcomeFrame,
	products: BrowseProduct[],
	relayOrder: string[],
	relayState: Map<string, RabbitHoleRelayState>,
): BrowseSearchResult {
	const verdict = outcome.outcome
	let eose: string[]
	let pending: string[]

	if (verdict) {
		eose = [...verdict.relaysAnswered]
		// Flattened to relay URLs: the seam's `pending` is the relay-failure STATE
		// (what the indicator renders), not the failure report. The reason is not
		// lost — the service keeps it — but it has nowhere to ride in this shape,
		// so it is dropped here rather than smuggled through as an object.
		pending = (verdict.relaysFailed ?? []).map((failure) => (typeof failure === 'string' ? failure : failure.relay))
	} else {
		eose = []
		pending = []
		for (const relay of relayOrder) {
			if (relayState.get(relay) === 'answered') eose.push(relay)
			else pending.push(relay) // querying or failed — did not answer
		}
	}

	return {
		products,
		eose: orderBySeen(eose, relayOrder),
		pending: orderBySeen(pending, relayOrder),
	}
}

/** Order a relay list by first-seen wire order; relays not seen on a `relay` frame keep their relative order at the end. */
function orderBySeen(relays: string[], relayOrder: string[]): string[] {
	const rank = (relay: string): number => {
		const index = relayOrder.indexOf(relay)
		return index === -1 ? relayOrder.length : index
	}
	return [...relays].sort((a, b) => rank(a) - rank(b))
}

/**
 * Order the delivered products by the index's own hit order.
 *
 * The `search` frame is relevance-ordered; the `event` frames are not. Without
 * this the rendered list is the order relays answered in, which buries the best
 * match wherever a slow relay put it (measured on a live query: the index's
 * first hit arrived eighth).
 *
 * Correlation is by `event_id` alone — the hit's `event_id` is the delivered
 * event's `id` (measured 20/20 on a live response). The coordinate fallback used
 * for the relay lookup is deliberately NOT used here: the index slugs a hit's
 * `coordinate` with title-derived text rather than the canonical
 * `30402:<pubkey>:<d>`, and a `BrowseProduct.id` is the `d` identifier only when
 * one is present, so a coordinate key could rank the wrong product. Ranking
 * nothing is better than ranking the wrong thing.
 *
 * A product no hit names was streamed but never ranked; it keeps its arrival
 * order after everything ranked, rather than being dropped — it is real data,
 * just unranked.
 */
/**
 * One row per addressable listing.
 *
 * The index frame and the relay payloads are two views of the same listings, and
 * the painted list deliberately appends delivered payloads the index did not
 * name. The same address can therefore arrive twice — a newer version from one
 * relay, an older from another — and without this the grid shows a listing twice
 * while the indicator counts two products. Newest `created_at` wins and the
 * first-seen position is kept, so a card does not jump when its twin lands.
 */
export function dedupeByCoordinate(events: readonly NostrEventLike[]): readonly NostrEventLike[] {
	if (events.length < 2) return events
	const chosen = new Map<string, NostrEventLike>()
	const order: string[] = []
	for (const event of events) {
		// A listing with no `d` tag has no address to share, so it cannot be a
		// duplicate of anything: its own event id is the key, which keeps every
		// such row (the fixtures and the un-addressable edge case both land here).
		const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1]
		const key = dTag ? `30402:${event.pubkey}:${dTag}` : `id:${event.id}`
		const existing = chosen.get(key)
		if (!existing) {
			chosen.set(key, event)
			order.push(key)
			continue
		}
		if ((event.created_at ?? 0) > (existing.created_at ?? 0)) chosen.set(key, event)
	}
	return order.map((key) => chosen.get(key) as NostrEventLike)
}

function orderByHitRank(products: BrowseProduct[], hitRank: Map<string, number>): BrowseProduct[] {
	if (hitRank.size === 0) return products
	const UNRANKED = Number.MAX_SAFE_INTEGER
	// Decorate with the arrival index so the sort is stable for ties and for
	// unranked products, which Array.prototype.sort is not required to preserve.
	return products
		.map((product, arrival) => ({ product, arrival, rank: hitRank.get(product.eventId) ?? UNRANKED }))
		.sort((a, b) => a.rank - b.rank || a.arrival - b.arrival)
		.map((entry) => entry.product)
}
