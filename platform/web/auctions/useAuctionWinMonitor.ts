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
import { ARENA_AUCTION_BID_KIND, ARENA_VERDICT_KIND } from '@sdk/commerce/auctions/constants'
import { authStore } from '@platform/web/auth/authStore'
import { getReadContext } from '@platform/web/readContext'
import { createWebNostrIo, createWebRelayReadContext, webRelayPolicy } from '@platform/web/sdkNostrIo'
import { appNotifications, enqueueAuctionWin, removeAuctionWinsForAuction, retainAuctionWinsForBidder } from '@platform/web/notifications'
import { arenaBidBinding } from '@platform/web/notifications/arenaMonitorRules'
import { arenaLotFilters, arenaLotFollowUpFilters, type ArenaAuctionView } from '@sdk/commerce/auctions/arena'
import { createWebArenaAuctionRead } from '@platform/web/auctions/relay/arenaAuctionRead'
import { collectArenaSurfacesRead } from '@platform/web/auctions/relay/auctionSurfacesRead'
import { resolveArenaLot } from '@sdk/commerce/auctions/arena'
import { checkAuctionWins, type AuctionWinWatchPorts, type WatchableLot } from '@sdk/commerce/auctions/arena'
import {
	forgetAuctionWinPromptsForAuction,
	isAuctionWinSuppressed,
	refreshAuctionWinPromptPayload,
	retainAuctionWinPromptsForBidder,
} from '@platform/web/auctions/auctionWinPromptState'

const POLL_INTERVAL_MS = 20_000
/** A live event is followed up soon, but batched: several relays may emit the same event. */
const CHECK_DEBOUNCE_MS = 750
const BID_DISCOVERY_LIMIT = 500
const DISCOVERY_TIMEOUT_MS = 8000

/** Read the user's own 1441 bids and reduce them to the lots the watch list reads. */
async function discoverBidLots(pubkey: string): Promise<WatchableLot[]> {
	// Discovery is a bounded one-off lookup, so it uses the seam's `fetch` over the
	// app's own query relays — the same `createWebRelayReadContext` route the lot read
	// (`readAuctionLot`) takes — never a second relay client.
	const read = createWebRelayReadContext(getReadContext().store as unknown as EventStorePort<Event>, [...webRelayPolicy('query')], {
		deadlineMs: DISCOVERY_TIMEOUT_MS,
	})
	const events = await read.fetch([{ kinds: [ARENA_AUCTION_BID_KIND], authors: [pubkey], limit: BID_DISCOVERY_LIMIT }])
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

/** Read one lot with the arena read, to its caught-up marker, and resolve it. */
async function readAuctionLot(lot: WatchableLot): Promise<ArenaAuctionView | null> {
	const read = createWebArenaAuctionRead({
		relays: [...webRelayPolicy('query')],
		store: getReadContext().store as unknown as EventStorePort<Event>,
		filters: arenaLotFilters(lot.seller || null, lot.d),
		followUpFilters: arenaLotFollowUpFilters(lot.seller || null, lot.d),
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
 * Globally watches the arena lots the current user has bid on and queues the
 * active "you won" notification once the read delivers a winner verdict for one
 * of their own bids.
 *
 * Reliability is two-layered: a 20s poll reconciles the whole watch list, and
 * live subscriptions through the SDK seam (`createWebNostrIo`) make a win or a
 * new bid surface without waiting for the next tick. Both paths call the same
 * debounced check, and a live event during an in-flight check schedules exactly
 * one follow-up run rather than being dropped. Focus, tab visibility and coming
 * back online also ask for a check, so a sleeping tab catches up immediately.
 *
 * Dismissed/claimed wins never return: the `enqueueWin` port asks
 * `isAuctionWinSuppressed` before queueing, so the modal is one-showing-per-win.
 */
export function useAuctionWinMonitor() {
	const { isAuthenticated, user } = useStore(authStore)
	const pubkey = user?.pubkey
	const announcedRoots = useRef<Set<string>>(new Set())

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
				const subscription = io.subscribe({ kinds: [ARENA_VERDICT_KIND], '#auction': [lot.coordinate] })
				track(subscription)
				channelSubscriptions.push(subscription.events.subscribe({ next: () => scheduleCheck() }))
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
					readAuctionLot,
					enqueueWin: (payload) => {
						if (cancelled || !authStore.state.isAuthenticated || authStore.state.user?.pubkey !== pubkey) return
						// Dismissed or claimed wins are recorded locally; a poll must not resurrect the modal.
						// The reminder still needs the read's latest amount/verdict, so refresh it.
						if (isAuctionWinSuppressed(payload)) {
							refreshAuctionWinPromptPayload(payload)
							return
						}
						enqueueAuctionWin(appNotifications, payload, Math.floor(Date.now() / 1000))
					},
					removeWinForAuction: (auctionRootEventId) => {
						removeAuctionWinsForAuction(appNotifications, auctionRootEventId)
						// The read no longer names this bidder the winner: the reminder is stale too.
						forgetAuctionWinPromptsForAuction(auctionRootEventId, pubkey)
					},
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
}
