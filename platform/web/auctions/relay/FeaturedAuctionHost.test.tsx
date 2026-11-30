/**
 * `FeaturedAuctionHost.test.tsx` — the `/auctions` featured panel's read wiring.
 *
 * The panel is the reason the route still reads relays once the lots index serves
 * the grid. Three contracts matter and none is visible in a snapshot render, so
 * this file runs the real effects in a DOM:
 *
 * 1. **`useArenaLotRead({ enabled: false })` dials nothing.** The route keeps the
 *    hook call unconditional (rules of hooks) and passes the index switch; the
 *    read must then never open, leaving the state at its empty `loading` value.
 * 2. **A named lot opens a lot-scoped read.** `FeaturedAuctionHost` reads its own
 *    card's lot (`arenaLotFilters` / `arenaLotFollowUpFilters`) instead of the
 *    whole arena, which is what makes the panel as fast as the grid.
 * 3. **The index card paints at once.** While that read is `loading` the panel
 *    shows the summary it was handed (image, title, starting/top bid, countdown,
 *    seller) and only swaps in the full `ArenaAuctionLotHost` once the read
 *    leaves `loading` — the first paint never waits on the relay.
 *
 * `createWebArenaAuctionRead` is faked and its init recorded, so the assertions
 * are about what the panel actually asked the transport for. The transport seams
 * (`readContext`, `sdkNostrIo`, `arenaParamsRead`) and the hosts the lot page
 * mounts under it (`AuctionBidHost`, profiles, the fulfilment claim queries, the
 * chat panel) are doubled — the same set `ArenaAuctionLotHost.test.tsx` doubles —
 * so a real `ArenaAuctionLotHost` renders without a relay, a mint or a
 * `QueryClient`.
 */

import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { ARENA_AUCTION_CREATE_KIND } from '@sdk/commerce/auctions/constants'
import { makeCreateAdmitEvent } from '@sdk/commerce/auctions/arena/arenaCreateAdmitFixture'
import {
	arenaLotFilters,
	arenaLotFollowUpFilters,
	decodeArenaEvent,
	type ArenaAuctionEvent,
	type ArenaAuctionCardModel,
} from '@sdk/commerce/auctions/arena'
import type { NostrEventLike } from '@sdk/core'
import { priceLine } from '@ui/auction/arena/model'
import type { ArenaLotReadInit } from '@platform/web/auctions/relay/ArenaAuctionLotHost'

// ---------------------------------------------------------------------------
// The transport is faked before the hook modules are evaluated.
// ---------------------------------------------------------------------------

const HEALTH = {
	relays: ['wss://relay.test'],
	eose: ['wss://relay.test'],
	answered: ['wss://relay.test'],
	refused: [],
	unreachable: [],
	pending: [],
	failed: [],
	noRelaysReachable: false,
	empty: true,
	aborted: false,
}

/** What the read was asked for — the whole point of this file. */
interface RecordedRead {
	filters?: unknown
	followUpFilters?: unknown
}

const reads: RecordedRead[] = []

/**
 * How the one fake cycle behaves. `hold` parks the read **before** its caught-up
 * marker, so a test can prove what the panel paints while the read is still
 * `loading`; `release` is how it is then let go. `batch` is the decoded events
 * the marker follows, so the swapped-in full panel has a real lot to resolve.
 */
let hold = false
let release: (() => void) | null = null
let batch: ArenaAuctionEvent[] = []

mock.module('@platform/web/auctions/relay/arenaAuctionRead', () => ({
	createWebArenaAuctionRead: (init: RecordedRead) => {
		reads.push(init)
		return {
			// One cycle: a single caught-up marker, then the stream ends.
			events: async function* () {
				if (hold) {
					const { promise, resolve } = Promise.withResolvers<void>()
					release = resolve
					await promise
				}
				if (batch.length > 0) yield { type: 'events', events: batch }
				yield { type: 'boundary', health: HEALTH }
			},
			missingCreateAdmissions: async () => ({ events: [], refusals: [] }),
			close: () => {},
		}
	},
}))

// The lot page's chain-term read is a different family (1448) and its own
// transport; this file is about the 1440 read, so it answers "no term" rather
// than reaching a relay.
mock.module('@platform/web/auctions/relay/arenaParamsRead', () => ({
	ARENA_PARAMS_REFRESH_MS: 60_000,
	createWebArenaParamsRead: () => async () => ({ params: null }),
}))

// The hosts the lot page mounts under its own gates. Doubled for the same reason
// `ArenaAuctionLotHost.test.tsx` doubles them: this render has no wallet, no
// signer and no `QueryClientProvider`.
mock.module('@platform/web/auctions/relay/AuctionBidHost', () => ({
	useAuctionBidController: () => ({
		viewer: null,
		check: null,
		blockedReason: 'no-wallet',
		amountInput: '',
		prefill: '',
		dirty: false,
		onAmountChange: () => {},
		pending: false,
		submission: { phase: 'idle' },
		onSubmit: () => {},
		onSubmitAmount: () => {},
		depositModal: null,
	}),
}))
mock.module('@platform/web/profiles/profileQuery', () => ({
	useProfile: () => ({ data: undefined }),
	getNormalizedProfileDisplayName: () => '',
}))
mock.module('@platform/web/profiles/userCardHosts', () => ({
	UserCardHost: (props: { pubkey?: string }) => createElement('span', null, props.pubkey ?? ''),
	AvatarHost: (props: { pubkey?: string }) => createElement('span', null, props.pubkey ?? ''),
}))
mock.module('@platform/web/auctions/auctionsQuery', () => ({
	useAuctionClaimOrders: () => ({ data: [] }),
	usePrivateAuctionClaimForOrder: () => ({ data: undefined, isLoading: false }),
}))
mock.module('@platform/web/auctions/AuctionClaimDialog', () => ({ AuctionClaimDialog: () => null }))
mock.module('@platform/web/messaging/LiveChatPanel', () => ({ LiveChatPanel: () => null }))

// Imported after the mocks (a static import is hoisted past `mock.module`).
let useArenaLotRead: (typeof import('@platform/web/auctions/relay/ArenaAuctionLotHost'))['useArenaLotRead']
let FeaturedAuctionHost: (typeof import('@platform/web/auctions/relay/FeaturedAuctionHost'))['FeaturedAuctionHost']
beforeEach(async () => {
	;({ useArenaLotRead } = await import('@platform/web/auctions/relay/ArenaAuctionLotHost'))
	;({ FeaturedAuctionHost } = await import('@platform/web/auctions/relay/FeaturedAuctionHost'))
})

// ---------------------------------------------------------------------------
// A DOM for the effects to run in (pattern from `auctionSurfacesRead.live.test.tsx`).
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
}

/** `happy-dom` is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const HAPPY_DOM = 'happy-dom'
const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }
const win = new Window({ url: 'http://localhost/' })
const domGlobals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []
domGlobals.IS_REACT_ACT_ENVIRONMENT = true
for (const key of Object.getOwnPropertyNames(win)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, { value: Reflect.get(win, key), configurable: true, writable: true })
		installedGlobals.push(key)
	} catch {
		// A window property Bun already owns (timers, fetch, …) stays Bun's.
	}
}
const doc = domGlobals.document as Document

afterAll(() => {
	for (const key of installedGlobals) delete domGlobals[key]
	delete domGlobals.IS_REACT_ACT_ENVIRONMENT
})

// `react-dom/client` needs the DOM `happy-dom` installed above; a static import
// would be evaluated before it.
const { createRoot } = await import('react-dom/client')

let container: HTMLElement
let root: Root

/** A real pause: a live read's reopen is gated on wall time, not on a tick. */
function delay(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>()
	setTimeout(resolve, ms)
	return promise
}

/** Poll until `predicate` holds, with a bound so a hang is a failure. */
async function when(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
	const started = Date.now()
	while (!predicate()) {
		if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the read')
		await delay(20)
	}
}

beforeEach(() => {
	reads.length = 0
	hold = false
	release = null
	batch = []
	doc.body.innerHTML = ''
	container = doc.createElement('div')
	doc.body.appendChild(container)
	root = createRoot(container)
})

afterEach(() => {
	void act(() => root.unmount())
})

// ---------------------------------------------------------------------------

const SELLER = 'seller-alice'
const D = 'lot-1'
const NOW = 1_700_000_000

function card(over: Partial<ArenaAuctionCardModel> = {}): ArenaAuctionCardModel {
	return {
		coordinate: `1440:${SELLER}:${D}`,
		seller: SELLER,
		d: D,
		title: `Lot ${D}`,
		imageUrl: null,
		startingBid: 1000,
		topBidTotal: null,
		bidCount: 0,
		bidsWithoutAmount: 0,
		endsAt: NOW + 3600,
		endSource: 'create-derived',
		createDerivedEndsAt: NOW + 3600,
		committedEndHeight: null,
		committedEndOrdinal: null,
		phase: 'open',
		verdict: null,
		verdictCount: 0,
		validatorCount: 0,
		divergent: false,
		relayCount: 1,
		...over,
	}
}

/**
 * The featured lot's own events, decoded — a create and the chain's
 * create-admission for it, exactly as `projectArenaEvents` expects them (the
 * fixture shape `ArenaAuctionLotHost.test.tsx` builds). Without the admission the
 * lot is gated (`unaccepted`), so the full panel would not render the lot the
 * summary painted.
 */
function decodedFeaturedLot(): ArenaAuctionEvent[] {
	const create: NostrEventLike = {
		id: 'create-lot-1',
		pubkey: SELLER,
		created_at: NOW - 100,
		kind: ARENA_AUCTION_CREATE_KIND,
		tags: [['d', D]],
		content: JSON.stringify({
			auction_id: D,
			title: 'Featured lot',
			startPrice: 1000,
			minIncrement: 25,
			durationSec: 3600,
			mode: 'fixed',
		}),
	}
	return [create, makeCreateAdmitEvent(create)].map((event) => {
		const result = decodeArenaEvent(event, 'wss://relay.test')
		if (!result.ok) throw new Error(`fixture refused: ${result.refusal.reason}`)
		return result.event
	})
}

function ReadProbe({ init }: { init: ArenaLotReadInit }) {
	const read = useArenaLotRead(init)
	return createElement('span', { 'data-testid': 'state' }, read.status)
}

describe('useArenaLotRead enabled switch', () => {
	test('enabled: false dials nothing and stays at the empty loading state', async () => {
		await act(async () => {
			root.render(createElement(ReadProbe, { init: { d: null, seller: null, refreshKey: 0, enabled: false } }))
		})
		// Past the live cycle floor: a read that opened would have been seen.
		await act(async () => {
			await delay(1200)
		})
		expect(reads).toHaveLength(0)
		expect(container.textContent).toBe('loading')
	})

	test('enabled defaults to true: the whole-arena read is dialled with no lot filters', async () => {
		await act(async () => {
			root.render(createElement(ReadProbe, { init: { d: null, seller: null, refreshKey: 0 } }))
		})
		await act(async () => {
			await when(() => reads.length >= 1)
		})
		expect(reads[0]!.filters).toBeUndefined()
		expect(reads[0]!.followUpFilters).toBeUndefined()
	})

	test('a named lot is read with lot-scoped filters, not the whole arena', async () => {
		await act(async () => {
			root.render(createElement(ReadProbe, { init: { d: D, seller: SELLER, refreshKey: 0 } }))
		})
		await act(async () => {
			await when(() => reads.length >= 1)
		})
		expect(reads[0]!.filters).toEqual(arenaLotFilters(SELLER, D))
		// `followUpFilters` is a function of the events read so far; its shape is the
		// lot's (`arenaLotFollowUpFilters`), proven with an empty event list.
		const followUp = reads[0]!.followUpFilters as (events: readonly never[]) => unknown
		expect(typeof followUp).toBe('function')
		expect(followUp([])).toEqual(arenaLotFollowUpFilters(SELLER, D)([]))
	})
})

describe('FeaturedAuctionHost', () => {
	test('mounts its own lot-scoped read for the featured card', async () => {
		await act(async () => {
			root.render(createElement(FeaturedAuctionHost, { card: card(), now: NOW }))
		})
		await act(async () => {
			await when(() => reads.length >= 1)
		})
		expect(reads[0]!.filters).toEqual(arenaLotFilters(SELLER, D))
	})

	test('the read is scoped to the card it was handed, not a fixed lot', async () => {
		const other = card({ d: 'lot-2', seller: 'seller-bob', coordinate: '1440:seller-bob:lot-2' })
		await act(async () => {
			root.render(createElement(FeaturedAuctionHost, { card: other, now: NOW }))
		})
		await act(async () => {
			await when(() => reads.length >= 1)
		})
		expect(reads[0]!.filters).toEqual(arenaLotFilters('seller-bob', 'lot-2'))
	})

	/**
	 * The panel's whole point: it must not wait on its relay read. The index card
	 * it was handed paints at once — image, title, starting/top bid, countdown,
	 * seller — and the relay-scoped panel replaces it only once the read leaves
	 * `loading`.
	 */
	test('paints the index summary while the read is loading, then swaps in the full panel', async () => {
		// Park the read before its caught-up marker, so it is provably `loading`.
		hold = true
		const featured = card({ title: 'Featured lot', topBidTotal: 2500 })
		await act(async () => {
			root.render(createElement(FeaturedAuctionHost, { card: featured, now: NOW }))
		})
		// The read opened and parked before its marker: `release` exists, the read
		// has reported nothing, and the state is still its empty `loading` value.
		expect(release).not.toBeNull()

		// The summary is what painted — the grid's own card — and the full panel is
		// not on screen while the read is still loading.
		const summaryEl = container.querySelector('[data-slot="featured-auction-summary"]')
		expect(summaryEl).not.toBeNull()
		expect(container.querySelector('[data-slot="arena-lot"]')).toBeNull()
		const summary = summaryEl!.textContent ?? ''
		expect(summary).toContain('Featured lot')
		expect(summary).toContain(priceLine(featured))
		expect(summary).toContain('1h 00m')
		expect(summary).toContain('No image published')
		expect(summary).toContain(SELLER)

		// Settle the read with the lot's own events: the full panel replaces the
		// summary. The pause is what lets the collector's own `setState` flush
		// through `act` — a poll inside the callback would never observe a commit
		// `act` has not made yet.
		batch = decodedFeaturedLot()
		await act(async () => {
			release?.()
			await delay(50)
		})
		expect(container.querySelector('[data-slot="featured-auction-summary"]')).toBeNull()
		expect(container.querySelector('[data-slot="arena-lot"]')).not.toBeNull()
		expect(container.textContent).toContain('Featured lot')
	})
})
