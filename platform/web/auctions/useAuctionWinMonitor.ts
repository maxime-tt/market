/**
 * `useAuctionWinMonitor.ts` — the app-wide "you won" monitor.
 *
 * It watches the lots the signed-in user has bid on and, when the **arena** read
 * delivers a winner verdict for one of their own bids, queues the active
 * "you won" notification the globally-mounted `AuctionWonModal` renders. The win
 * is surfaced wherever the user is in the app, not only on the lot's own page.
 *
 * ## Repointed at the arena (retired the 30408 pipeline)
 *
 * The monitor used to read the retired `cashu_p2pk_bidder_path_v1` series —
 * kind-1023 bids and kind-30408 creates/settlements through `auctionsQuery.ts` —
 * so for a 1440-series arena lot it could never fire. It now reads the arena:
 *
 *  - **discovery** — the user's own kind-1441 bids name the lots (`arenaBidBinding`
 *    reads the `a` coordinate and the root `e` id), and are the only lot handles
 *    the watch list needs;
 *  - **verdict** — each watched lot is read with the arena read
 *    (`createWebArenaAuctionRead` + `arenaLotFilters`); the winner is the read's
 *    own projection — a kind-1445 verdict with `outcome: 'winner'` whose `bidId`
 *    resolves to a bid the user authored (`arenaWinRead.ts`). A read that has not
 *    delivered a verdict carries no `verdicts` and fires nothing.
 *
 * There is no winner-side settle action in the arena — the chain settles — so
 * the modal's CTA opens the shipping claim form; the monitor never calls
 * `settleAuctionAsWinner` nor reads settlements/path releases.
 *
 * The decision itself lives in `arenaWinCheck.ts` (`checkAuctionWins`), a pure
 * function over injected ports, so it is tested without a relay; this file is
 * only the transport and the queue binding.
 */
import { useEffect, useRef } from 'react'
import { useStore } from '@tanstack/react-store'
import type { EventStorePort } from '@sdk/core'
import type { Event, Subscription } from '@sdk/core/nostr-io'
import { ARENA_AUCTION_BID_KIND } from '@sdk/commerce/auctions/constants'
import { authStore } from '@platform/web/auth/authStore'
import { getAppRelayUrl, getReadContext } from '@platform/web/readContext'
import { createWebNostrIo, createWebRelayReadContext, webRelayPolicy } from '@platform/web/sdkNostrIo'
import { appNotifications, enqueueAuctionWin, removeAuctionWinsForAuction, retainAuctionWinsForBidder } from '@platform/web/notifications'
import { arenaBidBinding } from '@platform/web/notifications/arenaMonitorRules'
import { arenaLotFilters, arenaLotFollowUpFilters, type ArenaAuctionView } from '@sdk/commerce/auctions/arena'
import { createWebArenaAuctionRead } from '@platform/web/auctions/relay/arenaAuctionRead'
import { collectArenaSurfacesRead } from '@platform/web/auctions/relay/auctionSurfacesRead'
import { resolveArenaLot } from '@sdk/commerce/auctions/arena'
import {
	checkAuctionWins,
	checkWatchedLotWin,
	readWatchedLotView,
	type AuctionWinWatchPorts,
	type AuctionWonPayload,
	type WatchableLot,
	type WatchedLotWatchPorts,
} from '@sdk/commerce/auctions/arena'
import { watchedLotStore, watchedLotVerdictFilter } from '@platform/web/auctions/watchedLot'
import {
	forgetAuctionWinPromptsForAuction,
	isAuctionWinSuppressed,
	refreshAuctionWinPromptPayload,
	retainAuctionWinPromptsForBidder,
} from '@platform/web/auctions/auctionWinPromptState'

const POLL_INTERVAL_MS = 20_000
/**
 * How long a lot whose verdict has been read is left out of the poll
 * (ADR-0065). A verdicted lot is over: re-reading every one of them every 20 s
 * was most of a signed-in bidder's background relay traffic. Its own verdict
 * subscription still wakes it at once, and the poll re-reads it after this.
 */
const SETTLED_RECHECK_MS = 10 * 60_000
/** A live event is followed up soon, but batched: several relays may emit the same event. */
const CHECK_DEBOUNCE_MS = 750
const BID_DISCOVERY_LIMIT = 500
const DISCOVERY_TIMEOUT_MS = 8000
/**
 * The bound on a read over the **app relay alone**. It answers a targeted REQ in
 * tens of milliseconds, so this bound only ever bites when our own relay is
 * silent — and then the wide read is the fallback. A lane that waited out the
 * full 8 s deadline for relays that never answer is the latency this seam exists
 * to remove.
 */
const NARROW_READ_DEADLINE_MS = 3000
/** The bound on the wide (whole query set) read: today's default, kept for the fallback. */
const WIDE_READ_DEADLINE_MS = 8000

/** Our own relay alone, or `[]` before the host config has loaded one. */
function narrowRelays(): string[] {
	const appRelay = getAppRelayUrl()
	return appRelay ? [appRelay] : []
}

/** One bounded read of the user's own 1441 bids over exactly `relays`. */
async function readBidEvents(relays: readonly string[], pubkey: string, deadlineMs: number): Promise<Event[]> {
	if (relays.length === 0) return []
	// Discovery is a bounded one-off lookup, so it uses the seam's `fetch` over the
	// named relays — the same `createWebRelayReadContext` route the lot read
	// (`readAuctionLot`) takes — never a second relay client.
	const read = createWebRelayReadContext(getReadContext().store as unknown as EventStorePort<Event>, [...relays], { deadlineMs })
	return read.fetch([{ kinds: [ARENA_AUCTION_BID_KIND], authors: [pubkey], limit: BID_DISCOVERY_LIMIT }])
}

/** Read the user's own 1441 bids and reduce them to the lots the watch list reads. */
async function discoverBidLots(pubkey: string): Promise<WatchableLot[]> {
	// The app relay first; the wider query set only when it delivers no bids. A
	// deployment whose arena data lives elsewhere still discovers.
	// With an instance relay the arena lives there alone (ADR-0065): public
	// relays do not store arena kinds, so asking them on every poll is waste.
	const narrowSet = narrowRelays()
	const narrow = await readBidEvents(narrowSet, pubkey, NARROW_READ_DEADLINE_MS)
	const events =
		narrow.length > 0 || narrowSet.length > 0 ? narrow : await readBidEvents([...webRelayPolicy('query')], pubkey, DISCOVERY_TIMEOUT_MS)
	const byCoordinate = new Map<string, WatchableLot>()
	for (const event of events) {
		const binding = arenaBidBinding(event)
		if (!binding?.coordinate || !binding.rootEventId) continue
		if (byCoordinate.has(binding.coordinate)) continue
		byCoordinate.set(binding.coordinate, {
			coordinate: binding.coordinate,
			seller: binding.coordinate.split(':')[1] ?? '',
			// A `d` may itself contain `:`, so the coordinate's tail is rejoined, never sliced to one field.
			d: binding.auctionId || binding.coordinate.split(':').slice(2).join(':'),
			rootEventId: binding.rootEventId,
		})
	}
	return [...byCoordinate.values()]
}

/** Read one lot with the arena read over exactly `relays`, to its caught-up marker, and resolve it. */
async function readLotOverRelays(relays: readonly string[], lot: WatchableLot, deadlineMs: number): Promise<ArenaAuctionView | null> {
	if (relays.length === 0) return null
	const read = createWebArenaAuctionRead({
		relays: [...relays],
		store: getReadContext().store as unknown as EventStorePort<Event>,
		filters: arenaLotFilters(lot.seller || null, lot.d),
		followUpFilters: arenaLotFollowUpFilters(lot.seller || null, lot.d),
		deadlineMs,
	})
	try {
		const state = await collectArenaSurfacesRead(read)
		if (state.snapshot === null) return null
		const lookup = resolveArenaLot(state.snapshot, lot.d, lot.seller || null)
		return lookup.kind === 'found' ? lookup.view : null
	} finally {
		read.close()
	}
}

/**
 * One lot's view with the app relay on the critical path: the wide query set is
 * asked only when the app relay's read delivered no verdict
 * ({@link readWatchedLotView}), so a win is never held for relays that never
 * answer.
 */
async function readAuctionLot(lot: WatchableLot): Promise<ArenaAuctionView | null> {
	return readWatchedLotView(
		{
			narrow: (l) => readLotOverRelays(narrowRelays(), l, NARROW_READ_DEADLINE_MS),
			// The query set only when there is no instance relay (ADR-0065).
			wide: (l) =>
				narrowRelays().length > 0 ? Promise.resolve(null) : readLotOverRelays([...webRelayPolicy('query')], l, WIDE_READ_DEADLINE_MS),
		},
		lot,
	)
}

/**
 * The queue ports both lanes use. Suppression/dedupe live in the queue; the auth
 * gate lives here, so a lane that finishes after a logout queues nothing.
 */
function winQueuePorts(pubkey: string, isCancelled: () => boolean): Pick<AuctionWinWatchPorts, 'enqueueWin' | 'removeWinForAuction'> {
	return {
		enqueueWin: (payload: AuctionWonPayload) => {
			if (isCancelled() || !authStore.state.isAuthenticated || authStore.state.user?.pubkey !== pubkey) return
			// Dismissed or claimed wins are recorded locally; a poll must not resurrect the modal.
			// The reminder still needs the read's latest amount/verdict, so refresh it.
			if (isAuctionWinSuppressed(payload)) {
				refreshAuctionWinPromptPayload(payload)
				return
			}
			enqueueAuctionWin(appNotifications, payload, Math.floor(Date.now() / 1000))
		},
		removeWinForAuction: (auctionRootEventId: string) => {
			removeAuctionWinsForAuction(appNotifications, auctionRootEventId)
			// The read no longer names this bidder the winner: the reminder is stale too.
			forgetAuctionWinPromptsForAuction(auctionRootEventId, pubkey)
		},
	}
}

/**
 * Globally watches the arena lots the current user has bid on and queues the
 * active "you won" notification once the read delivers a winner verdict for one
 * of their own bids.
 *
 * Reliability is three-layered: the lot the winner is **looking at** (published by
 * the lot page through `watchedLot.ts`) gets its own verdict subscription and is
 * evaluated directly — app relay first — so the win lands the moment the chain
 * publishes the 1445; a 20s poll reconciles the whole watch list; and live
 * subscriptions through the SDK seam (`createWebNostrIo`) make a win or a new bid
 * surface without waiting for the next tick. The live paths call the same
 * debounced check, and a live event during an in-flight check schedules exactly
 * one follow-up run rather than being dropped. Focus, tab visibility and coming
 * back online also ask for a check, so a sleeping tab catches up immediately.
 * The watched lane runs in its own effect, so it never queues behind the full
 * reconciliation's read.
 *
 * Dismissed/claimed wins never return: the `enqueueWin` port asks
 * `isAuctionWinSuppressed` before queueing, so the modal is one-showing-per-win.
 */
export function useAuctionWinMonitor() {
	const { isAuthenticated, user } = useStore(authStore)
	const pubkey = user?.pubkey
	const announcedRoots = useRef<Set<string>>(new Set())
	// The lot the page is showing, published by `ArenaAuctionLotHost` through the
	// seam in `watchedLot.ts`. Reactivity matters: the watched lane opens as soon
	// as the page resolves a lot, and closes when it navigates away.
	const watchedLot = useStore(watchedLotStore)

	// The queue and the prompt view are per-bidder: keep the signed-in bidder's
	// entries and drop the rest, so switching accounts never surfaces another
	// user's win.
	useEffect(() => {
		announcedRoots.current = new Set()
		if (isAuthenticated && pubkey) {
			retainAuctionWinsForBidder(appNotifications, pubkey)
			retainAuctionWinPromptsForBidder(pubkey)
		} else {
			appNotifications.queue.clear()
		}
	}, [isAuthenticated, pubkey])

	useEffect(() => {
		if (!isAuthenticated || !pubkey) return

		let cancelled = false
		let checking = false
		let rerun = false
		let relayKey = webRelayPolicy('query').join('|')
		let pollInterval: ReturnType<typeof setInterval> | null = null
		let checkTimer: ReturnType<typeof setTimeout> | null = null
		const lotSubscriptions = new Map<string, Subscription>()
		// Lots whose verdict was read, by root event id → when the poll may read them again.
		const settledUntil = new Map<string, number>()
		const readUnsettledLot = async (lot: WatchableLot): Promise<ArenaAuctionView | null> => {
			if ((settledUntil.get(lot.rootEventId) ?? 0) > Date.now()) return null
			const view = await readAuctionLot(lot)
			if (view !== null && view.verdicts.length > 0) settledUntil.set(lot.rootEventId, Date.now() + SETTLED_RECHECK_MS)
			return view
		}
		const channelSubscriptions: Array<{ unsubscribe(): void }> = []
		let bidSubscription: Subscription | null = null

		// The seam shares the app's pool; it must not be closed here.
		const io = createWebNostrIo()

		const closeSubscription = (subscription: Subscription): void => {
			try {
				subscription.unsubscribe()
			} catch (error) {
				// A second close, or a pool that already dropped the socket, is not a win-check failure.
				console.error('[AuctionWinMonitor] Failed to close a relay subscription:', error)
			}
		}

		const track = (subscription: Subscription): void => {
			channelSubscriptions.push(
				subscription.errors.subscribe({
					next: (error) => console.warn('[AuctionWinMonitor] Relay subscription error:', error.message),
				}),
			)
		}

		const closeAllSubscriptions = (): void => {
			for (const subscription of lotSubscriptions.values()) closeSubscription(subscription)
			lotSubscriptions.clear()
			if (bidSubscription) closeSubscription(bidSubscription)
			bidSubscription = null
			for (const channel of channelSubscriptions) channel.unsubscribe()
			channelSubscriptions.length = 0
		}

		const openBidSubscription = (): void => {
			const subscription = io.subscribe({ kinds: [ARENA_AUCTION_BID_KIND], authors: [pubkey] })
			track(subscription)
			channelSubscriptions.push(subscription.events.subscribe({ next: () => scheduleCheck() }))
			bidSubscription = subscription
		}

		/** One verdict subscription per discovered lot; only missing coordinates are added. */
		const syncLotSubscriptions = (lots: readonly WatchableLot[]): void => {
			if (cancelled) return
			for (const lot of lots) {
				if (lotSubscriptions.has(lot.coordinate)) continue
				// A 1445 names its lot with the `auction` tag (never `a`); see `arenaLotFilters`.
				const subscription = io.subscribe(watchedLotVerdictFilter(lot.coordinate))
				track(subscription)
				channelSubscriptions.push(
					subscription.events.subscribe({
						next: () => {
							// A new verdict for this lot: read it on the next check, settled or not.
							settledUntil.delete(lot.rootEventId)
							scheduleCheck()
						},
					}),
				)
				lotSubscriptions.set(lot.coordinate, subscription)
			}
		}

		/** Relays load after boot: when the policy's set changes, rebuild every subscription on the new set. */
		const syncRelaySubscriptions = (): void => {
			const currentKey = webRelayPolicy('query').join('|')
			if (currentKey === relayKey) return
			relayKey = currentKey
			closeAllSubscriptions()
			openBidSubscription()
		}

		const runCheck = async (): Promise<void> => {
			if (cancelled) return
			if (checking) {
				// A live event (or focus) during an in-flight read: one follow-up, never a lost one.
				rerun = true
				return
			}
			checking = true
			try {
				syncRelaySubscriptions()
				const ports: AuctionWinWatchPorts = {
					discoverBidLots: async (bidderPubkey) => {
						const lots = await discoverBidLots(bidderPubkey)
						syncLotSubscriptions(lots)
						return lots
					},
					readAuctionLot: readUnsettledLot,
					...winQueuePorts(pubkey, () => cancelled),
				}
				await checkAuctionWins(pubkey, ports, announcedRoots.current)
			} catch (error) {
				console.error('[AuctionWinMonitor] Failed to check for arena wins:', error)
			} finally {
				checking = false
				if (rerun && !cancelled) {
					rerun = false
					void runCheck()
				}
			}
		}

		function scheduleCheck(): void {
			if (cancelled || typeof window === 'undefined') return
			if (checkTimer !== null) clearTimeout(checkTimer)
			checkTimer = setTimeout(() => {
				checkTimer = null
				void runCheck()
			}, CHECK_DEBOUNCE_MS)
		}

		openBidSubscription()
		void runCheck()
		pollInterval = setInterval(() => void runCheck(), POLL_INTERVAL_MS)

		const onFocus = () => scheduleCheck()
		const onVisible = () => {
			if (typeof document === 'undefined' || document.visibilityState === 'visible') scheduleCheck()
		}
		const onOnline = () => scheduleCheck()

		if (typeof window !== 'undefined') {
			window.addEventListener('focus', onFocus)
			window.addEventListener('online', onOnline)
		}
		if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)

		return () => {
			cancelled = true
			if (pollInterval !== null) clearInterval(pollInterval)
			if (checkTimer !== null) clearTimeout(checkTimer)
			if (typeof window !== 'undefined') {
				window.removeEventListener('focus', onFocus)
				window.removeEventListener('online', onOnline)
			}
			if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
			closeAllSubscriptions()
		}
	}, [isAuthenticated, pubkey])

	// THE WATCHED LOT. When the lot page publishes the coordinate it is showing,
	// subscribe to that lot's verdict and evaluate that one lot directly — no
	// `discoverBidLots`, and its own in-flight guard, so a verdict is never queued
	// behind the full reconciliation's read. This is the lane that puts the win on
	// the page the winner is watching the moment the chain publishes the 1445; the
	// full check's live triggers and 20 s poll remain the backstops.
	useEffect(() => {
		if (!isAuthenticated || !pubkey || watchedLot === null) return

		let cancelled = false
		let checking = false
		let rerun = false
		let checkTimer: ReturnType<typeof setTimeout> | null = null
		const channelSubscriptions: Array<{ unsubscribe(): void }> = []

		// The seam shares the app's pool; it must not be closed here.
		const io = createWebNostrIo()
		// A 1445 for any other coordinate is never delivered to this subscription
		// (`watchedLotVerdictFilter`), so this lane only ever wakes for its own lot.
		const subscription = io.subscribe(watchedLotVerdictFilter(watchedLot.coordinate))
		channelSubscriptions.push(
			subscription.errors.subscribe({
				next: (error) => console.warn('[AuctionWinMonitor] Watched-lot subscription error:', error.message),
			}),
		)

		const runWatchedCheck = async (): Promise<void> => {
			if (cancelled) return
			if (checking) {
				rerun = true
				return
			}
			checking = true
			try {
				const ports: WatchedLotWatchPorts = { readWatchedLot: readAuctionLot, ...winQueuePorts(pubkey, () => cancelled) }
				await checkWatchedLotWin(watchedLot, pubkey, ports, announcedRoots.current)
			} catch (error) {
				console.error('[AuctionWinMonitor] Failed to check the watched lot for a win:', error)
			} finally {
				checking = false
				if (rerun && !cancelled) {
					rerun = false
					void runWatchedCheck()
				}
			}
		}

		const scheduleWatchedCheck = (): void => {
			if (cancelled || typeof window === 'undefined') return
			if (checkTimer !== null) clearTimeout(checkTimer)
			checkTimer = setTimeout(() => {
				checkTimer = null
				void runWatchedCheck()
			}, CHECK_DEBOUNCE_MS)
		}

		channelSubscriptions.push(subscription.events.subscribe({ next: () => scheduleWatchedCheck() }))

		// The verdict may already be on the app relay when the page opens (the page's
		// own read is how the lot was resolved): evaluate once immediately, rather
		// than only on the next live event.
		void runWatchedCheck()

		return () => {
			cancelled = true
			if (checkTimer !== null) clearTimeout(checkTimer)
			try {
				subscription.unsubscribe()
			} catch (error) {
				// A second close, or a pool that already dropped the socket, is not a win-check failure.
				console.error('[AuctionWinMonitor] Failed to close the watched-lot subscription:', error)
			}
			for (const channel of channelSubscriptions) channel.unsubscribe()
		}
	}, [isAuthenticated, pubkey, watchedLot])
}
