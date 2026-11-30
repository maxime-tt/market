/**
 * `useArenaSettlementCourier.ts` — the app is its own courier.
 *
 * The facilitator exists so settlement happens while the parties are offline.
 * When it died (2026-11-24 → 2026-11-27) nothing settled, so while the app is
 * open and holds the money, it now does the courier's job itself:
 *
 *  - **discovery** — the signed-in user's own kind-1441 bids name the moves;
 *  - **watch** — live kind-1451 subscriptions per bid (plus kind-1452 carriers),
 *    with a 60 s reconcile poll for anything a sleeping tab missed;
 *  - **verify** — each 1451 is parsed the way the facilitator verifies it: the
 *    event signature, schema, tag/content agreement, the committed roster, the
 *    digest recompute, the BIP-340 aggregate against the committed group key,
 *    and an anchor no higher than the latest committed kind-1447;
 *  - **act** — `walletOps.claimAuctionReceipts({ force, moves })` runs the whole
 *    claim order for that move. Its swap leg verifies the escrow lock and both
 *    signatures against the same committed facts, respects the locktime deadline,
 *    POSTs the committed `SIG_ALL` swap, unblinds, receives this wallet's outputs
 *    and publishes the kind-1452 carrier. The chain and the mint are the arbiters;
 *    a spent escrow is the concurrent-facilitator race, not a double spend.
 *
 * Non-authoritative by construction: the facilitator may do the same work at the
 * same time. The persisted `arena_receipt_claims_v1` record makes a second claim
 * at-most-once, and the mint rejects a second swap of the same proofs.
 */
import { useEffect } from 'react'
import { useStore } from '@tanstack/react-store'
import type { EventStorePort } from '@sdk/core'
import type { Event, Subscription } from '@sdk/core/nostr-io'
import {
	ARENA_AUCTION_BID_KIND,
	ARENA_COMMITTEE_SIGNATURE_KIND,
	ARENA_SETTLEMENT_CARRIER_KIND,
	ARENA_STATE_COMMITMENT_KIND,
} from '@sdk/commerce/auctions/constants'
import {
	parseArenaCommitteeSignatureEvent,
	parseArenaStateCommitment,
	type ParsedArenaCommitteeSignature,
	type ParsedArenaParams,
} from '@sdk/commerce/auctions/arena'
import { authStore } from '@platform/web/auth/authStore'
import { getReadContext } from '@platform/web/readContext'
import { createWebNostrIo, createWebRelayReadContext, webRelayPolicy } from '@platform/web/sdkNostrIo'
import { createWebArenaParamsRead } from '@platform/web/auctions/relay/arenaParamsRead'
import { cashuStore, walletOps } from '@platform/web/wallet/walletOps'

const POLL_INTERVAL_MS = 60_000
/** A live event is followed up soon, but batched: several relays may emit the same event. */
const CHECK_DEBOUNCE_MS = 1_000
const BID_DISCOVERY_LIMIT = 500
const DISCOVERY_TIMEOUT_MS = 8_000
/** The params/group key move only on `arena init`; a minute of caching is safe. */
const PARAMS_CACHE_MS = 60_000
/** The chain commits every ~10 s; a 15 s tip cache still bounds the anchor freshly. */
const TIP_CACHE_MS = 15_000
/** Do not re-run the (throttle-bypassing) claim for one move more often than this. */
const MOVE_ATTEMPT_MIN_INTERVAL_MS = 15_000

type MoveOutcome = 'settle' | 'refund'

interface MoveHint {
	bidEventId: string
	outcome: MoveOutcome
}

const moveKey = (move: MoveHint): string => `${move.bidEventId}\u0000${move.outcome}`

/**
 * The signed-in user's own bids. A bounded lookup over the app's query relays —
 * the same seam the lot read and the win monitor use, never a second client.
 */
async function discoverOwnBids(pubkey: string): Promise<Event[]> {
	const read = createWebRelayReadContext(getReadContext().store as unknown as EventStorePort<Event>, [...webRelayPolicy('query')], {
		deadlineMs: DISCOVERY_TIMEOUT_MS,
	})
	return read.fetch([{ kinds: [ARENA_AUCTION_BID_KIND], authors: [pubkey], limit: BID_DISCOVERY_LIMIT }])
}

/** The chain's committed tip (kind-1447) — the anchor bound and the deadline clock. */
async function readCommittedTip(
	read: ReturnType<typeof createWebRelayReadContext>,
): Promise<{ height: number | null; time: number | null }> {
	const events = await read.fetch([{ kinds: [ARENA_STATE_COMMITMENT_KIND], limit: 1 }])
	for (const event of events) {
		try {
			const commitment = parseArenaStateCommitment(event)
			return { height: commitment.height, time: commitment.time }
		} catch {
			// Not an anchored commitment: try the next one rather than invent a clock.
		}
	}
	return { height: null, time: null }
}

/**
 * The outcome a 1452 carrier names, from its tags. A carrier is only a hint here:
 * the claim sweep re-reads the committed facts and the mint, so a malformed
 * carrier can at worst cost one no-op sweep.
 */
function carrierOutcome(event: Event): MoveOutcome | null {
	const outcome = event.tags.find((tag) => tag[0] === 'outcome')?.[1]
	return outcome === 'settle' || outcome === 'refund' ? outcome : null
}

/**
 * Globally watches the signed-in user's bids for a committee signature and runs
 * the claim order (which is also the swap + carrier path) for each due move.
 * Renders nothing; mounted once in `AppMonitors`.
 */
export function useArenaSettlementCourier() {
	const { isAuthenticated, user } = useStore(authStore)
	const pubkey = user?.pubkey
	const walletReady = useStore(cashuStore, (state) => state.status === 'ready')

	useEffect(() => {
		if (!isAuthenticated || !pubkey) return

		let cancelled = false
		let running = false
		let rerun = false
		let relayKey = webRelayPolicy('query').join('|')
		let pollInterval: ReturnType<typeof setInterval> | null = null
		let checkTimer: ReturnType<typeof setTimeout> | null = null
		let paramsCache: { at: number; params: ParsedArenaParams | null } | null = null
		let tipCache: { at: number; height: number | null; time: number | null } | null = null

		const io = createWebNostrIo()
		const ownBidIds = new Set<string>()
		const seenSignatures = new Set<string>()
		const moveHints = new Map<string, MoveHint>()
		const lastAttemptAt = new Map<string, number>()
		const bidSubscriptions = new Map<string, Subscription>()
		const channelSubscriptions: Array<{ unsubscribe(): void }> = []
		let bidSubscription: Subscription | null = null

		const closeSubscription = (subscription: Subscription): void => {
			try {
				subscription.unsubscribe()
			} catch (error) {
				console.error('[ArenaSettlementCourier] Failed to close a relay subscription:', error)
			}
		}

		const track = (subscription: Subscription): void => {
			channelSubscriptions.push(
				subscription.errors.subscribe({
					next: (error) => console.warn('[ArenaSettlementCourier] Relay subscription error:', error.message),
				}),
			)
		}

		const readContext = () =>
			createWebRelayReadContext(getReadContext().store as unknown as EventStorePort<Event>, [...webRelayPolicy('query')], {
				deadlineMs: DISCOVERY_TIMEOUT_MS,
			})

		const readParams = async (): Promise<ParsedArenaParams | null> => {
			if (paramsCache !== null && Date.now() - paramsCache.at < PARAMS_CACHE_MS) return paramsCache.params
			try {
				const { params } = await createWebArenaParamsRead({
					relays: [...webRelayPolicy('query')],
					store: getReadContext().store as unknown as EventStorePort<Event>,
					deadlineMs: DISCOVERY_TIMEOUT_MS,
				})()
				paramsCache = { at: Date.now(), params }
				return params
			} catch {
				paramsCache = { at: Date.now(), params: null }
				return null
			}
		}

		const readTip = async (read: ReturnType<typeof createWebRelayReadContext>) => {
			if (tipCache !== null && Date.now() - tipCache.at < TIP_CACHE_MS) return tipCache
			const tip = await readCommittedTip(read)
			tipCache = { at: Date.now(), ...tip }
			return tipCache
		}

		/** Verify one 1451 the way the facilitator does. Refusals are silent here; the parser names them in tests. */
		const verifySignature = async (
			event: Event,
			read: ReturnType<typeof createWebRelayReadContext>,
		): Promise<ParsedArenaCommitteeSignature | null> => {
			const params = await readParams()
			const roster = params?.terms.validators?.map((validator) => validator.pubkey) ?? null
			const groupKey = params?.terms.group_key ?? null
			if (groupKey === null || groupKey === '') return null
			const tip = await readTip(read)
			try {
				return parseArenaCommitteeSignatureEvent(event, { roster, groupKey, highestCommittedHeight: tip.height })
			} catch {
				return null
			}
		}

		const rememberMove = (move: MoveHint): void => {
			moveHints.set(moveKey(move), move)
		}

		/** One bounded read of the 1451/1452 facts a freshly discovered bid may already have. */
		const inspectBid = async (bidEventId: string, read: ReturnType<typeof createWebRelayReadContext>): Promise<void> => {
			const signatureEvents = await read.fetch([{ kinds: [ARENA_COMMITTEE_SIGNATURE_KIND], '#bid': [bidEventId], limit: 10 }])
			const carrierEvents = await read.fetch([{ kinds: [ARENA_SETTLEMENT_CARRIER_KIND], '#bid': [bidEventId], limit: 10 }])
			for (const event of signatureEvents) {
				if (event.id !== '' && seenSignatures.has(event.id)) continue
				const parsed = await verifySignature(event, read)
				if (parsed === null || parsed.bid !== bidEventId) continue
				seenSignatures.add(event.id)
				rememberMove({ bidEventId, outcome: parsed.outcome })
				scheduleCheck()
			}
			for (const event of carrierEvents) {
				const outcome = carrierOutcome(event)
				if (outcome === null) continue
				rememberMove({ bidEventId, outcome })
				scheduleCheck()
			}
		}

		const syncBidSubscriptions = (bidEventId: string): void => {
			if (cancelled || bidSubscriptions.has(bidEventId)) return
			const signatureSubscription = io.subscribe({ kinds: [ARENA_COMMITTEE_SIGNATURE_KIND], '#bid': [bidEventId] })
			track(signatureSubscription)
			channelSubscriptions.push(
				signatureSubscription.events.subscribe({
					next: (event) => {
						void (async () => {
							const read = readContext()
							if (event.id !== '' && seenSignatures.has(event.id)) return
							const parsed = await verifySignature(event, read)
							if (parsed === null || parsed.bid !== bidEventId) return
							seenSignatures.add(event.id)
							rememberMove({ bidEventId, outcome: parsed.outcome })
							scheduleCheck()
						})()
					},
				}),
			)
			const carrierSubscription = io.subscribe({ kinds: [ARENA_SETTLEMENT_CARRIER_KIND], '#bid': [bidEventId] })
			track(carrierSubscription)
			channelSubscriptions.push(
				carrierSubscription.events.subscribe({
					next: (event) => {
						const outcome = carrierOutcome(event)
						if (outcome === null) return
						rememberMove({ bidEventId, outcome })
						scheduleCheck()
					},
				}),
			)
			bidSubscriptions.set(bidEventId, signatureSubscription)
		}

		const closeAllSubscriptions = (): void => {
			for (const subscription of bidSubscriptions.values()) closeSubscription(subscription)
			bidSubscriptions.clear()
			if (bidSubscription) closeSubscription(bidSubscription)
			bidSubscription = null
			for (const channel of channelSubscriptions) channel.unsubscribe()
			channelSubscriptions.length = 0
		}

		const openBidSubscription = (): void => {
			const subscription = io.subscribe({ kinds: [ARENA_AUCTION_BID_KIND], authors: [pubkey] })
			track(subscription)
			channelSubscriptions.push(
				subscription.events.subscribe({
					next: (event) => {
						if (cancelled || !event.id || ownBidIds.has(event.id)) return
						ownBidIds.add(event.id)
						syncBidSubscriptions(event.id)
						scheduleCheck()
					},
				}),
			)
			bidSubscription = subscription
		}

		/** Relays load after boot: when the policy's set changes, rebuild every subscription on the new set. */
		const syncRelaySubscriptions = (): void => {
			const currentKey = webRelayPolicy('query').join('|')
			if (currentKey === relayKey) return
			relayKey = currentKey
			closeAllSubscriptions()
			openBidSubscription()
			for (const bidEventId of ownBidIds) syncBidSubscriptions(bidEventId)
		}

		/**
		 * One claim run for every due move. `force` bypasses the read-path sweep's
		 * one-per-minute throttle because this is a money trigger, not a page read;
		 * the per-move attempt floor below keeps it from looping.
		 */
		const runCheck = async (): Promise<void> => {
			if (cancelled) return
			if (!authStore.state.isAuthenticated || authStore.state.user?.pubkey !== pubkey) return
			if (cashuStore.state.status !== 'ready') return
			if (running) {
				rerun = true
				return
			}
			running = true
			try {
				syncRelaySubscriptions()
				const read = readContext()
				const bids = await discoverOwnBids(pubkey)
				for (const bid of bids) {
					if (!bid.id || ownBidIds.has(bid.id)) continue
					ownBidIds.add(bid.id)
					syncBidSubscriptions(bid.id)
				}
				for (const bid of bids) {
					if (bid.id) await inspectBid(bid.id, read)
				}

				const now = Date.now()
				const due = [...moveHints.values()].filter((move) => now - (lastAttemptAt.get(moveKey(move)) ?? 0) >= MOVE_ATTEMPT_MIN_INTERVAL_MS)
				if (due.length === 0) return
				for (const move of due) lastAttemptAt.set(moveKey(move), Date.now())
				await walletOps.claimAuctionReceipts({ force: true, moves: due })
			} catch (error) {
				console.error('[ArenaSettlementCourier] Settlement sweep failed:', error)
			} finally {
				running = false
				if (rerun && !cancelled) {
					rerun = false
					scheduleCheck()
				}
			}
		}

		function scheduleCheck(): void {
			if (cancelled || typeof window === 'undefined') return
			clearTimeout(checkTimer ?? undefined)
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
			clearInterval(pollInterval ?? undefined)
			clearTimeout(checkTimer ?? undefined)
			if (typeof window !== 'undefined') {
				window.removeEventListener('focus', onFocus)
				window.removeEventListener('online', onOnline)
			}
			if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
			closeAllSubscriptions()
		}
	}, [isAuthenticated, pubkey, walletReady])
}
