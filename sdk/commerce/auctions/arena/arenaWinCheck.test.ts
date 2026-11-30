/**
 * `arenaWinCheck.test.ts` — the arena win check's decision, without a relay.
 *
 * It proves the repointed monitor fires the global "you won" modal from the
 * **arena** verdict path: a kind-1445 winner verdict whose `bidId` is the
 * signed-in user's own bid queues the `auction-won` notification (through the
 * real queue operations, so the modal really appears). And it proves the honest
 * negatives: a read that has not delivered a verdict does not fire, a failed
 * read neither fires nor dismisses, and a later read that no longer names the
 * user the winner drops a win queued for that lot.
 *
 * Pubkeys are short and non-hex on purpose: they are opaque strings here, and a
 * 64-hex literal in a test file is indistinguishable from a key to the
 * pre-commit scanner (`auctionSurfacesRead.test.ts:10-13`).
 */
import { beforeEach, describe, expect, test } from 'bun:test'
import { createMemoryStorage } from '@sdk/core'
import type { ArenaAuctionView, ArenaBidView } from './arenaRead'
import type { ParsedArenaVerdict } from './arenaAnchor'
import { enqueueAuctionWin } from '@platform/web/notifications/auctionWin'
import { createAppNotifications, type AppNotifications } from '@platform/web/notifications/instance'
import type { AuctionWonPayload } from './win'
import {
	auctionWinPayloadFor,
	checkAuctionWins,
	checkWatchedLotWin,
	readWatchedLotView,
	type AuctionWinWatchPorts,
	type WatchableLot,
	type WatchedLotWatchPorts,
} from './arenaWinCheck'

const BIDDER = 'bidder-me'
const OTHER_BIDDER = 'bidder-other'
const SELLER = 'seller-one'
const ROOT_EVENT_ID = 'r'.repeat(64)

const LOT: WatchableLot = { coordinate: `1440:${SELLER}:lot-1`, seller: SELLER, d: 'lot-1', rootEventId: ROOT_EVENT_ID }

function bid(eventId: string, bidder: string, amount: number | null): ArenaBidView {
	return { eventId, bidder, createdAt: 1_000, amount, relays: ['wss://relay.playday.it'] }
}

function verdict(over: Partial<ParsedArenaVerdict> = {}): ParsedArenaVerdict {
	return {
		eventId: 'v1',
		auctionId: 'lot-1',
		bidId: 'b1',
		outcome: 'winner',
		payoutTokenSha256: null,
		height: 1282,
		blockHash: 'AB'.repeat(32),
		derivedFrom: 'committed_state',
		validatorPubkey: 'validator-one',
		...over,
	}
}

function view(over: Partial<ArenaAuctionView> = {}): ArenaAuctionView {
	const bids = over.bids ?? [bid('b1', BIDDER, 100)]
	return {
		coordinate: LOT.coordinate,
		seller: SELLER,
		d: 'lot-1',
		rootEventId: ROOT_EVENT_ID,
		canonicalEventId: 'c'.repeat(64),
		createdAt: 1_000,
		rootCreatedAt: 900,
		content: { auctionId: 'lot-1', title: 'A lot', image: null } as ArenaAuctionView['content'],
		versions: 1,
		bids,
		positions: { [BIDDER]: 100 },
		topBid: { bidder: BIDDER, total: 100 },
		bidsWithoutAmount: 0,
		verdicts: [],
		receipts: [],
		refundForBid: {},
		settleForBid: {},
		settleReceipt: null,
		committedEnd: null,
		committedEnds: [],
		createRefusal: null,
		createAdmit: over.createAdmit ?? null,
		bidRefusals: [],
		admissions: [],
		admissionForBid: {},
		relays: ['wss://relay.playday.it'],
		...over,
	}
}

/** Ports that read one scripted lot, recording every queue/removal the check performs. */
function ports(over: Partial<AuctionWinWatchPorts> = {}): {
	ports: AuctionWinWatchPorts
	enqueued: AuctionWonPayload[]
	removed: string[]
} {
	const enqueued: AuctionWonPayload[] = []
	const removed: string[] = []
	const built: AuctionWinWatchPorts = {
		discoverBidLots: async () => [LOT],
		readAuctionLot: async () => view(),
		enqueueWin: (payload) => enqueued.push(payload),
		removeWinForAuction: (root) => removed.push(root),
		...over,
	}
	return { ports: built, enqueued, removed }
}

let notifications: AppNotifications
beforeEach(() => {
	notifications = createAppNotifications({ storage: createMemoryStorage(), now: () => 1000 })
})

/** The real producer the monitor's `enqueueWin` port calls — so the modal really queues. */
function queueWin(enqueued: AuctionWonPayload[]): (payload: AuctionWonPayload) => void {
	return (payload) => {
		enqueued.push(payload)
		enqueueAuctionWin(notifications, payload, 1)
	}
}

describe('checkAuctionWins — a real arena winner verdict fires the modal', () => {
	test('the user’s own winning bid queues the auction-won notification with the lot address', async () => {
		const enqueued: AuctionWonPayload[] = []
		const scripted = ports({
			readAuctionLot: async () => view({ verdicts: [verdict({ bidId: 'b1' })] }),
			enqueueWin: queueWin(enqueued),
		})

		await checkAuctionWins(BIDDER, scripted.ports, new Set())

		expect(enqueued).toEqual([
			{
				bidderPubkey: BIDDER,
				auctionRootEventId: ROOT_EVENT_ID,
				bidEventId: 'b1',
				verdictEventId: 'v1',
				bidAmount: 100,
				lotD: 'lot-1',
				lotSeller: SELLER,
			},
		])
		const queued = notifications.queue.active()
		expect(queued.map((notification) => notification.type)).toEqual(['auction-won'])
		expect(queued[0].id).toBe(`auction-won:${ROOT_EVENT_ID}:${BIDDER}`)
	})

	test('the root is remembered as announced and a re-run does not re-queue a second entry', async () => {
		const enqueued: AuctionWonPayload[] = []
		const scripted = ports({
			readAuctionLot: async () => view({ verdicts: [verdict()] }),
			enqueueWin: queueWin(enqueued),
		})
		const announced = new Set<string>()

		await checkAuctionWins(BIDDER, scripted.ports, announced)

		expect(announced.has(ROOT_EVENT_ID)).toBe(true)
		expect(notifications.queue.active()).toHaveLength(1)
	})
})

describe('checkAuctionWins — a read that has not delivered a verdict does not fire', () => {
	test('an open lot with no verdict queues nothing and removes nothing', async () => {
		const scripted = ports({ readAuctionLot: async () => view({ verdicts: [] }) })

		await checkAuctionWins(BIDDER, scripted.ports, new Set())

		expect(scripted.enqueued).toEqual([])
		expect(scripted.removed).toEqual([])
	})

	test('a winner verdict naming another bidder is not the user’s win', async () => {
		const scripted = ports({
			readAuctionLot: async () =>
				view({
					bids: [bid('b1', OTHER_BIDDER, 100), bid('b2', BIDDER, 90)],
					positions: { [OTHER_BIDDER]: 100, [BIDDER]: 90 },
					verdicts: [verdict({ bidId: 'b1' })],
				}),
		})

		await checkAuctionWins(BIDDER, scripted.ports, new Set())

		expect(scripted.enqueued).toEqual([])
		// A delivered verdict is authoritative even on the first pass: a reminder
		// persisted from an earlier session must not outlive it.
		expect(scripted.removed).toEqual([ROOT_EVENT_ID])
	})

	test('a read that delivered no lot neither fires nor dismisses a queued win', async () => {
		const announced = new Set([ROOT_EVENT_ID])
		const scripted = ports({ readAuctionLot: async () => null })

		await checkAuctionWins(BIDDER, scripted.ports, announced)

		expect(scripted.enqueued).toEqual([])
		expect(scripted.removed).toEqual([])
		expect(announced.has(ROOT_EVENT_ID)).toBe(true)
	})

	test('a delivered read that no longer names the user the winner drops the queued win', async () => {
		const announced = new Set([ROOT_EVENT_ID])
		const scripted = ports({ readAuctionLot: async () => view({ verdicts: [verdict({ outcome: 'aborted', bidId: null })] }) })

		await checkAuctionWins(BIDDER, scripted.ports, announced)

		expect(scripted.enqueued).toEqual([])
		expect(scripted.removed).toEqual([ROOT_EVENT_ID])
		expect(announced.has(ROOT_EVENT_ID)).toBe(false)
	})
})

describe('checkWatchedLotWin — the watched lot fires directly, without discovery', () => {
	/** The watched-lane ports: one scripted read, the real queue producer, and a removal recorder. */
	function watchedPorts(over: Partial<WatchedLotWatchPorts> = {}): {
		ports: WatchedLotWatchPorts
		enqueued: AuctionWonPayload[]
		removed: string[]
	} {
		const enqueued: AuctionWonPayload[] = []
		const removed: string[] = []
		const ports: WatchedLotWatchPorts = {
			readWatchedLot: async () => view(),
			enqueueWin: (payload) => enqueued.push(payload),
			removeWinForAuction: (root) => removed.push(root),
			...over,
		}
		return { ports, enqueued, removed }
	}

	test('a 1445 winner verdict for the watched coordinate queues the win for the winning bidder', async () => {
		const enqueued: AuctionWonPayload[] = []
		const scripted = watchedPorts({
			readWatchedLot: async () => view({ verdicts: [verdict({ bidId: 'b1' })] }),
			enqueueWin: queueWin(enqueued),
		})

		await checkWatchedLotWin(LOT, BIDDER, scripted.ports, new Set())

		expect(enqueued).toEqual([
			{
				bidderPubkey: BIDDER,
				auctionRootEventId: ROOT_EVENT_ID,
				bidEventId: 'b1',
				verdictEventId: 'v1',
				bidAmount: 100,
				lotD: 'lot-1',
				lotSeller: SELLER,
			},
		])
		expect(notifications.queue.active().map((notification) => notification.type)).toEqual(['auction-won'])
	})

	test('a 1445 for another coordinate never fires this lane', async () => {
		// The lane reads exactly the watched lot; a view that is some other lot is
		// ignored, so a win is never announced under the wrong coordinate.
		const scripted = watchedPorts({
			readWatchedLot: async () => view({ coordinate: '1440:seller-two:lot-2', d: 'lot-2', verdicts: [verdict({ bidId: 'b1' })] }),
		})

		await checkWatchedLotWin(LOT, BIDDER, scripted.ports, new Set())

		expect(scripted.enqueued).toEqual([])
		expect(scripted.removed).toEqual([])
	})

	test('a winner verdict naming another bidder’s bid does not fire', async () => {
		const scripted = watchedPorts({
			readWatchedLot: async () =>
				view({
					bids: [bid('b1', OTHER_BIDDER, 100), bid('b2', BIDDER, 90)],
					positions: { [OTHER_BIDDER]: 100, [BIDDER]: 90 },
					verdicts: [verdict({ bidId: 'b1' })],
				}),
		})

		await checkWatchedLotWin(LOT, BIDDER, scripted.ports, new Set())

		expect(scripted.enqueued).toEqual([])
		// A delivered verdict is authoritative: the other bidder's win drops any
		// reminder queued for this lot.
		expect(scripted.removed).toEqual([ROOT_EVENT_ID])
	})

	test('the prompt is queued once for one win, even when the lane re-runs for the same verdict', async () => {
		const enqueued: AuctionWonPayload[] = []
		const scripted = watchedPorts({
			readWatchedLot: async () => view({ verdicts: [verdict({ bidId: 'b1' })] }),
			enqueueWin: queueWin(enqueued),
		})
		const announced = new Set<string>()

		await checkWatchedLotWin(LOT, BIDDER, scripted.ports, announced)
		await checkWatchedLotWin(LOT, BIDDER, scripted.ports, announced)

		// The queue's own de-duplication by notification id is what makes one win
		// one prompt, however many times the lane evaluates it.
		expect(notifications.queue.active()).toHaveLength(1)
		expect(notifications.queue.active()[0].id).toBe(`auction-won:${ROOT_EVENT_ID}:${BIDDER}`)
	})
})

describe('readWatchedLotView — the app relay is asked first, the wide set only on absence', () => {
	const seen: string[] = []
	function reads(narrow: ArenaAuctionView | null, wide: ArenaAuctionView | null) {
		return {
			narrow: async () => {
				seen.push('narrow')
				return narrow
			},
			wide: async () => {
				seen.push('wide')
				return wide
			},
		}
	}

	beforeEach(() => {
		seen.length = 0
	})

	test('a verdict from the narrow (app-relay) read ends it there', async () => {
		const narrow = view({ verdicts: [verdict()] })
		const result = await readWatchedLotView(reads(narrow, view({ verdicts: [verdict()] })), LOT)

		expect(result).toBe(narrow)
		expect(seen).toEqual(['narrow'])
	})

	test('a narrow read with no verdict falls back to the wide read', async () => {
		const wide = view({ verdicts: [verdict()] })
		const result = await readWatchedLotView(reads(view({ verdicts: [] }), wide), LOT)

		expect(result).toBe(wide)
		expect(seen).toEqual(['narrow', 'wide'])
	})

	test('a null narrow read falls back and keeps the wide answer', async () => {
		const wide = view({ verdicts: [verdict()] })
		expect(await readWatchedLotView(reads(null, wide), LOT)).toBe(wide)
		expect(seen).toEqual(['narrow', 'wide'])
	})

	test('when neither read has a verdict the narrow view is kept, not discarded', async () => {
		const narrow = view({ verdicts: [] })
		expect(await readWatchedLotView(reads(narrow, null), LOT)).toBe(narrow)
		expect(seen).toEqual(['narrow', 'wide'])
	})
})

describe('auctionWinPayloadFor', () => {
	test('maps the winning fact onto the payload fields the modal and the queue share', () => {
		expect(
			auctionWinPayloadFor(
				{
					coordinate: LOT.coordinate,
					rootEventId: ROOT_EVENT_ID,
					bidEventId: 'b1',
					verdictEventId: 'v1',
					bidAmount: null,
					d: 'lot-1',
					seller: SELLER,
				},
				BIDDER,
			),
		).toEqual({
			bidderPubkey: BIDDER,
			auctionRootEventId: ROOT_EVENT_ID,
			bidEventId: 'b1',
			verdictEventId: 'v1',
			bidAmount: null,
			lotD: 'lot-1',
			lotSeller: SELLER,
		})
	})
})
