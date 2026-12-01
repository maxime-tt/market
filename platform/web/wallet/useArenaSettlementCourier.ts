/**
 * `useArenaSettlementCourier.ts` — the app is its own courier.
 *
 * The validators carry out every settlement themselves (ADR-0070, arena ADR
 * 0012), so an outbid bid comes back within seconds with nobody online. This
 * courier is the backup: it claims each validator receipt (1443/1444) the
 * moment it lands, and only does the swap itself if no receipt has arrived
 * VALIDATOR_FIRST_GRACE_MS after the signature. (From 2026-11-24 to 27 a
 * separate facilitator did this job and was down, and nothing settled.)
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
 * **Validators first (ADR-0070).** The validators carry out every due move
 * themselves within seconds and publish the receipt (kind 1443 refund / 1444
 * settle). The app claims the moment that receipt lands, and only swaps the
 * escrow itself if no receipt has arrived {@link VALIDATOR_FIRST_GRACE_MS}
 * after the committee signature — so it never races the validators, and a
 * refund still lands if they are slow.
 *
 * Non-authoritative by construction: a validator or facilitator may do the same work at the
 * same time. The persisted `arena_receipt_claims_v1` record makes a second claim
 * at-most-once, and the mint rejects a second swap of the same proofs.
 */
import { useEffect } from 'react'
import { useStore } from '@tanstack/react-store'
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import {
	ARENA_AUCTION_BID_KIND,
	ARENA_AUCTION_REFUND_KIND,
	ARENA_AUCTION_SETTLE_KIND,
	ARENA_COMMITTEE_SIGNATURE_KIND,
	ARENA_SETTLEMENT_CARRIER_KIND,
	ARENA_STATE_COMMITMENT_KIND,
} from '@sdk/commerce/auctions/constants'
import {
	loadArenaReceiptClaimRecord,
	parseArenaBidFundingContent,
	parseArenaCommitteeSignatureEvent,
	parseArenaStateCommitment,
	type ParsedArenaCommitteeSignature,
	type ParsedArenaParams,
} from '@sdk/commerce/auctions/arena'
import { authStore } from '@platform/web/auth/authStore'
import { getReadContext } from '@platform/web/readContext'
import { createWebRelayReadContext } from '@platform/web/sdkNostrIo'
import { applesauceIo } from '@platform/web/applesauceIo'
import { createWebArenaParamsRead } from '@platform/web/auctions/relay/arenaParamsRead'
import { webArenaRelays } from '@platform/web/auctions/relay/arenaRelays'
import { cashuStore, walletOps } from '@platform/web/wallet/walletOps'
import { clearArenaReturning, markArenaReturning, resetArenaReturning } from '@platform/web/wallet/arenaReturningStore'
import { refundFeedItem } from '@platform/web/notifications/feed'
import { notificationFeedActions } from '@platform/web/notifications/feedStore'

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
/**
 * How long the app leaves a signed move to the validators before it swaps the
 * escrow itself (ADR-0070). They act within seconds; this only matters when
 * they are slow or down.
 */
const VALIDATOR_FIRST_GRACE_MS = 20_000
/**
 * Bids per batched `#bid` read or live subscription (ADR-0066). One REQ names
 * many bids instead of two REQs per bid; the cap keeps a filter inside what a
 * relay accepts.
 */
const BID_BATCH = 100

/** `ids` in slices of {@link BID_BATCH}. */
function batches(ids: readonly string[]): string[][] {
	const out: string[][] = []
	for (let i = 0; i < ids.length; i += BID_BATCH) out.push(ids.slice(i, i + BID_BATCH))
	return out
}

/** The bid a 1451 or 1452 names, from its `bid` tag. */
function taggedBid(event: Event): string | null {
	return event.tags.find((tag) => tag[0] === 'bid')?.[1] ?? null
}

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
	const read = createWebRelayReadContext(getReadContext().store as unknown as EventStorePort<Event>, webArenaRelays(), {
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
		// Arena traffic stays on the instance relay (ADR-0065): bids, committee
		// signatures and carriers are published there, and asking every query
		// relay only added sockets and REQs to the claim path.
		let relayKey = webArenaRelays().join('|')
		let pollInterval: ReturnType<typeof setInterval> | null = null
		let checkTimer: ReturnType<typeof setTimeout> | null = null
		let paramsCache: { at: number; params: ParsedArenaParams | null } | null = null
		let tipCache: { at: number; height: number | null; time: number | null } | null = null

		const ownBidIds = new Set<string>()
		/** Escrow sats per own bid, from the bid's own funding content (for "returning"). */
		const escrowByBid = new Map<string, number>()
		/** The lot each own bid is on (`a` tag), for the refund notification. */
		const lotByBid = new Map<string, string>()
		/** Refunds already announced in the feed this session. */
		const announcedRefunds = new Set<string>()
		/** When a move's committee signature was first seen (ms), and moves whose receipt or carrier arrived. */
		const signedAt = new Map<string, number>()
		const receiptSeen = new Set<string>()
		const learnBid = (event: Event): void => {
			if (!event.id || escrowByBid.has(event.id)) return
			const lot = event.tags.find((tag) => tag[0] === 'a')?.[1]
			if (lot) lotByBid.set(event.id, lot)
			try {
				const funding = parseArenaBidFundingContent(event)
				escrowByBid.set(
					event.id,
					funding.proofs.reduce((sum, proof) => sum + proof.amount, 0),
				)
			} catch {
				// A bid with no readable escrow has nothing to show as returning.
			}
		}
		/**
		 * Refunds signed but not yet claimed are shown as "returning" (ADR-0066);
		 * a refund the claim record holds leaves the list.
		 */
		const syncReturning = (): void => {
			const record = loadArenaReceiptClaimRecord(pubkey)
			const claimed = new Set(record.map((move) => move.moveKey))
			const done: string[] = []
			for (const move of moveHints.values()) {
				if (move.outcome !== 'refund') continue
				if (claimed.has(moveKey(move))) done.push(move.bidEventId)
				else markArenaReturning(move.bidEventId, escrowByBid.get(move.bidEventId) ?? 0)
			}
			clearArenaReturning(done)
			// "N sats back in your wallet" (ADR-0070), once per refunded bid.
			for (const bidEventId of done) {
				if (announcedRefunds.has(bidEventId)) continue
				announcedRefunds.add(bidEventId)
				notificationFeedActions.upsert(
					refundFeedItem(bidEventId, lotByBid.get(bidEventId) ?? '', escrowByBid.get(bidEventId) ?? 0, Math.floor(Date.now() / 1000)),
				)
			}
		}
		/** Bids with an open 1451/1452 watch, and the closers of those watches. */
		const watchedBids = new Set<string>()
		const bidUnsubscribes: Array<() => void> = []
		const seenSignatures = new Set<string>()
		const moveHints = new Map<string, MoveHint>()
		const lastAttemptAt = new Map<string, number>()
		let bidSubscription: (() => void) | null = null

		const readContext = () =>
			createWebRelayReadContext(getReadContext().store as unknown as EventStorePort<Event>, webArenaRelays(), {
				deadlineMs: DISCOVERY_TIMEOUT_MS,
			})

		const readParams = async (): Promise<ParsedArenaParams | null> => {
			if (paramsCache !== null && Date.now() - paramsCache.at < PARAMS_CACHE_MS) return paramsCache.params
			try {
				const { params } = await createWebArenaParamsRead({
					relays: webArenaRelays(),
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
			if (move.outcome === 'refund') syncReturning()
		}

		/** Bids whose 1451/1452 facts have been read once; the live subscriptions cover them after that. */
		const inspected = new Set<string>()

		/** Whether the app may act on a move now: its receipt is in, or the validators had their grace. */
		const mayClaim = (move: MoveHint, now: number): boolean => {
			const key = moveKey(move)
			if (receiptSeen.has(key)) return true
			const at = signedAt.get(key)
			return at === undefined || now - at >= VALIDATOR_FIRST_GRACE_MS
		}
		const graceTimers: Array<ReturnType<typeof setTimeout>> = []
		/** Leave a freshly signed move to the validators; act ourselves only if no receipt came. */
		const claimAfterGrace = (move: MoveHint): void => {
			graceTimers.push(
				setTimeout(() => {
					if (!receiptSeen.has(moveKey(move))) claimNow(move)
				}, VALIDATOR_FIRST_GRACE_MS),
			)
		}

		/**
		 * One bounded read of the 1451/1452 facts the given bids may already have,
		 * **batched** (ADR-0066): two REQs per {@link BID_BATCH} bids, in parallel,
		 * instead of two sequential REQs per bid. With a few hundred bids the old
		 * walk took minutes before the first claim could run.
		 */
		const inspectBids = async (bidEventIds: readonly string[], read: ReturnType<typeof createWebRelayReadContext>): Promise<void> => {
			const wanted = new Set(bidEventIds)
			if (wanted.size === 0) return
			const reads = batches([...wanted]).flatMap((ids) => [
				read.fetch([{ kinds: [ARENA_COMMITTEE_SIGNATURE_KIND], '#bid': ids, limit: ids.length * 4 }]),
				read.fetch([{ kinds: [ARENA_SETTLEMENT_CARRIER_KIND], '#bid': ids, limit: ids.length * 4 }]),
				read.fetch([{ kinds: [ARENA_AUCTION_REFUND_KIND, ARENA_AUCTION_SETTLE_KIND], '#bid': ids, limit: ids.length * 2 }]),
			])
			const events = (await Promise.all(reads)).flat()
			for (const event of events) {
				const bidEventId = taggedBid(event)
				if (bidEventId === null || !wanted.has(bidEventId)) continue
				if (event.kind === ARENA_AUCTION_REFUND_KIND || event.kind === ARENA_AUCTION_SETTLE_KIND) {
					const move: MoveHint = { bidEventId, outcome: event.kind === ARENA_AUCTION_REFUND_KIND ? 'refund' : 'settle' }
					receiptSeen.add(moveKey(move))
					rememberMove(move)
					continue
				}
				if (event.kind === ARENA_SETTLEMENT_CARRIER_KIND) {
					const outcome = carrierOutcome(event)
					if (outcome !== null) {
						receiptSeen.add(moveKey({ bidEventId, outcome }))
						rememberMove({ bidEventId, outcome })
					}
					continue
				}
				if (event.id !== '' && seenSignatures.has(event.id)) continue
				const parsed = await verifySignature(event, read)
				if (parsed === null || parsed.bid !== bidEventId) continue
				seenSignatures.add(event.id)
				const move: MoveHint = { bidEventId, outcome: parsed.outcome }
				if (!signedAt.has(moveKey(move))) signedAt.set(moveKey(move), (event.created_at ?? 0) * 1000)
				rememberMove(move)
			}
			for (const id of wanted) inspected.add(id)
		}

		/**
		 * Claim one move **now** (ADR-0066). A verified committee signature is the
		 * whole authority the claim needs, so a live one goes straight to the
		 * claim order instead of waiting behind a full rediscovery of every bid.
		 * The attempt floor and the persisted claim record keep it at-most-once.
		 */
		const claimNow = (move: MoveHint, options?: { receipt?: boolean }): void => {
			if (cancelled || cashuStore.state.status !== 'ready') return
			const key = moveKey(move)
			// A receipt is the validators' finished work: claim it at once, past the attempt floor.
			if (!options?.receipt && Date.now() - (lastAttemptAt.get(key) ?? 0) < MOVE_ATTEMPT_MIN_INTERVAL_MS) return
			lastAttemptAt.set(key, Date.now())
			void walletOps
				.claimAuctionReceipts({ force: true, moves: [move] })
				.catch((error: unknown) => {
					console.error('[ArenaSettlementCourier] Immediate claim failed (the sweep retries):', error)
				})
				.finally(syncReturning)
		}

		/**
		 * Live 1451/1452 watches for these bids, **batched** (ADR-0066): one pair of
		 * subscriptions per {@link BID_BATCH} bids on the arena relays, instead of a
		 * pair per bid on every query relay. A bidder with a few hundred bids used
		 * to hold several hundred open REQs.
		 */
		const syncBidSubscriptions = (bidEventIds: readonly string[]): void => {
			if (cancelled) return
			const fresh = bidEventIds.filter((id) => !watchedBids.has(id))
			if (fresh.length === 0) return
			for (const id of fresh) watchedBids.add(id)
			const relayUrls = webArenaRelays()
			for (const ids of batches(fresh)) {
				const wanted = new Set(ids)
				bidUnsubscribes.push(
					applesauceIo.subscribe(
						{ kinds: [ARENA_COMMITTEE_SIGNATURE_KIND], '#bid': ids },
						(event) => {
							const bidEventId = taggedBid(event as Event)
							if (bidEventId === null || !wanted.has(bidEventId)) return
							void (async () => {
								if (event.id !== '' && seenSignatures.has(event.id)) return
								const parsed = await verifySignature(event as Event, readContext())
								if (parsed === null || parsed.bid !== bidEventId) return
								seenSignatures.add(event.id)
								const move: MoveHint = { bidEventId, outcome: parsed.outcome }
								if (!signedAt.has(moveKey(move))) signedAt.set(moveKey(move), Date.now())
								rememberMove(move)
								// The validators carry it out within seconds (ADR-0070).
								claimAfterGrace(move)
							})()
						},
						{ relayUrls },
					),
				)
				bidUnsubscribes.push(
					applesauceIo.subscribe(
						{ kinds: [ARENA_SETTLEMENT_CARRIER_KIND], '#bid': ids },
						(event) => {
							const bidEventId = taggedBid(event as Event)
							const outcome = carrierOutcome(event as Event)
							if (bidEventId === null || outcome === null || !wanted.has(bidEventId)) return
							receiptSeen.add(moveKey({ bidEventId, outcome }))
							rememberMove({ bidEventId, outcome })
							scheduleCheck()
						},
						{ relayUrls },
					),
				)
				// The validators' receipts: the refund (1443) or settle (1444) is done — claim it now.
				bidUnsubscribes.push(
					applesauceIo.subscribe(
						{ kinds: [ARENA_AUCTION_REFUND_KIND, ARENA_AUCTION_SETTLE_KIND], '#bid': ids },
						(event) => {
							const bidEventId = taggedBid(event as Event)
							if (bidEventId === null || !wanted.has(bidEventId)) return
							const move: MoveHint = {
								bidEventId,
								outcome: event.kind === ARENA_AUCTION_REFUND_KIND ? 'refund' : 'settle',
							}
							receiptSeen.add(moveKey(move))
							rememberMove(move)
							claimNow(move, { receipt: true })
						},
						{ relayUrls },
					),
				)
			}
		}

		const closeAllSubscriptions = (): void => {
			for (const unsubscribe of bidUnsubscribes) {
				try {
					unsubscribe()
				} catch (error) {
					console.error('[ArenaSettlementCourier] Failed to close a relay subscription:', error)
				}
			}
			bidUnsubscribes.length = 0
			watchedBids.clear()
			if (bidSubscription) bidSubscription()
			bidSubscription = null
		}

		const openBidSubscription = (): void => {
			bidSubscription = applesauceIo.subscribe(
				{ kinds: [ARENA_AUCTION_BID_KIND], authors: [pubkey] },
				(event) => {
					if (cancelled || !event.id || ownBidIds.has(event.id)) return
					ownBidIds.add(event.id)
					learnBid(event as Event)
					syncBidSubscriptions([event.id])
					scheduleCheck()
				},
				{ relayUrls: webArenaRelays() },
			)
		}

		/** Relays load after boot: when the policy's set changes, rebuild every subscription on the new set. */
		const syncRelaySubscriptions = (): void => {
			const currentKey = webArenaRelays().join('|')
			if (currentKey === relayKey) return
			relayKey = currentKey
			closeAllSubscriptions()
			openBidSubscription()
			syncBidSubscriptions([...ownBidIds])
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
				const discovered: string[] = []
				for (const bid of bids) {
					learnBid(bid)
					if (!bid.id || ownBidIds.has(bid.id)) continue
					ownBidIds.add(bid.id)
					discovered.push(bid.id)
				}
				syncBidSubscriptions(discovered)
				// Only bids not read before: the live subscriptions carry anything
				// newer for the rest, and the 60 s poll re-runs this for new bids.
				await inspectBids(
					bids.map((bid) => bid.id).filter((id): id is string => Boolean(id) && !inspected.has(id)),
					read,
				)

				const now = Date.now()
				const due = [...moveHints.values()].filter(
					(move) => mayClaim(move, now) && now - (lastAttemptAt.get(moveKey(move)) ?? 0) >= MOVE_ATTEMPT_MIN_INTERVAL_MS,
				)
				if (due.length === 0) return
				for (const move of due) lastAttemptAt.set(moveKey(move), Date.now())
				await walletOps.claimAuctionReceipts({ force: true, moves: due })
				syncReturning()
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
			for (const timer of graceTimers) clearTimeout(timer)
			clearInterval(pollInterval ?? undefined)
			clearTimeout(checkTimer ?? undefined)
			if (typeof window !== 'undefined') {
				window.removeEventListener('focus', onFocus)
				window.removeEventListener('online', onOnline)
			}
			if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
			closeAllSubscriptions()
			resetArenaReturning()
		}
	}, [isAuthenticated, pubkey, walletReady])
}
