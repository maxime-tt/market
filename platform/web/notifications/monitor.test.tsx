/**
 * `monitor.test.tsx` — the watched-lot lane of the notification monitor, with the lot page **closed**.
 *
 * The monitor already watched the lots a user has bid on for a **higher bid** and for the chain's
 * verdict. This file pins the whole watched lane end to end against a fake NDK: the lot handles come
 * from the user's own 1441s, the positions from the lot's bids summed per bidder, and then
 *
 *   - a rival bid that raises their summed position past the user's produces a `bid-update`
 *     notification (the outbid) — both in the initial pass and **live**, from the subscription;
 *   - the chain's committed end (kind 1449, `arena.lot.v1` — the anti-snipe extension) produces one
 *     for a lot the user **leads**, and none for a lot the rival leads (that bidder was already told
 *     they were outbid).
 *
 * A real DOM is required: the monitor's phase/close timers are `window.setTimeout`, and its read marks
 * come from `localStorage` (`happy-dom`, installed before any DOM-touching module is imported — the
 * unit suite has no jsdom).
 *
 * `bun:test`'s `mock.module` is process-wide, so this file runs under `bun test --isolate`.
 */

import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { INITIAL_AUTH_STATE } from '@sdk/core/auth'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
}

/** happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const HAPPY_DOM = 'happy-dom'

const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }

const win = new Window({ url: 'http://localhost/' })
const globals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []

globals.IS_REACT_ACT_ENVIRONMENT = true

for (const key of Object.getOwnPropertyNames(win)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, { value: Reflect.get(win, key), configurable: true, writable: true })
		installedGlobals.push(key)
	} catch {
		// A window property Bun already owns (timers, fetch, localStorage, …) stays Bun's.
	}
}

const doc = globals.document as Document

// ---------------------------------------------------------------------------
// The fake NDK the monitor drives
// ---------------------------------------------------------------------------

interface RelayEvent {
	id: string
	pubkey: string
	kind: number
	created_at: number
	tags: string[][]
	content: string
}

interface FakeSubscription {
	filter: Record<string, unknown>
	handler: (event: RelayEvent) => void
}

const SELLER = 'a'.repeat(64)
const USER = 'b'.repeat(64)
const RIVAL = 'c'.repeat(64)
const LOT_A = `1440:${SELLER}:lot-a`
const LOT_B = `1440:${SELLER}:lot-b`
const ROOT_A = 'root-a'
const ROOT_B = 'root-b'

let idCounter = 0
function relayEvent(over: { kind: number; pubkey: string; created_at: number; tags?: string[][]; content?: string }): RelayEvent {
	idCounter += 1
	return { id: `evt-${idCounter}`, tags: [], content: '', ...over }
}

function bidEvent(coordinate: string, rootEventId: string, d: string, bidder: string, amount: number, createdAt: number): RelayEvent {
	return relayEvent({
		kind: 1441,
		pubkey: bidder,
		created_at: createdAt,
		tags: [
			['e', rootEventId],
			['a', coordinate],
		],
		content: JSON.stringify({ auction_id: d, amount }),
	})
}

function createEvent(coordinate: string, d: string, createdAt: number): RelayEvent {
	return relayEvent({
		kind: 1440,
		pubkey: SELLER,
		created_at: createdAt,
		tags: [['d', d]],
		content: JSON.stringify({ auction_id: d, title: d, startPrice: 100, durationSec: 3600, mode: 'fixed' }),
	})
}

/** A kind-1449 `arena.lot.v1` committed end — the chain's anti-snipe extension. */
function lotStateEvent(coordinate: string, endTime: number): RelayEvent {
	return relayEvent({
		kind: 1449,
		pubkey: 'e'.repeat(64),
		created_at: Math.floor(Date.now() / 1000),
		tags: [['auction', coordinate]],
		content: JSON.stringify({
			schema: 'arena.lot.v1',
			auction_id: coordinate,
			end_time: endTime,
			original_end_time: endTime - 300,
			extensions: 1,
		}),
	})
}

/** The user leads lot B (500 against 100) and is behind on lot A (100 against 200). */
const ownBids = [bidEvent(LOT_A, ROOT_A, 'lot-a', USER, 100, 1000), bidEvent(LOT_B, ROOT_B, 'lot-b', USER, 500, 1001)]
const lotBids = [...ownBids, bidEvent(LOT_A, ROOT_A, 'lot-a', RIVAL, 200, 1002), bidEvent(LOT_B, ROOT_B, 'lot-b', RIVAL, 100, 1003)]
const creates = [createEvent(LOT_A, 'lot-a', 900), createEvent(LOT_B, 'lot-b', 901)]

/** What the relay answers for one filter. Unanswered kinds answer empty, as a real relay would. */
function answer(filter: Record<string, unknown>): RelayEvent[] {
	const kinds = (filter.kinds ?? []) as number[]
	if (kinds.includes(1441)) {
		const authors = filter.authors as string[] | undefined
		if (authors) return ownBids.filter((event) => authors.includes(event.pubkey))
		return lotBids
	}
	if (kinds.includes(1440)) {
		const dValues = (filter['#d'] ?? []) as string[]
		return creates.filter((event) => dValues.some((d) => event.tags.some((tag) => tag[0] === 'd' && tag[1] === d)))
	}
	return []
}

const subscriptions: FakeSubscription[] = []

const fakeNdk = {
	subscribe(filter: Record<string, unknown>) {
		const subscription: FakeSubscription = { filter, handler: () => {} }
		subscriptions.push(subscription)
		return {
			on: (name: string, handler: (event: RelayEvent) => void) => {
				if (name === 'event') subscription.handler = handler
			},
			stop: () => {},
		}
	},
	async fetchEvents(filter: Record<string, unknown>) {
		return new Set(answer(filter))
	},
}

const realNdkStore = await import('@platform/web/ndk/ndkStore')
const realProductQuery = await import('@platform/web/products/productQuery')
mock.module('@platform/web/ndk/ndkStore', () => ({
	...realNdkStore,
	ndkActions: {
		...realNdkStore.ndkActions,
		getNDK: () => fakeNdk,
		fetchEventsWithTimeout: async (filters: unknown) => {
			const list = (Array.isArray(filters) ? filters : [filters]) as Array<Record<string, unknown>>
			return list.flatMap((filter) => answer(filter))
		},
	},
}))
mock.module('@platform/web/products/productQuery', () => ({ ...realProductQuery, fetchProductsByPubkey: async () => [] }))
mock.module('@platform/web/config/appConfigStore', () => ({ configStore: { state: { config: {} } } }))

// Imported after the mocks and the DOM (a static import is hoisted past both).
const { useNotificationMonitor } = await import('./monitor')
const { authStore } = await import('@platform/web/auth/authStore')
const { appNotificationsBinding } = await import('./binding')
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let root: Root | null = null
let container: HTMLElement | null = null

/** The counter every notification this lane produces lands in (`bid-updates`, the "Bids" row). */
function bidUpdates(): number {
	return appNotificationsBinding.snapshot().ledger.counts['bid-updates'] ?? 0
}

function Probe() {
	useNotificationMonitor()
	return null
}

/** Drain the monitor's (unawaited) initialisation: it awaits the relay reads, then subscribes. */
async function flush(times = 60): Promise<void> {
	for (let index = 0; index < times; index += 1) await act(async () => {})
}

/** Deliver one event on every live subscription whose filter asks for its kind. */
function emit(kind: number, event: RelayEvent): number {
	let delivered = 0
	for (const subscription of subscriptions) {
		if (!((subscription.filter.kinds ?? []) as number[]).includes(kind)) continue
		subscription.handler(event)
		delivered += 1
	}
	return delivered
}

beforeEach(async () => {
	subscriptions.length = 0
	authStore.setState(() => ({ ...INITIAL_AUTH_STATE, user: { pubkey: USER }, isAuthenticated: true }))
	container = doc.createElement('div')
	doc.body.appendChild(container)
	root = createRoot(container)
	await act(async () => {
		root!.render(createElement(Probe))
	})
	await flush()
})

afterEach(async () => {
	if (root) await act(async () => root!.unmount())
	root = null
	if (container) container.remove()
	container = null
	authStore.setState(() => INITIAL_AUTH_STATE)
})

afterAll(() => {
	for (const key of installedGlobals) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
})

// ---------------------------------------------------------------------------
// The watched lane
// ---------------------------------------------------------------------------

describe('useNotificationMonitor — a watched lot, with no lot page open', () => {
	test('the initial pass counts the rival who outbid the user, and only that lot', () => {
		// Lot A: the rival is ahead of the user → one notification. Lot B: the user leads → none.
		expect(bidUpdates()).toBe(1)
	})

	test('a live rival bid that outbids the user produces a notification', async () => {
		expect(bidUpdates()).toBe(1)

		const raised = bidEvent(LOT_A, ROOT_A, 'lot-a', RIVAL, 300, 2000)
		expect(emit(1441, raised)).toBeGreaterThan(0)
		await flush()

		expect(bidUpdates()).toBe(2)
	})

	test('a live rival bid that does not pass the user produces nothing', async () => {
		// Lot B: the user leads 500; the rival's live bid leaves them at 200.
		const smaller = bidEvent(LOT_B, ROOT_B, 'lot-b', RIVAL, 100, 2001)
		expect(emit(1441, smaller)).toBeGreaterThan(0)
		await flush()

		expect(bidUpdates()).toBe(1)
	})

	test('an anti-snipe extension notifies the bidder who leads the lot, and nobody else', async () => {
		expect(bidUpdates()).toBe(1)
		const nowSec = Math.floor(Date.now() / 1000)

		// Lot A: the rival leads it — the user was already told they were outbid.
		expect(emit(1449, lotStateEvent(LOT_A, nowSec + 7200))).toBeGreaterThan(0)
		await flush()
		expect(bidUpdates()).toBe(1)

		// Lot B: the user leads it — the chain moved its end.
		expect(emit(1449, lotStateEvent(LOT_B, nowSec + 3600))).toBeGreaterThan(0)
		await flush()
		expect(bidUpdates()).toBe(2)

		// The same committed end again (a validator republishing) announces nothing twice.
		expect(emit(1449, lotStateEvent(LOT_B, nowSec + 3600))).toBeGreaterThan(0)
		await flush()
		expect(bidUpdates()).toBe(2)
	})
})
