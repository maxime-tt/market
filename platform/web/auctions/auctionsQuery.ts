/**
 * platform/web/auctions/auctionsQuery.ts — the platform read bindings the auction publish, order
 * and chat surfaces still need.
 *
 * The retired 30408 discovery/detail read pipeline (the auction feed, the per-auction bid /
 * settlement / path-release / verdict subscriptions, and the list-page batched reads) left with the
 * surfaces that consumed it: the arena 1440 series reads through
 * `platform/web/auctions/relay/arenaAuctionRead.ts` + `useArenaLotRead`. What remains here is the
 * set the 30408 publish bindings have to re-derive from relays before they sign anything (the
 * winner chain: auction, bids, settlements, path releases, verdicts), plus the two reads no arena
 * surface owns — the kind-16 auction claim order and the NIP-17 private claim.
 *
 * The framework-free readers live in `@sdk/commerce/auctions/auctionRead`; this module owns the
 * host's read context (`createApplesauceReadContext` / the raw event store) and React Query.
 *
 * Sanctioned deviation (D1 slice 8): the private-auction-claim read stays here. It needs the raw
 * active signer and a 6 s timeout the `EventReadContext` port cannot express, so the four
 * src-owned claim helpers are re-exported through `@platform/web/readContext` (which already
 * owns the `@/lib` NDK edge) instead of adding a new src-importing platform file.
 */
import { queryOptions, useQuery } from '@tanstack/react-query'
import { applesauceIo, createApplesauceReadContext, getRawEventStore, type NostrFilter } from '@platform/web/readContext'
import {
	decryptPrivateAuctionClaimMessageForActiveSigner,
	getAuctionClaimPublicMarkerFields,
	privateAuctionClaimMatchesPublicMarker,
	type PrivateAuctionClaimMessage,
} from '@platform/web/readContext'
import {
	buildAuctionPathReleaseFilter,
	fetchAuction as fetchAuctionRead,
	fetchAuctionBids as fetchAuctionBidsRead,
	fetchAuctionClaimOrders as fetchAuctionClaimOrdersRead,
	fetchAuctionPathReleases as fetchAuctionPathReleasesRead,
	fetchAuctionSettlements as fetchAuctionSettlementsRead,
	fetchAuctionVerdicts as fetchAuctionVerdictsRead,
	getAuctionId,
	getBidAmount,
	getBidStatus,
	recordAuctionDeletion as recordAuctionDeletionInStore,
} from '@sdk/commerce/auctions/auctionRead'
import { createEventReadContext, streamFromFetch, type EventFilter, type EventReadContext } from '@sdk/core/event-store'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { NIP59_GIFT_WRAP_KIND } from '@sdk/core/nostr/nip59'
import { auctionKeys } from '@sdk/core/query/queryKeyFactory'

/**
 * The getters consumers take through this module rather than the SDK path directly (the publish
 * bindings and the live chat panel import them from here). The retired 30408 read pipeline's own
 * getters are not re-exported any more: nothing outside the retired surfaces read them.
 */
export { buildAuctionPathReleaseFilter, getAuctionId, getBidAmount, getBidStatus }

/**
 * The kind-1025 path-release and kind-1024 settlement parsers, re-exported so the auction publish
 * bindings re-validate with the exact schemas the read path uses. They live in the SDK now (D2
 * slice 23 moved the module out of `src/lib/schemas`), so this clause opens no `platform -> src`
 * edge.
 */
export { parsePathReleaseEvent, parseSettlementEvent } from '@sdk/commerce/auctions/schemas/settlementEvents'

type EventFetcher = (filter: EventFilter | EventFilter[]) => Promise<NostrEventLike[]>

/**
 * The host read context for one call. `createApplesauceReadContext()` is built per call, exactly as
 * the pre-drain module did, so the auction suites' `applesauceIo.fetchEvents` monkey-patch still
 * intercepts. An injected `fetchFn` (the tests' seam) replaces only the fetch half; the store stays
 * the module singleton.
 */
const readContextFor = (fetchFn?: EventFetcher): EventReadContext => {
	if (!fetchFn) return createApplesauceReadContext()
	const store = getRawEventStore()
	return createEventReadContext({
		store,
		// Mirrors `createApplesauceReadContext`: a one-filter batch is handed to the port unwrapped.
		stream: streamFromFetch(store, async (filters) =>
			fetchFn(filters.length === 1 ? (filters[0] as EventFilter) : (filters as EventFilter[])),
		),
	})
}

/** Records the author's own published deletion so later reads drop it even if relays keep serving the auction. */
export const recordAuctionDeletion = async (deletion: NostrEventLike): Promise<void> => {
	await recordAuctionDeletionInStore(getRawEventStore(), deletion)
}

export const fetchAuction = (id: string, verifySignatures = false): Promise<NostrEventLike | null> =>
	fetchAuctionRead(createApplesauceReadContext(), id, verifySignatures)

export const fetchAuctionBids = (
	auctionEventId: string,
	limit: number | null = 500,
	auctionCoordinates?: string,
	verifySignatures = false,
) => fetchAuctionBidsRead(createApplesauceReadContext(), auctionEventId, limit, auctionCoordinates, verifySignatures)

export const fetchAuctionSettlements = (
	auctionEventId: string,
	limit: number | null = 100,
	auctionCoordinates?: string,
	fetchFn?: EventFetcher,
	verifySignatures = false,
) => fetchAuctionSettlementsRead(readContextFor(fetchFn), auctionEventId, limit, auctionCoordinates, verifySignatures)

export const fetchAuctionPathReleases = (
	auctionEventId: string,
	limit: number | null = 200,
	auctionCoordinates?: string,
	fetchFn?: EventFetcher,
	verifySignatures = false,
) => fetchAuctionPathReleasesRead(readContextFor(fetchFn), auctionEventId, limit, auctionCoordinates, verifySignatures)

export const fetchAuctionVerdicts = (
	auctionEventId: string,
	limit: number | null = 500,
	auctionCoordinates?: string,
	validatorPubkeys?: string[],
	fetchFn?: EventFetcher,
) => fetchAuctionVerdictsRead(readContextFor(fetchFn), auctionEventId, limit, auctionCoordinates, validatorPubkeys)

// ---------------------------------------------------------------------------
// Auction Claim Order — Kind 16 order events linked to an auction via `a` tag
// ---------------------------------------------------------------------------

export const fetchAuctionClaimOrders = (auctionCoordinates: string) =>
	fetchAuctionClaimOrdersRead(createApplesauceReadContext(), auctionCoordinates)

export const auctionClaimOrdersQueryOptions = (auctionCoordinates: string) =>
	queryOptions({
		queryKey: [...auctionKeys.all, 'claimOrders', auctionCoordinates],
		queryFn: () => fetchAuctionClaimOrders(auctionCoordinates),
		enabled: !!auctionCoordinates,
		staleTime: 10000,
		refetchInterval: 10000,
	})

export const useAuctionClaimOrders = (auctionCoordinates: string) =>
	useQuery({
		...auctionClaimOrdersQueryOptions(auctionCoordinates),
	})

// ---------------------------------------------------------------------------
// Private auction claim — the sanctioned deviation (see the module docblock).
// ---------------------------------------------------------------------------

export type PrivateAuctionClaimLookupResult =
	| { status: 'found'; claim: PrivateAuctionClaimMessage }
	| { status: 'not_found' }
	| { status: 'unavailable'; reason: 'missing_marker_fields' | 'no_signer' | 'not_seller' | 'relay_error' }

const PRIVATE_AUCTION_CLAIM_GIFT_WRAP_PAGE_LIMIT = 100
const PRIVATE_AUCTION_CLAIM_GIFT_WRAP_MAX_PAGES = 5
const PRIVATE_AUCTION_CLAIM_GIFT_WRAP_WINDOW_SECONDS = 60 * 60 * 24
const PRIVATE_AUCTION_CLAIM_GIFT_WRAP_POST_MARKER_GRACE_SECONDS = 5 * 60

export const fetchPrivateAuctionClaimForMarker = async (publicMarker: NostrEventLike): Promise<PrivateAuctionClaimLookupResult> => {
	const markerFields = getAuctionClaimPublicMarkerFields({ pubkey: publicMarker.pubkey, tags: publicMarker.tags })
	if (!markerFields) return { status: 'unavailable', reason: 'missing_marker_fields' }

	const activeUser = await applesauceIo.getUser()
	if (!activeUser?.pubkey) return { status: 'unavailable', reason: 'no_signer' }
	if (activeUser.pubkey !== markerFields.sellerPubkey) return { status: 'unavailable', reason: 'not_seller' }

	const matches: PrivateAuctionClaimMessage[] = []
	const seenGiftWrapIds = new Set<string>()
	const markerCreatedAt = publicMarker.created_at
	const hasMarkerCreatedAt = Number.isSafeInteger(markerCreatedAt) && (markerCreatedAt ?? 0) > 0
	const since = hasMarkerCreatedAt ? Math.max(0, (markerCreatedAt ?? 0) - PRIVATE_AUCTION_CLAIM_GIFT_WRAP_WINDOW_SECONDS) : undefined
	let until = hasMarkerCreatedAt ? (markerCreatedAt ?? 0) + PRIVATE_AUCTION_CLAIM_GIFT_WRAP_POST_MARKER_GRACE_SECONDS : undefined

	// The private gift wrap is expected just before the public marker. A small
	// post-marker grace covers relay timestamp/clock skew while keeping the
	// lookup bounded at 5 pages / 500 seller-addressed gift wraps.
	for (let page = 0; page < PRIVATE_AUCTION_CLAIM_GIFT_WRAP_MAX_PAGES; page += 1) {
		const filter: NostrFilter = {
			kinds: [NIP59_GIFT_WRAP_KIND as unknown as NonNullable<NostrFilter['kinds']>[number]],
			'#p': [markerFields.sellerPubkey],
			limit: PRIVATE_AUCTION_CLAIM_GIFT_WRAP_PAGE_LIMIT,
			...(since !== undefined ? { since } : {}),
			...(until !== undefined ? { until } : {}),
		}

		let events: Awaited<ReturnType<typeof applesauceIo.fetchEvents>>
		try {
			events = await applesauceIo.fetchEvents(filter, { timeoutMs: 6000 })
		} catch (error) {
			// The applesauce adapter REJECTS on a subscription error (the NDK helper
			// this replaced resolved). Left uncaught, a relay error would throw out
			// of the query instead of the `unavailable` result the UI handles.
			// Keep the reason diagnosable without logging marker/claim data.
			// (review 2026-09-18)
			console.warn('[private-claim] relay read failed:', error instanceof Error ? error.message : String(error))
			return { status: 'unavailable', reason: 'relay_error' }
		}
		if (events.length === 0) break

		let oldestCreatedAt: number | undefined
		for (const giftWrap of events) {
			if (Number.isSafeInteger(giftWrap.created_at) && (oldestCreatedAt === undefined || (giftWrap.created_at ?? 0) < oldestCreatedAt)) {
				oldestCreatedAt = giftWrap.created_at
			}

			if (giftWrap.id && seenGiftWrapIds.has(giftWrap.id)) continue
			if (giftWrap.id) seenGiftWrapIds.add(giftWrap.id)

			try {
				const claim = await decryptPrivateAuctionClaimMessageForActiveSigner({
					giftWrap,
					expectedBuyerPubkey: markerFields.buyerPubkey,
					expectedSellerPubkey: markerFields.sellerPubkey,
					expectedOrderId: markerFields.orderId,
				})
				if (privateAuctionClaimMatchesPublicMarker(claim.payload, markerFields)) {
					matches.push(claim)
				}
			} catch {
				// Relay data is untrusted. Ignore malformed, unrelated, or undecryptable gift wraps without logging private payloads.
			}
		}

		if (matches.length > 0) break
		if (oldestCreatedAt === undefined) break

		const nextUntil = oldestCreatedAt - 1
		if (since !== undefined && nextUntil < since) break
		until = nextUntil
		if (until < 0) break
		if (seenGiftWrapIds.size === 0) {
			break
		}
	}

	if (matches.length === 0) return { status: 'not_found' }

	matches.sort((a, b) => {
		const createdAtDelta = (b.rumor.created_at ?? 0) - (a.rumor.created_at ?? 0)
		if (createdAtDelta !== 0) return createdAtDelta
		return (b.rumor.id ?? '').localeCompare(a.rumor.id ?? '')
	})

	return { status: 'found', claim: matches[0] }
}

export const privateAuctionClaimQueryOptions = (publicMarker: NostrEventLike | null | undefined, enabled: boolean = true) =>
	queryOptions({
		queryKey: [...auctionKeys.all, 'privateClaim', publicMarker?.id ?? ''],
		queryFn: () => {
			if (!publicMarker) return Promise.resolve<PrivateAuctionClaimLookupResult>({ status: 'not_found' })
			return fetchPrivateAuctionClaimForMarker(publicMarker)
		},
		enabled: enabled && !!publicMarker,
		staleTime: 10000,
	})

export const usePrivateAuctionClaimForOrder = (publicMarker: NostrEventLike | null | undefined, enabled: boolean = true) =>
	useQuery({
		...privateAuctionClaimQueryOptions(publicMarker, enabled),
	})
