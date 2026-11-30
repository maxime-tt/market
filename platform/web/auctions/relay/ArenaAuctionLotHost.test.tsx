/**
 * `ArenaAuctionLotHost.test.tsx` — the `/auctions/<d>` detail experience.
 *
 * No network, no mint, no relay: every snapshot is a **real** projection
 * (`decodeArenaEvent` → `projectArenaEvents`) over fixture events, so what is
 * exercised is the chain the route runs — resolve the `d`, project the model,
 * compose the surfaces — with the socket and the identity/bid hosts doubled.
 *
 * The doubled modules are first-party platform seams the host injects as props
 * or reads through (`AuctionBidHost`, `UserCardHost`, the fulfilment claim
 * queries and the claim dialog); mocking them is what lets the real
 * `ui/auction/arena/*` surfaces render, so the term copy and the bid-slot
 * placement are asserted against the actual views, not against stubs. The
 * viewer is the app's own auth store, set per test.
 *
 * Pubkeys are short and non-hex on purpose: they are opaque strings here, and a
 * 64-hex literal in a test file is indistinguishable from a key to the
 * pre-commit scanner (`auctionSurfacesRead.test.ts:10-13`).
 */

import { beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { authStore } from '@platform/web/auth/authStore'
import { INITIAL_AUTH_STATE } from '@sdk/core/auth'
import type { NostrEventLike } from '@sdk/core'
import {
	ARENA_AUCTION_BID_KIND,
	ARENA_AUCTION_CREATE_KIND,
	ARENA_VERDICT_KIND,
	ARENA_VERDICT_SCHEMA,
} from '@sdk/commerce/auctions/constants'
import { makeCreateAdmitEvent } from '@sdk/commerce/auctions/arena/arenaCreateAdmitFixture'
import { decodeArenaEvent, projectArenaEvents, type ArenaAuctionSnapshot } from '@sdk/commerce/auctions/arena'
import type { ArenaSurfacesReadState } from './auctionSurfacesRead'
import type { ArenaSurfaceStatus } from '@sdk/commerce/auctions/arena'

// The bid panel drags in the wallet, the signer and the escrow ports; the test
// only needs to know it was wired and handed the resolved model.
// The stub records what the host handed it, and answers a signed-out viewer.
const bidCalls: Array<{ coordinate: string | null; readStatus: string }> = []
mock.module('@platform/web/auctions/relay/AuctionBidHost', () => ({
	useAuctionBidController: (props: { model: { coordinate: string } | null; readStatus: string }) => {
		bidCalls.push({ coordinate: props.model?.coordinate ?? null, readStatus: props.readStatus })
		return {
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
		}
	},
}))

mock.module('@platform/web/profiles/profileQuery', () => ({
	useProfile: () => ({ data: undefined }),
	getNormalizedProfileDisplayName: () => '',
}))

mock.module('@platform/web/profiles/userCardHosts', () => ({
	UserCardHost: (props: { pubkey?: string }) => createElement('span', { 'data-testid': 'user-card-stub' }, props.pubkey ?? ''),
	AvatarHost: (props: { pubkey?: string }) => createElement('span', { 'data-testid': 'avatar-stub' }, props.pubkey ?? ''),
}))

// The fulfilment panel (mounted by the host on this page) reads claim orders and
// the private delivery through queries that need a `QueryClientProvider`, and a
// winner's claim affordance opens the claim dialog; neither is what this file
// tests. Both are doubled here so the panel's own gates render without a
// provider. The viewer is the app's real auth store (`readContext.ts:37` already
// needs it), set per test — a signed-out store by default, so no signer and no
// session are touched.
mock.module('@platform/web/auctions/auctionsQuery', () => ({
	useAuctionClaimOrders: () => ({ data: [] as Array<{ pubkey: string }> }),
	usePrivateAuctionClaimForOrder: () => ({ data: undefined, isLoading: false }),
}))
mock.module('@platform/web/auctions/AuctionClaimDialog', () => ({ AuctionClaimDialog: () => null }))

// The lot's chat tab mounts the live-chat panel, which reads through React Query
// (`liveChatQuery.ts` has its own tests) and the app NDK. It is doubled here for
// the same reason the claim dialog is: this file tests the host's wiring, and
// this render has no provider.
mock.module('@platform/web/messaging/LiveChatPanel', () => ({ LiveChatPanel: () => null }))

// Imported after the mocks above (a static import is hoisted past `mock.module`).
let ArenaAuctionLotHost: (typeof import('./ArenaAuctionLotHost'))['ArenaAuctionLotHost']
let resolveArenaLot: (typeof import('@sdk/commerce/auctions/arena'))['resolveArenaLot']
let lotHref: (typeof import('@sdk/commerce/auctions/arena'))['lotHref']
beforeAll(async () => {
	;({ ArenaAuctionLotHost } = await import('./ArenaAuctionLotHost'))
	;({ resolveArenaLot, lotHref } = await import('@sdk/commerce/auctions/arena'))
})

const SELLER_A = 'seller-alice'
const SELLER_B = 'seller-bob'
const BIDDER = 'bidder-one'

let idCounter = 0
function nextId(prefix = 'evt'): string {
	idCounter += 1
	return `${prefix}-${idCounter}`
}

function createEvent(
	over: { id?: string; pubkey?: string; created_at?: number; d?: string } = {},
	content: Record<string, unknown> = {},
): NostrEventLike {
	const d = over.d ?? (content.auction_id as string) ?? 'lot-1'
	return {
		id: over.id ?? nextId('create'),
		pubkey: over.pubkey ?? SELLER_A,
		created_at: over.created_at ?? 1000,
		kind: ARENA_AUCTION_CREATE_KIND,
		tags: [['d', d]],
		content: JSON.stringify({
			auction_id: d,
			title: `Lot ${d}`,
			startPrice: 1000,
			minIncrement: 25,
			durationSec: 3600,
			mode: 'fixed',
			...content,
		}),
	}
}

function bidEvent(over: { auctionId?: string; amount?: unknown; pubkey?: string; created_at?: number } = {}): NostrEventLike {
	return {
		id: nextId('bid'),
		pubkey: over.pubkey ?? BIDDER,
		created_at: over.created_at ?? 1100,
		kind: ARENA_AUCTION_BID_KIND,
		tags: [],
		content: JSON.stringify({ auction_id: over.auctionId ?? 'lot-1', amount: over.amount ?? 100 }),
	}
}

function verdictEvent(
	over: { auctionId?: string; outcome?: string; height?: number; validator?: string; bidId?: string } = {},
): NostrEventLike {
	const auctionId = over.auctionId ?? 'lot-1'
	const height = over.height ?? 10
	const validator = over.validator ?? 'validator-one'
	return {
		id: nextId('verdict'),
		pubkey: validator,
		created_at: 1300,
		kind: ARENA_VERDICT_KIND,
		tags: [
			['auction', auctionId],
			['height', String(height)],
			['hash', 'beef'],
			['p', validator],
		],
		content: JSON.stringify({
			schema: ARENA_VERDICT_SCHEMA,
			auction_id: auctionId,
			outcome: over.outcome ?? 'winner',
			height,
			block_hash: 'beef',
			derived_from: 'committed_state',
			bid_id: over.bidId ?? 'bid-from-content',
		}),
	}
}

function snapshotOf(events: NostrEventLike[]): ArenaAuctionSnapshot {
	// The chain accepted every fixture create: append its admission, or the gate
	// would not follow the lot and the detail would render `unaccepted`.
	const admits = events.filter((event) => event.kind === ARENA_AUCTION_CREATE_KIND).map((create) => makeCreateAdmitEvent(create))
	const decoded = [...events, ...admits].map((event) => {
		const result = decodeArenaEvent(event, 'wss://relay.one')
		if (!result.ok) throw new Error(`fixture refused: ${result.refusal.reason} ${result.refusal.detail}`)
		return result.event
	})
	return projectArenaEvents(decoded)
}

function readState(events: NostrEventLike[], status: ArenaSurfaceStatus, relayHealth = { answered: 1, total: 1 }): ArenaSurfacesReadState {
	return { snapshot: snapshotOf(events), status, relayHealth, chainClock: null }
}

function render(read: ArenaSurfacesReadState, over: { d?: string; seller?: string | null; now?: number } = {}): string {
	return renderToStaticMarkup(
		createElement(ArenaAuctionLotHost, {
			d: over.d ?? 'lot-1',
			seller: over.seller ?? null,
			now: over.now ?? 2000,
			read,
			onPublished: (_eventId: string) => {},
			onRefresh: () => {},
		}) as ReactNode,
	)
}

// Every render starts signed out; a test that wants a viewer signs one in.
beforeEach(() => {
	authStore.setState(() => INITIAL_AUTH_STATE)
})

/** The viewer for one render: the app's real auth store, no signer involved. */
function signInAs(pubkey: string): void {
	authStore.setState(() => ({ ...INITIAL_AUTH_STATE, user: { pubkey }, isAuthenticated: true }))
}

// =========================================================================
// Resolving the d
// =========================================================================

describe('resolveArenaLot', () => {
	test('one seller for the d is found', () => {
		const snapshot = snapshotOf([createEvent()])
		const lookup = resolveArenaLot(snapshot, 'lot-1')
		expect(lookup.kind).toBe('found')
	})

	test('two sellers sharing a d is ambiguous, listing both, guessing neither', () => {
		const snapshot = snapshotOf([createEvent({ pubkey: SELLER_A }), createEvent({ pubkey: SELLER_B })])
		const lookup = resolveArenaLot(snapshot, 'lot-1')
		expect(lookup.kind).toBe('ambiguous')
		if (lookup.kind !== 'ambiguous') return
		expect(lookup.candidates.map((candidate) => candidate.seller)).toEqual([SELLER_A, SELLER_B])
	})

	test('the ?seller disambiguator picks the named seller', () => {
		const snapshot = snapshotOf([createEvent({ pubkey: SELLER_A }), createEvent({ pubkey: SELLER_B })])
		const lookup = resolveArenaLot(snapshot, 'lot-1', SELLER_B)
		expect(lookup.kind).toBe('found')
		if (lookup.kind !== 'found') return
		expect(lookup.view.seller).toBe(SELLER_B)
	})

	test('a seller that does not have the d is missing, not the other seller lot', () => {
		const snapshot = snapshotOf([createEvent({ pubkey: SELLER_A })])
		expect(resolveArenaLot(snapshot, 'lot-1', SELLER_B).kind).toBe('missing')
	})

	test('a d nobody published is missing, and so is an unknown d with a seller filter', () => {
		const snapshot = snapshotOf([createEvent()])
		expect(resolveArenaLot(snapshot, 'nope').kind).toBe('missing')
		expect(resolveArenaLot(snapshot, 'nope', SELLER_A).kind).toBe('missing')
	})

	test('lotHref carries the d and the seller so the candidate address is unambiguous', () => {
		expect(lotHref('lot 1/x', SELLER_A)).toBe(`/auctions/${encodeURIComponent('lot 1/x')}?seller=${SELLER_A}`)
	})
})

// =========================================================================
// Found — the arena surfaces render from the real model
// =========================================================================

describe('ArenaAuctionLotHost — a found lot', () => {
	test('renders the detail with the bid panel in its slot and the verdict panel', () => {
		bidCalls.length = 0
		const markup = render(readState([createEvent()], 'settled'))
		expect(markup).toContain('data-slot="arena-lot"')
		// The bid controller was handed the resolved model and the read's own status.
		expect(bidCalls.at(-1)).toEqual({ coordinate: '1440:seller-alice:lot-1', readStatus: 'settled' })
		expect(markup).toContain('Sign in to bid')
		expect(markup).toContain('data-slot="arena-verdict-panel"')
		// The seller identity is host-injected, not a raw key.
		expect(markup).toContain('data-testid="user-card-stub"')
	})

	test('the terms come from the real create fields', () => {
		const markup = render(
			readState(
				[
					createEvent(
						{},
						{ title: 'Hand-woven rug', description: 'A rug from Oaxaca.', minIncrement: 25, mode: 'antisnipe', windowSec: 60 },
					),
				],
				'settled',
			),
		)
		expect(markup).toContain('Hand-woven rug')
		expect(markup).toContain('A rug from Oaxaca.')
		expect(markup).toContain('Starting bid')
		expect(markup).toContain('1,000 sats')
		expect(markup).toContain('Minimum increment')
		expect(markup).toContain('25 sats')
		expect(markup).toContain('Anti-snipe')
	})

	test('an unstated term reads as "not stated", never as a zero', () => {
		const markup = render(readState([createEvent({}, { mode: undefined, minIncrement: undefined, durationSec: undefined })], 'settled'))
		expect(markup).toContain('not stated')
		expect(markup).not.toContain('>0 sats')
	})

	test('a read bid and its derived position are shown, never as the outcome', () => {
		const markup = render(readState([createEvent(), bidEvent({ amount: 100 })], 'settled'))
		expect(markup).toContain('Leaderboard')
		// No admission fact names the bid, so it is pending, never the top (ADR-0063).
		expect(markup).not.toContain('holds the top position')
		expect(markup).toContain('>pending<')
		expect(markup).toContain('>100<')
	})
})

// =========================================================================
// Not found — only ever from a settled read
// =========================================================================

describe('ArenaAuctionLotHost — an empty read', () => {
	test('settled says "no such auction" and renders no bid panel', () => {
		const markup = render(readState([], 'settled'))
		expect(markup).toContain('No such auction was read.')
		expect(markup).not.toContain('arena-lot-ladder')
		expect(markup).not.toContain('data-slot="arena-verdict-panel"')
	})

	test('loading says it is still reading, and never "no such auction"', () => {
		const markup = render(readState([], 'loading'))
		expect(markup).toContain('Reading this auction from relays')
		expect(markup).not.toContain('No such auction was read.')
	})

	test('incomplete says the read stopped early, and never "no such auction"', () => {
		const markup = render(readState([], 'incomplete'))
		expect(markup).toContain('The read stopped before every relay answered.')
		expect(markup).not.toContain('No such auction was read.')
	})

	test('no-relays says no relay answered, and never "no such auction"', () => {
		const markup = render(readState([], 'no-relays'))
		expect(markup).toContain('No relay answered')
		expect(markup).not.toContain('No such auction was read.')
	})

	test('error says it could not be read, and never "no such auction"', () => {
		const markup = render(readState([], 'error'))
		expect(markup).toContain('could not be read right now')
		expect(markup).not.toContain('No such auction was read.')
	})

	test('before the first result (no snapshot yet) it is a partial read, not a verdict', () => {
		const markup = render({ snapshot: null, status: 'loading', relayHealth: { answered: 0, total: 0 }, chainClock: null })
		expect(markup).toContain('Reading this auction from relays')
		expect(markup).not.toContain('No such auction was read.')
	})
})

// =========================================================================
// Ambiguous — named and listed, never guessed
// =========================================================================

describe('ArenaAuctionLotHost — an ambiguous d', () => {
	test('lists both sellers with disambiguating links and renders no lot', () => {
		const markup = render(readState([createEvent({ pubkey: SELLER_A }), createEvent({ pubkey: SELLER_B })], 'settled'))
		expect(markup).toContain('data-slot="arena-lot-ambiguous"')
		expect(markup).toContain('More than one auction has this id')
		expect(markup).toContain(`/auctions/lot-1?seller=${SELLER_A}`)
		expect(markup).toContain(`/auctions/lot-1?seller=${SELLER_B}`)
		// It refused: no lot was chosen, so no detail and no bid panel.
		expect(markup).not.toContain('data-slot="arena-lot"')
		expect(markup).not.toContain('arena-lot-ladder')
	})

	test('the ?seller param disambiguates to exactly one lot', () => {
		const markup = render(
			readState(
				[createEvent({ pubkey: SELLER_A }, { title: 'Alice lot' }), createEvent({ pubkey: SELLER_B }, { title: 'Bob lot' })],
				'settled',
			),
			{ seller: SELLER_B },
		)
		expect(markup).not.toContain('data-slot="arena-lot-ambiguous"')
		expect(markup).toContain('data-slot="arena-lot"')
		expect(markup).toContain('Bob lot')
		expect(markup).not.toContain('Alice lot')
	})
})

// =========================================================================
// Verdicts flow through the panel model
// =========================================================================

describe('ArenaAuctionLotHost — verdicts', () => {
	test('a published verdict appears in the panel with its anchoring data', () => {
		const markup = render(readState([createEvent(), verdictEvent({ outcome: 'winner' })], 'settled'))
		expect(markup).toContain('data-slot="arena-verdict-panel"')
		expect(markup).toContain('height 10')
		expect(markup).toContain('Quorum is not implemented')
	})

	test('two disagreeing verdicts are shown as a disagreement the panel refuses to resolve', () => {
		const markup = render(
			readState(
				[
					createEvent(),
					verdictEvent({ outcome: 'winner', validator: 'validator-one' }),
					verdictEvent({ outcome: 'cancelled', validator: 'validator-two' }),
				],
				'settled',
			),
		)
		expect(markup).toContain('data-slot="arena-verdict-disagreement"')
		expect(markup).toContain('does not pick one')
	})
})

// =========================================================================
// Fulfilment — the winner/seller panel mounts on the public lot page
// =========================================================================

describe('ArenaAuctionLotHost — fulfilment', () => {
	// A create, a bid, and the winner verdict that names it: the frame the
	// fulfilment panel reads its winner from. The verdict names the bid by id,
	// which is the only way a winner is nameable (`auctionFulfilment.ts:27-35`).
	function settledWin(amount: unknown): NostrEventLike[] {
		const bid = bidEvent({ amount, pubkey: BIDDER })
		return [createEvent(), bid, verdictEvent({ bidId: bid.id })]
	}

	test('the winner sees the fulfilment panel with the shipping-address affordance', () => {
		signInAs(BIDDER)
		const markup = render(readState(settledWin(100), 'settled'))
		// The public lot still renders; the panel is mounted beside it.
		expect(markup).toContain('data-slot="arena-lot"')
		expect(markup).toContain('data-slot="auction-fulfilment-winner"')
		expect(markup).toContain('Submit shipping address')
	})

	test('an anonymous viewer sees neither fulfilment panel', () => {
		const markup = render(readState(settledWin(100), 'settled'))
		expect(markup).not.toContain('data-slot="auction-fulfilment-winner"')
		expect(markup).not.toContain('data-slot="auction-fulfilment-seller"')
	})

	test('a bidder who is not the winner sees neither fulfilment panel', () => {
		signInAs('someone-else')
		const markup = render(readState(settledWin(100), 'settled'))
		expect(markup).not.toContain('data-slot="auction-fulfilment-winner"')
		expect(markup).not.toContain('data-slot="auction-fulfilment-seller"')
	})

	test('the seller sees the panel awaiting the winner, never the claim affordance', () => {
		signInAs(SELLER_A)
		const markup = render(readState(settledWin(100), 'settled'))
		expect(markup).toContain('data-slot="auction-fulfilment-seller"')
		expect(markup).toContain('Waiting for the winner to submit a shipping address.')
		expect(markup).not.toContain('Submit shipping address')
	})

	test('a winner whose position is not positive is told the amount is not read — never a spinner, never settled', () => {
		signInAs(BIDDER)
		const markup = render(readState(settledWin(0), 'settled'))
		expect(markup).toContain('data-slot="auction-fulfilment-winner"')
		expect(markup).toContain('The read holds no winning amount for your bid')
		expect(markup).toContain('this is not a statement that you did not win')
		expect(markup).not.toContain('Submit shipping address')
	})
})
