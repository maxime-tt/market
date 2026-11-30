/**
 * `ArenaAuctionLotHost.tsx` — the platform binding for the `/auctions/<d>`
 * detail experience.
 *
 * It does three things the pure `ui/auction/arena/*` surfaces may not:
 *
 * 1. **Reads the relays.** {@link useArenaLotRead} consumes the verified arena
 *    read (`auctionSurfacesRead.ts` → `arenaAuctionRead.ts`). While a lot page is
 *    open it is a **live** subscription that never closes: the collector keeps
 *    consuming past the read's caught-up marker and reopens the read when it ends
 *    (a read ends at its own deadline), so another bidder's bid, the chain's
 *    anti-snipe extension or a later admission reaches the page without a reload.
 *    Its state is an accumulator, so reopening never blanks the page. A reopen is
 *    still driven by a key (`refreshKey`) for a published bid, the panel's settle
 *    poll, an identity transition and the page's own retry — a relay must serve a
 *    bid, never the app's own optimism (`AuctionBidHost.tsx:51-57`).
 * 2. **Projects** one canonical `ArenaAuctionView` into the plain read-models
 *    the surfaces render (`toAuctionDetailModel`, `toVerdictPanelModel`) and
 *    resolves the route's `d` to a lot (`arenaLotRead.ts`).
 * 3. **Injects the hosts** the `ui/` views require as props: the real bid panel
 *    (`AuctionBidHost`) into the detail's `bidPanel` slot, and the seller /
 *    validator identity nodes.
 *
 * The view layer never sees a relay, an event or a promise
 * (`ui/AGENTS.md:18-28`, `ui/AGENTS.md:120`). This file is the assembler.
 *
 * ## What it refuses to say
 *
 * - **Not found is said only from a settled read.** {@link CatalogueDetailView}
 *   renders the correct sentence for whatever `status` it is handed, so this host
 *   passes the read's real status through and never upgrades a partial read to
 *   "no such auction".
 * - **A bare `d` with several sellers is ambiguous, not guessed**
 *   (`arenaLotRead.ts`): the host lists the candidates and renders no lot.
 * - **The verdict panel infers no winner.** The host builds its model from
 *   `toVerdictPanelModel` and never reads a quorum — that rule is the panel's
 *   (`verdict-panel.tsx:23-41`), and there is no quorum to apply.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '@tanstack/react-store'
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { getAppRelayUrl, getReadContext } from '@platform/web/readContext'
import { webRelayPolicy } from '@platform/web/sdkNostrIo'
import { ndkStore } from '@platform/web/ndk/ndkStore'
import { authStore } from '@platform/web/auth/authStore'
import { createWebArenaParamsRead, ARENA_PARAMS_REFRESH_MS } from '@platform/web/auctions/relay/arenaParamsRead'
import { arenaParamsRelays } from '@sdk/commerce/auctions/arena'
import {
	ARENA_CHAIN_CLOCK_STALE_AFTER_SEC,
	arenaChainClock,
	arenaChainClockStoodStillSec,
	arenaLotFilters,
	arenaLotFollowUpFilters,
	type ArenaAuctionView,
} from '@sdk/commerce/auctions/arena'
import { createWebArenaAuctionRead } from '@platform/web/auctions/relay/arenaAuctionRead'
import { toAuctionDetailModel, toVerdictPanelModel } from '@sdk/commerce/auctions/arena'
import {
	collectArenaSurfacesRead,
	createArenaSurfacesReadAccumulator,
	type ArenaSurfacesReadAccumulator,
	type ArenaSurfacesReadState,
} from '@platform/web/auctions/relay/auctionSurfacesRead'
import { ArenaVerdictPanel } from '@ui/auction/arena/verdict-panel'
import { LiveStreamHost } from '@platform/web/auctions/live/LiveStreamHost'
import { useLiveStream } from '@platform/web/auctions/live/useLiveStream'
import { useLivePresence } from '@platform/web/auctions/live/useLivePresence'
import { LiveStreamSlot } from '@ui/auctions/arena-lot/LiveStreamSlot'
import { deriveLiveActivityStatus } from '@sdk/core/nostr/nip53'
import { ArenaLotView } from '@ui/auctions/arena-lot/arena-lot-view'
import { getNormalizedProfileDisplayName, useProfile } from '@platform/web/profiles/profileQuery'
import { chainClockLabel, shortKey } from '@ui/auction/arena/model'
import type { ArenaRelayCounts, ArenaSurfaceStatus } from '@sdk/commerce/auctions/arena'
import { useAuctionBidController } from '@platform/web/auctions/relay/AuctionBidHost'
import { arenaChainAdvancing } from '@sdk/commerce/auctions/arena'
import { AvatarHost, UserCardHost } from '@platform/web/profiles/userCardHosts'
import { AuctionFulfilmentHost } from '@platform/web/dashboard/AuctionFulfilmentHost'
import { setWatchedLot } from '@platform/web/auctions/watchedLot'
import { arenaAuctionCoordinate, lotHref, resolveArenaLot, type ArenaLotLookup } from '@sdk/commerce/auctions/arena'
import { LiveChatPanel } from '@platform/web/messaging/LiveChatPanel'
import { AddToListButton } from '@platform/web/lists/AddToListButton'
import { ARENA_AUCTION_CREATE_KIND } from '@sdk/commerce/auctions/constants'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'

/** Before the first relay result arrives: not "no auction", just "not read yet". */
const EMPTY_READ: ArenaSurfacesReadState = {
	snapshot: null,
	status: 'loading',
	relayHealth: { answered: 0, total: 0 },
	chainClock: null,
}

/**
 * The lot read: **live** while the page is open, reopenable by `refreshKey`.
 *
 * A near-twin of `useArenaSurfacesRead` (`auctionSurfacesRead.ts:306-342`) with
 * three differences: a named lot's read stays subscribed (`live`), the key, and
 * **lot-scoped filters**. The read logic is **not** duplicated — both shells call
 * the same {@link collectArenaSurfacesRead} over the same
 * `createWebArenaAuctionRead`; the lot detail asks for one lot
 * (`arenaLotFilters`) instead of subscribing to the whole-arena firehose, which
 * is the subscription the app relay is slow to answer. The accumulator behind the
 * key is what keeps a reopen from blanking the page: a route that could not bump a
 * key could watch a just-published bid never appear, and one that restarted its
 * read on every bump would show "Reading the auction from relays…" for as long as
 * the new REQ took.
 *
 * `enabled: false` skips the read altogether and leaves the state at its empty
 * (`loading`) value — for the index route, whose grid and featured lot are served
 * by the lots index when the provider is on, so no relay is dialled for a
 * whole-arena read nothing on the page renders. It mirrors `useArenaSurfacesRead`
 * (`auctionSurfacesRead.ts:296-302`) so a caller keeps the hook call
 * unconditional (rules of hooks) and passes the switch instead of the hook
 * disappearing. Defaults to `true`: a caller that does not know about the index
 * keeps the read, which is the default-off guarantee.
 */
export function useArenaLotRead(init: ArenaLotReadInit): ArenaSurfacesReadState {
	const { d, seller, refreshKey, enabled = true } = init
	const [state, setState] = useState<ArenaSurfacesReadState>(EMPTY_READ)

	// The relay set is the app's own query relays, read **live** from `ndkStore`
	// rather than snapshotted at mount: a relay a login adds joins an already-open
	// read instead of waiting for the next remount. The selector keeps this host
	// from re-rendering for a store change that did not move the list; `relaysKey`
	// is what makes the effect re-subscribe when the set itself changes.
	const explicitRelayUrls = useStore(ndkStore, (state) => state.explicitRelayUrls)
	const relays = useMemo(() => [...explicitRelayUrls], [explicitRelayUrls])
	const relaysKey = relays.join('|')

	// What a previous read of this same lot already collected. A reopen — a
	// published bid, the bid panel's settle poll, an identity transition, a manual
	// retry — continues that read instead of restarting it: a fresh read starts
	// with an empty projection, so the page would blank to "Reading the auction
	// from relays…" for as long as the new REQ took.
	const readRef = useRef<{ lot: string; accumulator: ArenaSurfacesReadAccumulator } | null>(null)

	useEffect(() => {
		if (!enabled) return
		const lot = `${d ?? ''}|${seller ?? ''}`
		if (readRef.current?.lot !== lot) readRef.current = { lot, accumulator: createArenaSurfacesReadAccumulator() }
		const accumulator = readRef.current.accumulator

		const controller = new AbortController()
		let cancelled = false

		const read = createWebArenaAuctionRead({
			relays,
			store: getReadContext().store as unknown as EventStorePort<Event>,
			// `d === null` is the whole-arena read the auctions index needs (its list
			// and its featured lot); a lot page names its lot and asks for that one.
			filters: d === null ? undefined : arenaLotFilters(seller, d),
			// A bid's `a` value is 106 chars (…:uuid), which the relay's index
			// refuses, so its bids are only findable by the bid's `e` = the create's
			// event id — knowable only after the create arrives. The base REQ keeps
			// `#a` for relays that index it; this second REQ adds `#e`. A chain
			// **refusal** of this create (kind 1450) has that same `#e` address and
			// no coordinate at all, so it is read here too: without it the refusal
			// for the very lot on screen could never arrive, and the lot page's
			// refusal copy and the create panel's `refused` state would stay
			// unreachable. The whole-arena read already asks for every bid kind, so
			// it has no follow-up to add. The create-admissions its gate reads are
			// not a follow-up either: the read asks for the missing ones when it has
			// reported (`ArenaAuctionRead.missingCreateAdmissions`).
			followUpFilters: d === null ? undefined : arenaLotFollowUpFilters(seller, d),
		})

		void collectArenaSurfacesRead(read, {
			signal: controller.signal,
			// **A named lot stays subscribed while its page is open.** The read keeps
			// delivering past its caught-up marker and the collector reopens it when
			// it ends (a read ends at its own deadline), so another bidder's bid, a
			// chain anti-snipe extension (kind 1449, `arena.lot.v1`) or a later
			// admission reaches the page without a reload. The whole-arena read
			// (`d === null`, the index) is deliberately left one-shot: it is the
			// firehose, and a cycle cut at the read's deadline would never catch up.
			live: d !== null && relays.length > 0,
			accumulator,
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
		// `relays` is memoized (stable); `relaysKey` re-subscribes if the set
		// itself changes; `refreshKey` is the deliberate reopen; the lot identity
		// decides which filters are asked for; `enabled` is the index switch that
		// turns the whole read off without a conditional hook call.
	}, [enabled, relays, relaysKey, refreshKey, d, seller])

	return state
}

/**
 * The chain's effective `min_increment_bps`, from the committed kind-1448 params
 * event (`arenaParamsRead.ts`), exactly as the bid funding path reads the
 * committee key and mint. `null` until the read answers — so the bid floor
 * refuses rather than inventing a raise while the term is unknown.
 *
 * It is a separate read from the auction surfaces because the params are a
 * different event family (1448, not the 1440-series); the read never rejects (a
 * relay that fails resolves to `params: null`), and it is **re-read** on a slow
 * cadence ({@link ARENA_PARAMS_REFRESH_MS}) while the page is open, because
 * `arena init` can rotate the terms under a page that outlives the init it read
 * them at. A re-read that fails keeps the term the page already had: a floor it
 * has named once is not blanked by a relay that went quiet, and `null` stays for
 * "no term was ever read". The read is never polled on a bid — the funding path
 * does that itself (see the module doc).
 */
function useArenaMinIncrementBps(): number | null {
	const [bps, setBps] = useState<number | null>(null)
	useEffect(() => {
		let cancelled = false
		const read = createWebArenaParamsRead({
			relays: arenaParamsRelays(getAppRelayUrl(), webRelayPolicy('query')),
			store: getReadContext().store as unknown as EventStorePort<Event>,
		})
		const refresh = (): void => {
			void read()
				.then((selection) => {
					if (!cancelled && selection.params !== null) setBps(selection.params.terms.min_increment_bps)
				})
				.catch(() => {
					// A read that rejected is health, never a term: keep the term the page
					// already has (`null` only when none was ever read), so a relay that
					// goes quiet cannot blank a floor the page has been quoting.
				})
		}
		refresh()
		const timer = setInterval(refresh, ARENA_PARAMS_REFRESH_MS)
		return () => {
			cancelled = true
			clearInterval(timer)
		}
	}, [])
	return bps
}

export interface ArenaLotReadInit {
	/** The route param: the auction's `d` tag, or `null` for the whole-arena read (the index). */
	d: string | null
	/** The `?seller=` disambiguator, or `null` for the bare `d` address. */
	seller: string | null
	/** Bumped to reopen the read: a published bid, or the page's retry. */
	refreshKey: number
	/**
	 * Whether to open the read at all. `false` dials nothing and leaves the state
	 * at its empty (`loading`) value — for the index route when the lots index is
	 * already the source, so a whole-arena read nothing renders is not paid for.
	 * Defaults to `true`.
	 */
	enabled?: boolean
}

export interface ArenaAuctionLotHostProps {
	/** The route param: the auction's `d` tag. */
	d: string
	/** The `?seller=` disambiguator, or `null` for the bare `d` address. */
	seller: string | null
	/** Unix seconds; the route's one ticking clock, shared with the bid panel. */
	now: number
	/** The read state, from {@link useArenaLotRead}. */
	read: ArenaSurfacesReadState
	/** Called after a bid reached a relay, so the route can reopen the read. */
	onPublished: (eventId: string) => void
	/** The "All lots" link; `null` hides it (the index features a lot on its own page). */
	backHref?: string | null
	/**
	 * Reopen the read on demand. The bid panel polls this while the chain has not
	 * settled a published bid, so a chain that advances later resolves the panel
	 * instead of leaving a stale freshness window as a claim about the chain.
	 */
	onRefresh: () => void
}

/**
 * The lot page: resolve, project, render.
 *
 * When the lot is ambiguous it renders the candidates and nothing else — no
 * detail model is built, because building one would mean choosing a seller.
 */
export function ArenaAuctionLotHost({ d, seller, now, read, onPublished, backHref = '/auctions', onRefresh }: ArenaAuctionLotHostProps) {
	const lookup: ArenaLotLookup = read.snapshot === null ? { kind: 'missing' } : resolveArenaLot(read.snapshot, d, seller)

	const view = lookup.kind === 'found' ? lookup.view : null
	// Publish the lot this page is showing to the app-wide win monitor
	// (`useAuctionWinMonitor`), so it can subscribe to this coordinate's kind-1445
	// verdict and surface the win here the moment the chain publishes it — not
	// 20–40 s later via its reconciliation. Cleared on unmount/navigation.
	useEffect(() => {
		if (view === null) return
		setWatchedLot({ coordinate: view.coordinate, seller: view.seller, d: view.d, rootEventId: view.rootEventId })
		return () => setWatchedLot(null)
	}, [view?.coordinate, view?.rootEventId, view?.seller, view?.d])
	// `now` is projection input, so it is read once here and handed to every
	// projection and to the panel below — one instant, one page.
	//
	// The projections are memoized on the facts they derive from, and the detail
	// model's **identity** is part of the bid panel's contract: the panel's state
	// machine runs in an effect keyed on the model (`AuctionBidHost.tsx`), so an
	// object rebuilt on every render re-runs that effect on every render. That is
	// only harmless while the state machine hands back the same object for a
	// state that did not change — which it now does — but a stable model keeps
	// the effect from running at all for a render that moved nothing. `view` is
	// the snapshot's own object and the divergences belong to the snapshot, so
	// these keys change only when the read or the clock really moved.
	const divergences = read.snapshot?.verdictDivergence
	// The chain's effective raise term, read once from the committed 1448 params.
	// `null` until it answers; the floor then refuses rather than inventing one.
	const minIncrementBps = useArenaMinIncrementBps()
	const context = useMemo(
		() => ({ now, status: read.status, divergences, minIncrementBps }),
		[now, read.status, divergences, minIncrementBps],
	)
	const detail = useMemo(() => (view === null ? null : toAuctionDetailModel(view, context)), [view, context])
	const verdicts = useMemo(() => (view === null ? null : toVerdictPanelModel(view, context)), [view, context])
	// Whether the chain is advancing — fresh kind-1447 commitments across several
	// blocks — is the signal the bid panel needs to tell "the chain did not accept
	// the bid" from "the chain has not settled it". It is derived here, from the
	// commitments the read already holds, and passed down; the panel never reads a
	// relay itself. `onRefresh` is the same reopen the publish path uses: the panel
	// polls it while the chain has not settled a bid, because a one-shot read's
	// freshness decays by itself (`AuctionBidHost.tsx`, the poll timer).
	const chainAdvancing =
		read.snapshot === null
			? null
			: arenaChainAdvancing({
					heights: read.snapshot.stateCommitments.map((commitment) => commitment.height),
					newestTime: read.snapshot.highestCommitment?.time ?? null,
					now,
				})
	// The **chain clock** as of this render. The read built its own label with the
	// wall clock it finished at, so handing that label straight through freezes it
	// ("30 s ago" forever). Same commitments, the page's own ticking `now`: the age
	// advances with the clock instead of with the last read.
	const chainClock = useMemo(
		() =>
			read.chainClock === null || read.snapshot === null
				? read.chainClock
				: arenaChainClock({
						stateCommitments: read.snapshot.stateCommitments,
						commitmentForks: read.snapshot.commitmentForks,
						now,
						previous: read.chainClock,
					}),
		[read.chainClock, read.snapshot, now],
	)
	// **Why** the anchored time is old, when the page can say. `freshness: 'stale'`
	// is the age of the chain time and nothing more; the standstill window is the
	// time this page has re-read the chain's committed state and watched the same
	// anchor (`arenaClock.ts`). Only a window the app itself watched may be stated
	// as the chain not advancing — and only from a read that can vouch for its own
	// readings: a `settled` read has every relay accounted for, while a pending one
	// leaves the page still reading and having witnessed nothing. `null` (no window
	// to state) therefore renders the clock's own words alone.
	const standstillSec = read.status === 'settled' ? arenaChainClockStoodStillSec(chainClock) : null
	const chainClockText =
		chainClock === null
			? null
			: standstillSec !== null && standstillSec >= ARENA_CHAIN_CLOCK_STALE_AFTER_SEC
				? `${chainClockLabel(chainClock)} — the chain has not advanced for ${Math.round(standstillSec / 60)} min`
				: chainClockLabel(chainClock)

	// Called before any early return: hooks run in the same order on every render.
	//
	// The viewer key is the bid controller's **reset key**: the panel's state
	// machine (phase, position, the escrow locktime it funded against) is per
	// identity, so a login/logout must not leave the previous identity's phase on
	// screen. It is the same `authStore` the controller reads its viewer from —
	// one identity source, not a second one.
	const viewerKey = useStore(authStore, (state) => (state.isAuthenticated ? (state.user?.pubkey ?? 'anon') : 'anon'))
	const bid = useAuctionBidController({
		model: detail,
		readStatus: read.status,
		now,
		chainAdvancing,
		resetKey: viewerKey,
		onPublished,
		onRefresh,
	})

	// The live stream is an **ephemeral display surface**, not an auction fact.
	// Two independent facts are read and then "anded":
	//   - presence (protocol): the seller's kind-30311 series says a stream is
	//     announced / live / offline / ended — ADR-0063;
	//   - media readiness (this app): does the room have the seller's track and
	//     is Egress producing HLS.
	// Presence decides *whether* a surface is shown; media readiness decides
	// *what it says*. A failed or absent LiveKit deployment leaves the auction
	// exactly as it was.
	const auction = view === null ? null : arenaAuctionCoordinate(view.seller, view.d)
	const live = useLiveStream(auction)
	const windowEnded = detail !== null && detail.phase === 'ended'
	// The same relay set the auction read reads, so presence is visible wherever
	// the lot itself is.
	const presenceRelays = useMemo(() => arenaParamsRelays(getAppRelayUrl(), webRelayPolicy('query')), [])
	const presence = useLivePresence(auction, detail?.seller ?? null, presenceRelays, windowEnded)
	const isSeller = view !== null && viewerKey === view.seller
	const presenceContext = useMemo(() => {
		if (detail === null) return null
		return {
			auctionCoord: detail.coordinate,
			sellerPubkey: detail.seller,
			title: detail.title,
			summary: detail.description,
			image: detail.imageUrl,
			startsAt: detail.rootCreatedAt,
			endsAt: detail.endsAt ?? 0,
			relays: [...webRelayPolicy('query')],
			windowStatus: deriveLiveActivityStatus(detail.rootCreatedAt, detail.endsAt ?? 0),
		}
	}, [detail])

	// Grace between "the seller says live" and "the app has no picture". Inside
	// it the slot says "connecting"; past it the media is reported dropped. The
	// presence layer never waits on the app, so the two clocks stay separate.
	const [mediaDropped, setMediaDropped] = useState(false)
	useEffect(() => {
		if (presence.view !== 'live') {
			setMediaDropped(false)
			return
		}
		if (live.status.live) {
			setMediaDropped(false)
			return
		}
		const timer = setTimeout(() => setMediaDropped(true), 15_000)
		return () => clearTimeout(timer)
	}, [presence.view, live.status.live])

	if (lookup.kind === 'ambiguous') {
		return <ArenaLotAmbiguous candidates={lookup.candidates} status={read.status} relayHealth={read.relayHealth} />
	}

	return (
		<>
			<ArenaLotView
				model={detail}
				status={read.status}
				relayHealth={read.relayHealth}
				now={now}
				backHref={backHref}
				chainClockLabel={chainClockText}
				sellerIdentity={view === null ? undefined : <UserCardHost pubkey={view.seller} subtitle="npub" />}
				renderName={(pubkey) => <BidderName pubkey={pubkey} />}
				renderAvatar={(pubkey) => <AvatarHost pubkey={pubkey} className="arn-av" />}
				bid={detail === null ? null : bid}
				verdicts={
					verdicts === null ? null : (
						<ArenaVerdictPanel
							model={verdicts}
							status={read.status}
							relayHealth={read.relayHealth}
							renderValidator={(pubkey) => (pubkey === null ? null : <UserCardHost pubkey={pubkey} />)}
						/>
					)
				}
				chat={view === null ? undefined : <LiveChatPanel auctionEvent={lotAsCreateEvent(view.seller, view.d)} />}
				liveStream={
					auction === null ? undefined : (
						<>
							<LiveStreamSlot
								view={presence.view}
								hlsUrl={live.status.hlsUrl}
								recordingUrl={presence.presence?.recording ?? null}
								title={detail?.title ?? null}
								connecting={presence.view === 'live' && !live.status.live}
								dropped={mediaDropped}
							/>
							{isSeller && live.enabled && presenceContext !== null ? (
								<LiveStreamHost
									auction={auction}
									presence={presenceContext}
									view={presence.view}
									enabled={live.enabled}
									status={live.status}
									onChanged={async () => {
										await Promise.all([live.refresh(), presence.refresh()])
									}}
								/>
							) : null}
						</>
					)
				}
			/>
			<AuctionFulfilmentHost view={view} />
			<AuctionLotAddToList view={view} />
		</>
	)
}

/**
 * The lot's ungated "Add to list" action (S6). `1440` is a regular kind, so the coordinate is
 * formed with the frozen `arenaAuctionCoordinate` helper (ADR-0050); the view is guarded because
 * an ambiguous or missing lot has no coordinate. Rendered as a sibling of `ArenaLotView` — the
 * shared lot view (`ui/auctions/arena-lot/arena-lot-view`) exposes no action slot, and its own
 * props are not this lane's to change.
 */
function AuctionLotAddToList({ view }: { view: ArenaAuctionView | null }) {
	if (view === null) return null
	return (
		<div className="mx-auto w-full max-w-5xl px-4 pb-6" data-slot="auction-lot-add-to-list">
			<AddToListButton coordinate={arenaAuctionCoordinate(view.seller, view.d)} />
		</div>
	)
}

/**
 * A minimal `1440:<seller>:<d>` event for the live-chat panel, which derives the
 * chat room from the create's seller and `d` (`liveChatQuery.ts`). The read
 * model carries seller and `d`, not the raw create event; the panel reads only
 * those two, so this is the whole of the event it needs — never a fabricated
 * title, image or bid.
 */
function lotAsCreateEvent(seller: string, d: string): NostrEventLike {
	return { id: '', pubkey: seller, kind: ARENA_AUCTION_CREATE_KIND, content: '', tags: [['d', d]] }
}

/** A bidder's display name from their profile, or the short key while none is read. */
function BidderName({ pubkey }: { pubkey: string }) {
	const { data } = useProfile(pubkey)
	const name = getNormalizedProfileDisplayName(data?.profile)
	return <>{name && name.trim() !== '' ? name : shortKey(pubkey)}</>
}

function ArenaLotAmbiguous({
	candidates,
	status,
	relayHealth,
}: {
	candidates: ArenaAuctionView[]
	status: ArenaSurfaceStatus
	relayHealth: ArenaRelayCounts
}) {
	return (
		<div data-slot="arena-lot-ambiguous" data-state={status} className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6">
			<h1 className="font-header text-2xl font-semibold text-text-high">More than one auction has this id</h1>
			<p className="text-sm text-text-mid">
				An auction id is unique only within its seller, and {candidates.length} sellers published this one. Pick the lot you meant — the
				page will not guess which.
			</p>
			<ul className="space-y-2">
				{candidates.map((candidate) => (
					<li
						key={candidate.coordinate}
						className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-default bg-surface-raised px-3 py-2"
					>
						<span className="flex flex-wrap items-center gap-2">
							<UserCardHost pubkey={candidate.seller} />
							<span className="font-mono text-xs text-text-mid">{shortKey(candidate.seller)}</span>
						</span>
						<a href={lotHref(candidate.d, candidate.seller)} className="text-xs font-medium text-text-high hover:underline">
							Open this lot →
						</a>
					</li>
				))}
			</ul>
			{relayHealth.total > 0 && (
				<p className="text-[11px] text-text-mid opacity-80">
					{relayHealth.answered} of {relayHealth.total} relays answered
					{status === 'settled' ? '.' : ' so far — a slow relay could still add another seller.'}
				</p>
			)}
		</div>
	)
}
