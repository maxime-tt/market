/**
 * `ArenaAuctionLotHost.clock.test.tsx` — the two host-side facts the lot page must not freeze.
 *
 * 1. **The chain clock's age is re-derived from the page's own ticking clock.** The read
 *    (`auctionSurfacesRead.ts`) builds its `chainClock` with the wall clock it finished at, so a host
 *    that handed that model straight through would render "0 s ago" for as long as the page stayed
 *    open. The host re-derives it with the route's `now` on every render; this file pins that the
 *    label moves when `now` moves, from the **same** read.
 * 2. **The bid controller is keyed on the viewer.** The panel's state machine (phase, position, the
 *    escrow locktime it funded against) is per identity, so the host passes the viewer's pubkey as
 *    `resetKey`; without it a logout/login leaves the previous identity's phase on screen.
 *
 * The lot view is doubled to a probe that renders the two props this file is about — the real view
 * places the chain-clock words in its "Chain" tab, which a server render never opens. The bid
 * controller is doubled for the same reason `ArenaAuctionLotHost.test.tsx` doubles it: it drags in
 * the wallet, the signer and the escrow ports, none of which this file exercises.
 *
 * Pubkeys are short and non-hex on purpose (see `auctionSurfacesRead.test.ts:10-13`).
 */

import { beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { authStore } from '@platform/web/auth/authStore'
import { INITIAL_AUTH_STATE } from '@sdk/core/auth'
import type { NostrEventLike } from '@sdk/core'
import { ARENA_AUCTION_CREATE_KIND, ARENA_STATE_COMMITMENT_KIND } from '@sdk/commerce/auctions/constants'
import { makeCreateAdmitEvent } from '@sdk/commerce/auctions/arena/arenaCreateAdmitFixture'
import { arenaChainClock, decodeArenaEvent, projectArenaEvents } from '@sdk/commerce/auctions/arena'
import type { ArenaChainClockCommitment, ArenaChainClockModel, ArenaRelayCounts, ArenaSurfaceStatus } from '@sdk/commerce/auctions/arena'
import type { ArenaSurfacesReadState } from './auctionSurfacesRead'

const SELLER = 'seller-alice'
const VIEWER = 'viewer-one'

/** What the host handed the bid controller, per render. */
const bidCalls: Array<{ resetKey: string | number | undefined }> = []

mock.module('@platform/web/auctions/relay/AuctionBidHost', () => ({
	useAuctionBidController: (props: { resetKey?: string | number }) => {
		bidCalls.push({ resetKey: props.resetKey })
		return {
			viewer: null,
			check: null,
			blockedReason: 'no-wallet',
			amountInput: '',
			onAmountChange: () => {},
			pending: false,
			submission: { phase: 'idle' },
			onSubmit: () => {},
			onSubmitAmount: () => {},
		}
	},
}))

// The probe: the chain-clock words the host derived, and nothing else.
mock.module('@ui/auctions/arena-lot/arena-lot-view', () => ({
	ArenaLotView: (props: { chainClockLabel?: string | null }) =>
		createElement('span', { 'data-testid': 'lot-clock' }, props.chainClockLabel ?? ''),
}))

mock.module('@platform/web/profiles/profileQuery', () => ({
	useProfile: () => ({ data: undefined }),
	getNormalizedProfileDisplayName: () => '',
}))

mock.module('@platform/web/profiles/userCardHosts', () => ({
	UserCardHost: (props: { pubkey?: string }) => createElement('span', {}, props.pubkey ?? ''),
	AvatarHost: (props: { pubkey?: string }) => createElement('span', {}, props.pubkey ?? ''),
}))

// The fulfilment panel the host mounts beside the lot reads claim orders through queries that need
// a `QueryClientProvider`; this file has none.
mock.module('@platform/web/auctions/auctionsQuery', () => ({
	useAuctionClaimOrders: () => ({ data: [] as Array<{ pubkey: string }> }),
	usePrivateAuctionClaimForOrder: () => ({ data: undefined, isLoading: false }),
}))
mock.module('@platform/web/auctions/AuctionClaimDialog', () => ({ AuctionClaimDialog: () => null }))

// The chat element the host builds for the lot view pulls in the live-chat query module (and, through
// it, the auction queries) as it is imported; the probe never renders it, so it is doubled here for
// the same reason the existing host test doubles it.
mock.module('@platform/web/messaging/LiveChatPanel', () => ({ LiveChatPanel: () => null }))

// Imported after the mocks above: a static import is hoisted past `mock.module`, and this file
// exercises the host's own wiring, not the wallet or the lot view it assembles.
let ArenaAuctionLotHost: (typeof import('./ArenaAuctionLotHost'))['ArenaAuctionLotHost']
beforeAll(async () => {
	;({ ArenaAuctionLotHost } = await import('./ArenaAuctionLotHost'))
})

let idCounter = 0
function createEvent(): NostrEventLike {
	idCounter += 1
	return {
		id: `create-${idCounter}`,
		pubkey: SELLER,
		created_at: 1000,
		kind: ARENA_AUCTION_CREATE_KIND,
		tags: [['d', 'lot-1']],
		content: JSON.stringify({ auction_id: 'lot-1', title: 'Lot', startPrice: 1000, durationSec: 3600, mode: 'fixed' }),
	}
}

/** A kind-1447 commitment: what the chain clock's age is measured from. */
function commitmentEvent(over: { height?: number; time?: number } = {}): NostrEventLike {
	idCounter += 1
	const height = over.height ?? 10
	return {
		id: `commit-${idCounter}`,
		pubkey: 'validator-one',
		created_at: 1400,
		kind: ARENA_STATE_COMMITMENT_KIND,
		tags: [
			['height', String(height)],
			['hash', 'cafe'],
			['p', 'validator-one'],
		],
		content: JSON.stringify({ schema: 'arena.statecommit.v1', height, app_hash: 'cafe', time: over.time ?? 1_700_000_000 }),
	}
}

/** A settled read of one lot, with the chain clock the **read** built at `clockNow`. */
function readState(
	clockNow: number,
	over: {
		/** The reading the read's clock was threaded from — what the standstill window measures. */
		previousClock?: ArenaChainClockModel | null
		status?: ArenaSurfaceStatus
		relayHealth?: ArenaRelayCounts
	} = {},
): ArenaSurfacesReadState {
	const create = createEvent()
	const decoded = [create, makeCreateAdmitEvent(create), commitmentEvent({ height: 10, time: 1_700_000_000 })].map((event) => {
		const result = decodeArenaEvent(event, 'wss://relay.one')
		if (!result.ok) throw new Error(`fixture refused: ${result.refusal.reason} ${result.refusal.detail}`)
		return result.event
	})
	const snapshot = projectArenaEvents(decoded)
	return {
		snapshot,
		status: over.status ?? 'settled',
		relayHealth: over.relayHealth ?? { answered: 1, total: 1 },
		chainClock: arenaChainClock({
			stateCommitments: snapshot.stateCommitments,
			commitmentForks: snapshot.commitmentForks,
			now: clockNow,
			previous: over.previousClock ?? null,
		}),
	}
}

/** The chain clock of this file's one commitment, read at `now` with nothing before it. */
function chainClockAt(now: number): ArenaChainClockModel {
	return arenaChainClock({ stateCommitments: [decodedCommitment()], commitmentForks: [], now })
}

function decodedCommitment(): ArenaChainClockCommitment {
	const result = decodeArenaEvent(commitmentEvent({ height: 10, time: 1_700_000_000 }), 'wss://relay.one')
	if (!result.ok || result.event.type !== 'commitment') throw new Error('the commitment fixture must decode')
	return result.event.commitment
}

function render(read: ArenaSurfacesReadState, now: number): string {
	return renderToStaticMarkup(
		createElement(ArenaAuctionLotHost, {
			d: 'lot-1',
			seller: null,
			now,
			read,
			onPublished: () => {},
			onRefresh: () => {},
		}) as ReactNode,
	)
}

beforeEach(() => {
	authStore.setState(() => INITIAL_AUTH_STATE)
	bidCalls.length = 0
})

describe('ArenaAuctionLotHost — the chain clock label', () => {
	test('the age is re-derived from the page clock, not frozen at the read', () => {
		// The read finished at T: its own label would say "0 s ago" for ever.
		const read = readState(1_700_000_000)
		expect(render(read, 1_700_000_000)).toContain('Chain time as of height 10, 0 s ago')
		// 30 s of page clock later, the same read says 30 — the host re-derived it.
		expect(render(read, 1_700_000_030)).toContain('Chain time as of height 10, 30 s ago')
		// ...and again, so the label keeps ticking rather than moving once.
		expect(render(read, 1_700_000_045)).toContain('Chain time as of height 10, 45 s ago')
	})

	test('a read with no chain clock renders no clock words at all', () => {
		const markup = render({ ...readState(1_700_000_000), chainClock: null }, 1_700_000_030)
		expect(markup).toContain('data-testid="lot-clock"')
		expect(markup).not.toContain('Chain time as of height')
	})

	test('names a watched standstill, distinctly from a reading that merely aged', () => {
		// The read's own clock was threaded from a reading taken at T0, and the page
		// has now re-derived it 1000 s later with the same anchor: that is the app's
		// own window — it re-read the chain's committed state and it had not moved —
		// which is what may be stated as the chain not advancing. The age alone
		// (`stale`) says nothing about the chain.
		const first = chainClockAt(1_700_000_000)
		const markup = render(readState(1_700_001_000, { previousClock: first }), 1_700_001_000)
		expect(markup).toContain('Chain time as of height 10, 1000 s ago')
		expect(markup).toContain('stale')
		expect(markup).toContain('the chain has not advanced for 17 min')
	})

	test('a page that is still reading states the stale reading and nothing about the chain', () => {
		// The same clock, one relay still pending: the read is `incomplete`, so it
		// cannot vouch for what it has or has not seen. The anchored time is old and
		// said to be (`stale`); the chain is not blamed, because nothing was watched
		// to a conclusion.
		const first = chainClockAt(1_700_000_000)
		const stillReading = readState(1_700_001_000, { previousClock: first, status: 'incomplete', relayHealth: { answered: 1, total: 2 } })
		const markup = render(stillReading, 1_700_001_000)
		expect(markup).toContain('Chain time as of height 10, 1000 s ago')
		expect(markup).toContain('stale')
		expect(markup).not.toContain('has not advanced')
	})

	test('a settled reading with no window states no standstill, only the age', () => {
		// The first reading of a page: nothing has been watched yet, so the window is
		// zero and there is nothing to say about the chain.
		const markup = render(readState(1_700_001_000), 1_700_001_000)
		expect(markup).toContain('Chain time as of height 10, 1000 s ago')
		expect(markup).not.toContain('has not advanced')
	})
})

describe('ArenaAuctionLotHost — the bid controller reset key', () => {
	test('signed out, the controller is keyed "anon"', () => {
		render(readState(1_700_000_000), 1_700_000_000)
		expect(bidCalls.at(-1)?.resetKey).toBe('anon')
	})

	test('a viewer keys the controller on their pubkey, so a login/logout resets it', () => {
		authStore.setState(() => ({ ...INITIAL_AUTH_STATE, user: { pubkey: VIEWER }, isAuthenticated: true }))
		render(readState(1_700_000_000), 1_700_000_000)
		expect(bidCalls.at(-1)?.resetKey).toBe(VIEWER)
	})
})
