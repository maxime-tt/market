/**
 * `platform/web/storefront/auctionListRead.ts` — the platform-side adapter that
 * turns the verified arena read (`platform/web/auctions/relay/arenaAuctionRead.ts`)
 * into the plain data the props-only `AuctionListBlock` renders.
 *
 * ## Why this lives here
 *
 * `ui/AGENTS.md:18-28` forbids `ui/` importing `@platform/…`, `nostr-tools` or
 * `applesauce-*`; `ui/AGENTS.md:38-41` says a data adapter "is invoked by the
 * platform/assembler and passed down as props". This is that adapter. The
 * block gets plain auction items and a read *state*; it never sees a relay, an
 * event or a promise.
 *
 * ## Why the live read, not `snapshot()`
 *
 * `snapshot()` is the bounded read, and the read module's own header records a
 * measured trap: the web transport's `fetchEvents` turns a connection failure
 * into an empty array, so on a bounded read a dead relay is indistinguishable
 * from an empty one (`arenaAuctionRead.ts:66-72`). That is exactly the
 * distinction a page must not lose — "no auctions" and "no relay answered" are
 * different sentences. So this adapter consumes `events()` and reports the
 * live health, which does keep the distinction.
 *
 * ## What "honest" means at this seam
 *
 * {@link arenaSurfaceStatus} (the sdk rule in
 * `sdk/commerce/auctions/arena/surfaces.ts`) maps the read's health to one of
 * five states and never invents a sixth. `incomplete` is returned while any
 * relay has **not been heard from at all** — a relay that refused the
 * subscription (a `CLOSED` naming a filter error, a refusal `NOTICE`) or that
 * could not be reached has answered
 * the question "will you serve this read?" and is a settled fact about that
 * relay, not silence. A read that has not heard from a relay it may still hear
 * from has no verdict about what exists; one that has heard from every relay is
 * `settled` and may state the lot's phase.
 *
 * The end time is derived from the **root** create's `created_at`
 * (`rootCreatedAt`, added to the view for this reason): the canonical version's
 * `created_at` moves forward when the seller edits a display field, and an end
 * time that moves when a title changes is not an end time.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { getReadContext } from '@platform/web/readContext'
import { webRelayPolicy } from '@platform/web/sdkNostrIo'
import { isAuctionIndexEnabled, useAuctionIndexRead, auctionHitD } from '@platform/web/auctions/relay/arenaIndexRead'
import type { AuctionSummary } from '@platform/web/browse/rabbitholeAuctionsClient'
import {
	arenaSurfaceRelayCounts,
	arenaSurfaceStatus,
	followedAuctionViews,
	projectArenaEvents,
	unadmittedCreateIds,
	type ArenaAuctionEvent,
	type ArenaAuctionSnapshot,
	type ArenaAuctionView,
	type ArenaRefusedEvent,
	type ArenaSurfaceStatus,
} from '@sdk/commerce/auctions/arena'
import { createWebArenaAuctionRead } from '@platform/web/auctions/relay/arenaAuctionRead'
import type { AuctionListItem } from '@ui/storefront/blocks/AuctionListBlock'

export interface AuctionListSelection {
	/** `mine` = the page author's auctions; `picked` = the explicit coordinates. */
	source: 'mine' | 'picked' | 'all'
	/** The page author, from the page event — never from the document. */
	seller: string
	/** Ordered `1440:<seller>:<d>` references, used when `source` is `picked`. */
	coordinates: readonly string[]
	limit: number
	/** Unix seconds. Supplied by the caller so the projection stays pure. */
	now: number
	/** Order for `all` (ADR-0028). Defaults to `ending`, the original rule. */
	sort?: 'ending' | 'popular' | 'newest'
}

export interface AuctionListData {
	items: AuctionListItem[]
	/** Requested coordinates the read did not deliver. */
	missing: string[]
	status: ArenaSurfaceStatus
	relayHealth: { answered: number; total: number }
}

/** One canonical auction view → the block's plain card model. */
export function toAuctionListItem(view: ArenaAuctionView, now: number): AuctionListItem {
	const duration = view.content.durationSec
	// A create with no duration has no end to state. `0` is treated the same:
	// an auction that lasts zero seconds is not a fact this block will assert.
	const endsAt = duration !== null && duration > 0 ? view.rootCreatedAt + duration : null
	const phase: AuctionListItem['phase'] = endsAt === null ? 'unknown' : now < endsAt ? 'open' : 'ended'
	// `verdicts` arrives sorted by height descending (`arenaAuctionRead.ts:901`),
	// so the first entry is the highest-anchored verdict the read saw. Anything
	// else would pick an older state over a newer one.
	const verdict = view.verdicts[0]?.outcome ?? null
	return {
		coordinate: view.coordinate,
		seller: view.seller,
		d: view.d,
		title: view.content.title,
		imageUrl: view.content.image,
		startingBid: view.content.startPrice,
		topBidTotal: view.topBid?.total ?? null,
		bidCount: view.bids.length,
		endsAt,
		startsAt: view.rootCreatedAt,
		phase,
		verdict,
	}
}

/**
 * Pure selection over a projected snapshot.
 *
 * `mine` keeps the snapshot's own order (newest `created_at` first, the read's
 * rule). `picked` keeps the **document's** order — the author chose a sequence,
 * and a marketplace listing does not get to reorder it.
 */
export function selectAuctionList(
	snapshot: ArenaAuctionSnapshot,
	selection: AuctionListSelection,
): { items: AuctionListItem[]; missing: string[] } {
	const limit = Math.max(0, selection.limit)
	// Discovery follows only what the chain accepted: a lot with no
	// create-admission fact read (`arena.createadmit.v1`, kind 1449) is not a lot
	// this block may show, in any of its three sources. The block's own notice then
	// states the coordinate was either not carried by a relay or not accepted.
	const followed = followedAuctionViews(snapshot.auctions)
	if (selection.source === 'mine') {
		return {
			items: followed
				.filter((auction) => auction.seller === selection.seller)
				.slice(0, limit)
				.map((auction) => toAuctionListItem(auction, selection.now)),
			missing: [],
		}
	}

	if (selection.source === 'all') {
		// Live first, soonest-ending at the top (what a visitor can still bid on),
		// then everything else in the read's own newest-first order.
		// `popular` puts the most-bid live lots first; `newest` keeps the read's
		// newest-first order. Live lots always lead: a front page shows what a
		// visitor can still bid on before what is over.
		const projected = followed.map((auction) => toAuctionListItem(auction, selection.now))
		const live = projected.filter((item) => item.phase === 'open')
		const sort = selection.sort ?? 'ending'
		if (sort === 'ending') live.sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity))
		else if (sort === 'popular') live.sort(byPopularity)
		const rest = projected.filter((item) => item.phase !== 'open')
		return { items: [...live, ...rest].slice(0, limit), missing: [] }
	}

	const byCoordinate = new Map(followed.map((auction) => [auction.coordinate, auction]))
	const items: AuctionListItem[] = []
	const missing: string[] = []
	for (const coordinate of selection.coordinates) {
		const auction = byCoordinate.get(coordinate)
		if (auction === undefined) missing.push(coordinate)
		else if (items.length < limit) items.push(toAuctionListItem(auction, selection.now))
	}
	return { items, missing }
}

/** Most bids first, then the higher top bid, then the sooner end. */
export function byPopularity(a: AuctionListItem, b: AuctionListItem): number {
	return (
		b.bidCount - a.bidCount ||
		(b.topBidTotal ?? b.startingBid ?? 0) - (a.topBidTotal ?? a.startingBid ?? 0) ||
		(a.endsAt ?? Infinity) - (b.endsAt ?? Infinity)
	)
}

/**
 * The cover lot (ADR-0028). `picked` is the one coordinate the editor chose;
 * `auto` is the live lot with the most bids, else the newest lot read.
 */
export function selectCoverAuction(
	snapshot: ArenaAuctionSnapshot,
	selection: { source: 'auto' | 'picked'; coordinates: readonly string[]; now: number },
): { item: AuctionListItem; description: string | null } | null {
	let view: ArenaAuctionView | undefined
	if (selection.source === 'picked') {
		const coordinate = selection.coordinates[0]
		view = coordinate ? snapshot.auctions.find((auction) => auction.coordinate === coordinate) : undefined
	} else {
		const ranked = snapshot.auctions
			.map((auction) => ({ auction, item: toAuctionListItem(auction, selection.now) }))
			.filter(({ item }) => item.phase === 'open')
			.sort((a, b) => byPopularity(a.item, b.item))
		view = ranked[0]?.auction ?? snapshot.auctions[0]
	}
	return view ? { item: toAuctionListItem(view, selection.now), description: view.content.description } : null
}

/** The live figures the ticker can state, all derived from the read. */
export interface AuctionTickerStats {
	live: number
	closingNext: AuctionListItem | null
	topBid: number | null
	bidsToday: number
}

export function auctionTickerStats(snapshot: ArenaAuctionSnapshot, now: number): AuctionTickerStats {
	const projected = snapshot.auctions.map((auction) => toAuctionListItem(auction, now))
	const live = projected.filter((item) => item.phase === 'open')
	const closingNext = [...live].sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity))[0] ?? null
	const topBid = live.reduce<number | null>(
		(best, item) => (item.topBidTotal !== null && (best === null || item.topBidTotal > best) ? item.topBidTotal : best),
		null,
	)
	const dayAgo = now - 86_400
	let bidsToday = 0
	for (const auction of snapshot.auctions) for (const bid of auction.bids) if (bid.createdAt >= dayAgo) bidsToday += 1
	return { live: live.length, closingNext, topBid, bidsToday }
}

/**
 * How many lots to ask create-admissions for early (ADR-0043): the most the
 * Closing soon block can show (its editor caps `closingLimit` at 8).
 */
export const EARLY_ADMISSION_LOTS = 8
/** How long the early create-admission read may take before the page moves on. */
export const EARLY_ADMISSION_DEADLINE_MS = 4000

/**
 * The create ids worth asking admissions for now: the first `limit` lots in the
 * Closing soon order (open lots soonest-ending first, then the rest in read
 * order) that have no admission yet and were not asked for already.
 */
export function earlyAdmissionIds(
	snapshot: ArenaAuctionSnapshot,
	events: readonly ArenaAuctionEvent[],
	asked: ReadonlySet<string>,
	now: number,
	limit: number = EARLY_ADMISSION_LOTS,
): string[] {
	const projected = snapshot.auctions.map((view) => ({ id: view.rootEventId, item: toAuctionListItem(view, now) }))
	const open = projected
		.filter(({ item }) => item.phase === 'open')
		.sort((a, b) => (a.item.endsAt ?? Infinity) - (b.item.endsAt ?? Infinity))
	const rest = projected.filter(({ item }) => item.phase !== 'open')
	const unadmitted = new Set(unadmittedCreateIds(events))
	return [...open, ...rest]
		.slice(0, limit)
		.map(({ id }) => id)
		.filter((id) => unadmitted.has(id) && !asked.has(id))
}

/** The read state the hook publishes; projection happens at render, with a fresh `now`. */
export interface AuctionListReadState {
	snapshot: ArenaAuctionSnapshot | null
	status: ArenaSurfaceStatus
	relayHealth: { answered: number; total: number }
}

const EMPTY_STATE: AuctionListReadState = {
	snapshot: null,
	status: 'loading',
	relayHealth: { answered: 0, total: 0 },
}

/**
 * Consume one live read to its caught-up marker.
 *
 * Ends the subscription: this is a page section, not a live feed, and the read
 * module's live read keeps the dead-relay distinction that `snapshot()` loses.
 * Never throws for network reasons — a failed relay is health, not an error.
 */
/** How often a running read re-projects and reports progress. */
export const PROGRESS_INTERVAL_MS = 250

export async function collectAuctionListRead(
	read: ReturnType<typeof createWebArenaAuctionRead>,
	options: { signal?: AbortSignal; onProgress?: (state: AuctionListReadState) => void } = {},
): Promise<AuctionListReadState> {
	const byId = new Map<string, ArenaAuctionEvent>()
	const refusals: ArenaRefusedEvent[] = []
	let snapshot = projectArenaEvents([])
	// The first batch reports at once (the cover lot paints early); later ones are batched.
	let lastProgressAt = 0
	// Closing soon lists only lots the chain accepted, and the relay sends the
	// acceptances after every lot (filter by filter, ~250 KB). Ask for the
	// acceptances of the lots it can show as soon as they appear (ADR-0043).
	const asked = new Set<string>()
	// Cancelled when the main answer ends: the end-of-read step below asks for
	// every admission still missing, so nothing waits on these.
	const early = new AbortController()
	const stopEarly = () => early.abort()
	options.signal?.addEventListener('abort', stopEarly, { once: true })
	const merge = (events: readonly ArenaAuctionEvent[]) => {
		for (const event of events) {
			const prior = byId.get(event.id)
			if (prior === undefined) byId.set(event.id, event)
			else for (const relay of event.relays) if (!prior.relays.includes(relay)) prior.relays.push(relay)
		}
	}
	const askEarly = () => {
		const events = [...byId.values()]
		const ids = new Set(earlyAdmissionIds(snapshot, events, asked, Math.floor(Date.now() / 1000)))
		if (ids.size === 0) return
		for (const id of ids) asked.add(id)
		const creates = events.filter((event) => event.type === 'create' && ids.has(event.id))
		// Each relay's answer is shown as it lands: our own relay answers in a
		// fraction of the time the public relays take on a slow line.
		read
			.missingCreateAdmissions(creates, {
				signal: early.signal,
				deadlineMs: EARLY_ADMISSION_DEADLINE_MS,
				onRelayAnswer: (answer) => {
					if (early.signal.aborted) return
					merge(answer.events)
					refusals.push(...answer.refusals)
					snapshot = projectArenaEvents([...byId.values()], snapshot.health, refusals)
					options.onProgress?.({ snapshot, status: 'loading', relayHealth: arenaSurfaceRelayCounts(snapshot.health) })
				},
			})
			.catch(() => {})
	}

	try {
		for await (const item of read.events({ signal: options.signal })) {
			if (item.type === 'events') {
				for (const event of item.events) {
					const prior = byId.get(event.id)
					if (prior === undefined) byId.set(event.id, event)
					else for (const relay of event.relays) if (!prior.relays.includes(relay)) prior.relays.push(relay)
				}
				// Project and report at most every PROGRESS_INTERVAL_MS. Re-projecting every lot and
				// re-rendering the page per relay batch kept the main thread so busy that the read
				// could not drain its queue before the deadline (worst on a phone CPU).
				const now = Date.now()
				if (now - lastProgressAt >= PROGRESS_INTERVAL_MS) {
					lastProgressAt = now
					snapshot = projectArenaEvents([...byId.values()], snapshot.health, refusals)
					options.onProgress?.({ snapshot, status: 'loading', relayHealth: arenaSurfaceRelayCounts(snapshot.health) })
					askEarly()
				}
				continue
			}
			if (item.type === 'refused') {
				refusals.push(...item.refusals)
				continue
			}
			stopEarly()
			snapshot = projectArenaEvents([...byId.values()], item.health, refusals)
			break
		}

		// This block lists only the lots the chain accepted
		// (`followedAuctionViews`), and the read's own budget can leave those
		// acceptances behind: kind 1449 is one window shared with the committed
		// ends and the bid admissions, and the relay answers the arena REQ filter by
		// filter — the admissions are the tail a read may not have consumed when it
		// reaches its deadline. Ask for exactly the missing ones, once, by the
		// create's own id, and project again: the same rule
		// `collectArenaSurfacesRead` applies.
		if (unadmittedCreateIds([...byId.values()]).length > 0) {
			const fetched = await read.missingCreateAdmissions([...byId.values()], { signal: options.signal })
			merge(fetched.events)
			refusals.push(...fetched.refusals)
			if (fetched.events.length > 0 || fetched.refusals.length > 0) {
				snapshot = projectArenaEvents([...byId.values()], snapshot.health, refusals)
			}
		}
	} finally {
		stopEarly()
		options.signal?.removeEventListener('abort', stopEarly)
		read.close()
	}

	return {
		snapshot,
		status: arenaSurfaceStatus(snapshot.health),
		relayHealth: arenaSurfaceRelayCounts(snapshot.health),
	}
}

/**
 * The React seam for the storefront slot.
 *
 * The relays are the app's own query relays (`webRelayPolicy('query')`, the
 * same choice `createWebArenaAuctionRead` documents) and the store is the
 * shared read context's — admission stays the store's job.
 *
 * `now` is deliberately **not** a dependency: it is projection input, not read
 * input, and a subscription that reopens when the clock ticks is a subscription
 * that never settles.
 */
export function useAuctionListRead(): AuctionListReadState {
	const [state, setState] = useState<AuctionListReadState>(EMPTY_STATE)

	const relays = useMemo(() => [...webRelayPolicy('query')], [])
	const relaysKey = relays.join('|')

	useEffect(() => {
		const controller = new AbortController()
		let cancelled = false

		const read = createWebArenaAuctionRead({
			relays,
			// `EventStorePort` is structural; the read context's store is the same
			// port typed over the normalized event shape.
			store: getReadContext().store as unknown as EventStorePort<Event>,
		})

		void collectAuctionListRead(read, {
			signal: controller.signal,
			onProgress: (progress) => {
				if (!cancelled) setState(progress)
			},
		})
			.then((result) => {
				if (!cancelled) setState(result)
			})
			.catch(() => {
				if (!cancelled) setState((previous) => ({ ...previous, status: 'error' }))
			})

		return () => {
			cancelled = true
			controller.abort()
			read.close()
		}
	}, [relays, relaysKey])

	return state
}
/**
 * One auction read shared by every block on the page (ADR-0028).
 *
 * The magazine home puts four auction-backed blocks on one page — ticker,
 * cover, closing soon, featured — and each opening its own subscription would
 * read the same relays four times. They subscribe to one shared read instead.
 * The read starts with the first subscriber and closes a few seconds after the
 * last one leaves; the last result is kept so a remount (or the editor
 * re-rendering a block) starts from what was already read.
 */
type SharedRead = {
	state: AuctionListReadState
	listeners: Set<() => void>
	stop: (() => void) | null
	idleTimer: ReturnType<typeof setTimeout> | null
	startedAt: number
}

const shared: SharedRead = { state: EMPTY_STATE, listeners: new Set(), stop: null, idleTimer: null, startedAt: 0 }

/** A settled read older than this is read again on the next mount. */
const SHARED_READ_TTL_MS = 60_000

function publish(next: AuctionListReadState) {
	shared.state = next
	for (const listener of shared.listeners) listener()
}

function startSharedRead() {
	const controller = new AbortController()
	let cancelled = false
	const read = createWebArenaAuctionRead({
		relays: [...webRelayPolicy('query')],
		store: getReadContext().store as unknown as EventStorePort<Event>,
	})
	shared.startedAt = Date.now()
	void collectAuctionListRead(read, {
		signal: controller.signal,
		onProgress: (progress) => {
			// Keep showing the previous result until the new read has something.
			if (!cancelled && (progress.snapshot?.auctions.length ?? 0) > 0) publish(progress)
		},
	})
		.then((result) => {
			if (!cancelled) publish(result)
		})
		.catch(() => {
			if (!cancelled) publish({ ...shared.state, status: 'error' })
		})
	shared.stop = () => {
		cancelled = true
		controller.abort()
		read.close()
	}
}

function subscribeShared(listener: () => void): () => void {
	// With the lots index selected, every auction block on the page reads the
	// index (`useAuctionBlockSource`), so the shared relay read is not opened at
	// all: no subscription, no REQ. The provider is a boot-time switch, so this is
	// decided once per mount rather than re-read per render.
	if (isAuctionIndexEnabled()) return () => {}
	shared.listeners.add(listener)
	if (shared.idleTimer) {
		clearTimeout(shared.idleTimer)
		shared.idleTimer = null
	}
	const stale = Date.now() - shared.startedAt > SHARED_READ_TTL_MS
	if (!shared.stop || (stale && shared.state.status !== 'loading')) {
		shared.stop?.()
		startSharedRead()
	}
	return () => {
		shared.listeners.delete(listener)
		if (shared.listeners.size === 0 && !shared.idleTimer) {
			shared.idleTimer = setTimeout(() => {
				shared.idleTimer = null
				if (shared.listeners.size > 0) return
				shared.stop?.()
				shared.stop = null
			}, 5_000)
		}
	}
}

export function useSharedAuctionListRead(): AuctionListReadState {
	return useSyncExternalStore(
		subscribeShared,
		() => shared.state,
		() => EMPTY_STATE,
	)
}

/** A clock that ticks once a second, for the countdowns. */
export function useNowSeconds(): number {
	const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
	useEffect(() => {
		const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
		return () => clearInterval(timer)
	}, [])
	return now
}

// =========================================================================
// The lots index as a second source (default-off)
// =========================================================================

/**
 * The auction blocks' two sources, behind one hook.
 *
 * When the host selected the lots index (`AUCTION_INDEX_PROVIDER=rabbithole`),
 * every auction-backed block on the page reads the index instead of relays: the
 * shared relay read is not even opened (`subscribeShared` returns without
 * subscribing), and the blocks project the index's summary frame. With the
 * provider off, the source is the relay read and every helper below delegates to
 * the snapshot functions above — the same code path as before this source
 * existed, which is the default-off guarantee.
 *
 * The index and the relay read are called unconditionally (rules of hooks); the
 * index query is disabled while the provider is `local`, so it dials nothing
 * then.
 */
export interface AuctionBlockSource {
	/** The index hits, when the index is the page's source; else `null`. */
	indexHits: readonly AuctionSummary[] | null
	/** The relay snapshot, when the relay read is the source; else `null`. */
	snapshot: ArenaAuctionSnapshot | null
	status: ArenaSurfaceStatus
	relayHealth: { answered: number; total: number }
}

export function useAuctionBlockSource(): AuctionBlockSource {
	const indexEnabled = isAuctionIndexEnabled()
	const relay = useSharedAuctionListRead()
	const index = useAuctionIndexRead()
	if (indexEnabled) {
		return { indexHits: index.hits, snapshot: null, status: index.status, relayHealth: index.relayHealth }
	}
	return { indexHits: null, snapshot: relay.snapshot, status: relay.status, relayHealth: relay.relayHealth }
}

/**
 * One index hit → the block's plain card model, or `null` for a lot discovery
 * must not show. The gate is `createAdmitted` — the index's own statement of the
 * create-admission rule `followedAuctionViews` applies on the relay side — so a
 * coordinate whose **create** the chain has not admitted is dropped, not
 * rendered. (`admittedCount` is *bid* admission, a different fact, and is `0`
 * for a normal open lot.)
 *
 * The block model's `endsAt` is the **create-derived** end by contract
 * (`AuctionListItem`), which the index states directly; the committed end the
 * index also carries is not this model's field. `startsAt` is `null`: the index
 * carries no root `created_at`, so the card states no start rather than
 * inventing one.
 */
export function auctionHitToListItem(hit: AuctionSummary, now: number): AuctionListItem | null {
	if (!hit.createAdmitted) return null
	const endsAt = hit.createDerivedEndsAt
	const phase: AuctionListItem['phase'] = endsAt === null ? 'unknown' : now < endsAt ? 'open' : 'ended'
	return {
		coordinate: hit.coordinate,
		seller: hit.seller,
		d: auctionHitD(hit),
		title: hit.title.trim().length > 0 ? hit.title : null,
		imageUrl: hit.imageUrl,
		startingBid: hit.startingBid,
		topBidTotal: hit.topBidTotal,
		bidCount: hit.bidCount,
		endsAt,
		startsAt: null,
		phase,
		verdict: hit.verdict,
	}
}

/** Every hit the index may show, in the index's own order. */
export function auctionHitsToItems(hits: readonly AuctionSummary[], now: number): AuctionListItem[] {
	const items: AuctionListItem[] = []
	for (const hit of hits) {
		const item = auctionHitToListItem(hit, now)
		if (item !== null) items.push(item)
	}
	return items
}

/**
 * Pure selection over already-projected items — the index counterpart of
 * {@link selectAuctionList}.
 *
 * The admission gate is **not** applied here: on the relay side it lives in
 * `followedAuctionViews` before projection, and on the index side in
 * {@link auctionHitToListItem}. Applying it a second time would be a second rule
 * to keep in step. The three sources (`mine`, `all`, `picked`) and their orders
 * are the same as `selectAuctionList`.
 */
export function selectAuctionListItems(
	items: readonly AuctionListItem[],
	selection: AuctionListSelection,
): { items: AuctionListItem[]; missing: string[] } {
	const limit = Math.max(0, selection.limit)
	if (selection.source === 'mine') {
		return { items: items.filter((item) => item.seller === selection.seller).slice(0, limit), missing: [] }
	}

	if (selection.source === 'all') {
		const live = items.filter((item) => item.phase === 'open')
		const sort = selection.sort ?? 'ending'
		if (sort === 'ending') live.sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity))
		else if (sort === 'popular') live.sort(byPopularity)
		const rest = items.filter((item) => item.phase !== 'open')
		return { items: [...live, ...rest].slice(0, limit), missing: [] }
	}

	const byCoordinate = new Map(items.map((item) => [item.coordinate, item]))
	const selected: AuctionListItem[] = []
	const missing: string[] = []
	for (const coordinate of selection.coordinates) {
		const item = byCoordinate.get(coordinate)
		if (item === undefined) missing.push(coordinate)
		else if (selected.length < limit) selected.push(item)
	}
	return { items: selected, missing }
}

/**
 * The cover lot over items. The index carries no lot description, so the
 * `summary` a cover block shows is `null` when the index is the source; the lot
 * itself is chosen by the same rule `selectCoverAuction` uses (live lots by
 * popularity, else the first item).
 */
export function selectCoverAuctionFromItems(
	items: readonly AuctionListItem[],
	selection: { source: 'auto' | 'picked'; coordinates: readonly string[]; now: number },
): { item: AuctionListItem; description: string | null } | null {
	if (selection.source === 'picked') {
		const coordinate = selection.coordinates[0]
		const item = coordinate ? items.find((candidate) => candidate.coordinate === coordinate) : undefined
		return item ? { item, description: null } : null
	}
	const ranked = items.filter((item) => item.phase === 'open').sort(byPopularity)
	const item = ranked[0] ?? items[0]
	return item ? { item, description: null } : null
}

/**
 * The ticker figures over items. `bidsToday` is `0` — the index aggregates bids
 * at ingest and carries no per-bid timestamps, so a source that has only items
 * states no "bids today" figure rather than guessing one.
 */
export function auctionTickerStatsFromItems(items: readonly AuctionListItem[], now: number): AuctionTickerStats {
	const live = items.filter((item) => item.phase === 'open')
	const closingNext = [...live].sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity))[0] ?? null
	const topBid = live.reduce<number | null>(
		(best, item) => (item.topBidTotal !== null && (best === null || item.topBidTotal > best) ? item.topBidTotal : best),
		null,
	)
	return { live: live.length, closingNext, topBid, bidsToday: 0 }
}

/** The bento's lots over items — the index counterpart of `selectBentoLots`. */
export function selectBentoLotsFromItems(
	items: readonly AuctionListItem[],
	selection: { source: 'auto' | 'picked'; coordinates: readonly string[]; now: number },
): AuctionListItem[] {
	if (selection.source === 'picked') {
		return selectAuctionListItems(items, {
			source: 'picked',
			seller: '',
			coordinates: selection.coordinates,
			limit: 4,
			now: selection.now,
		}).items
	}
	const projected = items.filter((item) => item.imageUrl)
	const live = projected.filter((item) => item.phase === 'open').sort(byPopularity)
	const rest = projected.filter((item) => item.phase !== 'open')
	return [...live, ...rest].slice(0, 4)
}

// The source-agnostic seams the slots call. Each keeps the relay path on its
// original snapshot function — byte-identical when the provider is off — and
// sends the index path through the item functions above.

export function blockAuctionList(
	source: AuctionBlockSource,
	selection: AuctionListSelection,
): { items: AuctionListItem[]; missing: string[] } {
	if (source.indexHits !== null) return selectAuctionListItems(auctionHitsToItems(source.indexHits, selection.now), selection)
	if (source.snapshot !== null) return selectAuctionList(source.snapshot, selection)
	return { items: [], missing: selection.source === 'picked' ? [...selection.coordinates] : [] }
}

export function blockCoverAuction(
	source: AuctionBlockSource,
	selection: { source: 'auto' | 'picked'; coordinates: readonly string[]; now: number },
): { item: AuctionListItem; description: string | null } | null {
	if (source.indexHits !== null) return selectCoverAuctionFromItems(auctionHitsToItems(source.indexHits, selection.now), selection)
	if (source.snapshot !== null) return selectCoverAuction(source.snapshot, selection)
	return null
}

export function blockTickerStats(source: AuctionBlockSource, now: number): AuctionTickerStats | null {
	if (source.indexHits !== null) return auctionTickerStatsFromItems(auctionHitsToItems(source.indexHits, now), now)
	if (source.snapshot !== null) return auctionTickerStats(source.snapshot, now)
	return null
}
