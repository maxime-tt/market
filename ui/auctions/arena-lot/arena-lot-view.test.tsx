import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ArenaAuctionDetailModel, ArenaBidAdmissionModel } from '@sdk/commerce/auctions/arena'
import {
	ARENA_RING_LENGTH,
	ArenaLotView,
	withOptimisticViewerLeg,
	arenaBidRows,
	arenaClock,
	arenaLadder,
	arenaRingOffset,
	type ArenaLotBidProps,
	type ArenaLotViewProps,
} from './arena-lot-view'

const alice = 'aa'.repeat(32)
const bob = 'bb'.repeat(32)

const model: ArenaAuctionDetailModel = {
	coordinate: '1440:ab:lot-42',
	seller: 'ab'.repeat(32),
	d: 'lot-42',
	title: 'A vintage chronograph',
	imageUrl: null,
	startingBid: 1_000,
	topBidTotal: 1_500,
	bidCount: 3,
	bidsWithoutAmount: 0,
	endsAt: 1_600,
	endSource: 'create-derived',
	createDerivedEndsAt: 1_600,
	committedEndHeight: null,
	committedEndOrdinal: null,
	phase: 'open',
	verdict: null,
	verdictCount: 0,
	validatorCount: 0,
	divergent: false,
	relayCount: 2,
	description: 'A described lot.',
	media: [],
	minIncrement: 100,
	minIncrementBps: 200,
	mode: 'antisnipe',
	windowSec: 60,
	durationSec: 600,
	sellerWallet: null,
	v4vSplit: null,
	versions: 1,
	rootEventId: 'r'.repeat(64),
	canonicalEventId: 'c'.repeat(64),
	rootCreatedAt: 1_000,
	bids: [
		{ eventId: 'b1', bidder: alice, createdAt: 1_200, amount: 1_000, relays: ['r1'] },
		{ eventId: 'b2', bidder: bob, createdAt: 1_250, amount: 1_100, relays: ['r1'] },
		{ eventId: 'b3', bidder: alice, createdAt: 1_300, amount: 500, relays: ['r1'] },
	],
	positions: [
		{ bidder: alice, total: 1_500 },
		{ bidder: bob, total: 1_100 },
	],
	receipts: [],
	refundsByBidder: { [bob]: 77 },
	refundsByBid: { b2: 77 },
	settleReceipt: null,
	createRefusal: null,
	acceptance: { accepted: true, acceptedHeight: 4210, admitEventId: 'admit-event-1' },
	bidRefusals: {},
	admissions: {},
}

function bid(over: Partial<ArenaLotBidProps> = {}): ArenaLotBidProps {
	return {
		viewer: bob,
		check: { allowed: true, reason: 'ok', amount: 500, minimum: 1_600, ownPosition: 1_100 },
		blockedReason: null,
		amountInput: '',
		prefill: '1600',
		dirty: true,
		onAmountChange: () => {},
		pending: false,
		submission: { phase: 'idle' },
		onSubmit: () => {},
		onSubmitAmount: () => {},
		...over,
	}
}

function bidRow(eventId: string, bidder: string, createdAt: number, amount: number) {
	return { eventId, bidder, createdAt, amount, relays: [] }
}

function admission(row: { eventId: string; bidder: string; amount: number }, position: number): ArenaBidAdmissionModel {
	return {
		bidId: row.eventId,
		bidder: row.bidder,
		amount: row.amount,
		position,
		highBid: row.eventId,
		height: 100,
		blockHash: 'beef',
		eventId: `admit-${row.eventId}`,
		validatorPubkey: alice,
	}
}

function render(over: Partial<ArenaLotViewProps> = {}): string {
	return renderToStaticMarkup(
		createElement(ArenaLotView, { model, status: 'settled', relayHealth: { answered: 2, total: 2 }, now: 1_400, bid: bid(), ...over }),
	)
}

describe('arena lot helpers', () => {
	test('clock formats like the demo', () => {
		expect(arenaClock(63)).toBe('1:03')
		expect(arenaClock(3_725)).toBe('1:02:05')
		expect(arenaClock(2 * 86_400 + 4 * 3600)).toBe('2d 04h')
		expect(arenaClock(-5)).toBe('0:00')
	})

	test('ring empties as the lot runs down', () => {
		expect(arenaRingOffset(600, 600)).toBe(0)
		expect(arenaRingOffset(0, 600)).toBeCloseTo(ARENA_RING_LENGTH)
		expect(arenaRingOffset(300, 600)).toBeCloseTo(ARENA_RING_LENGTH / 2)
	})

	test('ladder targets positions and publishes deltas', () => {
		const steps = arenaLadder({ minimum: 1_600, ownPosition: 1_100 }, 100)
		expect(steps.map((s) => s.target)).toEqual([1_600, 1_800, 2_100])
		expect(steps.map((s) => s.delta)).toEqual([500, 700, 1_000])
		expect(arenaLadder({ minimum: null, ownPosition: null }, 100)).toEqual([])
		// No steps when the bidder's own position is not known: the delta cannot
		// be computed, so the ladder does not measure from a guessed zero.
		expect(arenaLadder({ minimum: 1_600, ownPosition: null }, 100)).toEqual([])
	})

	test("the leader's step is a real raise, not the 1-sat self-raise clamp", () => {
		// The floor for the bidder already at the top is the top itself
		// (`bid-rules.ts`: "a bidder improving their OWN standing need only reach
		// the top"), so `max(1, minimum − own)` would publish exactly 1 sat: legal
		// under R2-A, and not a step. Every step raises the leader's own position.
		const steps = arenaLadder({ minimum: 532, ownPosition: 532 }, 10)
		expect(steps.map((s) => s.target)).toEqual([542, 552, 582])
		expect(steps.map((s) => s.delta)).toEqual([10, 20, 50])
		// …and none of them is the clamp.
		expect(steps.every((s) => s.delta >= 10)).toBe(true)
	})

	test('bid rows carry the value each bid made, biggest first', () => {
		const rows = arenaBidRows(model)
		expect(rows.map((r) => [r.eventId, r.value])).toEqual([
			['b2', 1_100],
			['b1', 1_000],
			['b3', 500],
		])
		// b2 has a refund receipt; with no admission facts the rest say so.
		expect(rows.map((r) => r.state)).toEqual(['refunded', 'unconfirmed', 'unconfirmed'])
	})

	test('a refunded leg still shows the position the chain admitted, and says refunded', () => {
		// A refund is a later fact: it names one leg and does not change the
		// position that leg carried when the chain admitted it.
		const first = bidRow('a1', alice, 1_200, 271)
		const rows = arenaBidRows({
			...model,
			bids: [first],
			admissions: { a1: admission(first, 271) },
			refundsByBid: { a1: 900 },
		})
		const a1 = rows.find((r) => r.eventId === 'a1')!
		expect(a1.value).toBe(271)
		expect(a1.state).toBe('refunded')
	})

	test('a leader self-raise accumulates the admitted position', () => {
		const first = bidRow('a1', alice, 1_200, 271)
		const raise = bidRow('a2', alice, 1_250, 50)
		const rows = arenaBidRows({
			...model,
			bids: [first, raise],
			admissions: { a1: admission(first, 271), a2: admission(raise, 321) },
		})
		expect(rows.find((r) => r.eventId === 'a1')!.value).toBe(271)
		expect(rows.find((r) => r.eventId === 'a2')!.value).toBe(321)
	})

	test('an unconfirmed pill waits for the read to end', () => {
		const ghost = bidRow('a2', bob, 1_250, 500)
		const pending = { ...model, bids: [ghost], admissions: {}, bidCount: 1 }
		// A loading read has no evidence yet: claiming `unconfirmed` would be the
		// false absence S1 removes.
		expect(render({ model: pending, status: 'loading' })).not.toContain('>pending<')
		expect(render({ model: pending, status: 'settled' })).toContain('>pending<')
	})

	test('a bidder with a refunded leg and a later live bid gets the pill on the refunded row only', () => {
		const dead = bidRow('a1', alice, 1_200, 1_000)
		const live = bidRow('a2', alice, 1_250, 200)
		const filled = {
			...model,
			bids: [dead, live],
			admissions: { a1: admission(dead, 1_000), a2: admission(live, 1_200) },
			refundsByBidder: { [alice]: 900 },
			refundsByBid: { a1: 900 },
			positions: [{ bidder: alice, total: 1_200 }],
			topBidTotal: 1_200,
			bidCount: 2,
		}
		const rows = arenaBidRows(filled)
		expect(rows.find((r) => r.eventId === 'a1')!.refunded).toBe(true)
		expect(rows.find((r) => r.eventId === 'a2')!.refunded).toBe(false)
		const html = render({ model: filled })
		expect(html.match(/title="refunded at height 900"/g)).toHaveLength(1)
	})

	test('an unadmitted bid says unconfirmed, shows its amount, and does not raise the admitted leader', () => {
		const seated = bidRow('a1', alice, 1_200, 1_000)
		const ghost = bidRow('a2', bob, 1_250, 500)
		const next = bidRow('a3', alice, 1_300, 200)
		const rows = arenaBidRows({
			...model,
			bids: [seated, ghost, next],
			admissions: { a1: admission(seated, 1_000), a3: admission(next, 1_200) },
		})
		const ghostRow = rows.find((r) => r.eventId === 'a2')!
		expect(ghostRow.state).toBe('unconfirmed')
		expect(ghostRow.value).toBe(500)
		// Alice's next admitted leg runs from her own 1,000, untouched by the ghost.
		expect(rows.find((r) => r.eventId === 'a3')!.value).toBe(1_200)
	})

	test('rows order by value descending, nulls last, newest first on a tie', () => {
		const low = bidRow('a1', alice, 1_200, 100)
		const high = bidRow('a2', bob, 1_250, 900)
		const taller = bidRow('a3', bob, 1_300, 50)
		const tie = bidRow('a5', alice, 1_400, 950)
		const unreadable = { ...bidRow('a4', alice, 1_350, 0), amount: null as number | null }
		const rows = arenaBidRows({
			...model,
			bids: [low, high, taller, unreadable, tie],
			admissions: { a1: admission(low, 100), a2: admission(high, 900), a3: admission(taller, 950), a5: admission(tie, 950) },
		})
		expect(rows.map((r) => r.eventId)).toEqual(['a5', 'a3', 'a2', 'a1', 'a4'])
	})

	test('a re-bid after being outbid is a fresh position, not prev + amount', () => {
		// The operator's shape: 271, outbid, then 283 — the re-bid is 283, not 554.
		const first = bidRow('a1', alice, 1_200, 271)
		const outbid = bidRow('a2', bob, 1_250, 300)
		const rebid = bidRow('a3', alice, 1_300, 283)
		const rows = arenaBidRows({
			...model,
			bids: [first, outbid, rebid],
			admissions: { a1: admission(first, 271), a2: admission(outbid, 300), a3: admission(rebid, 283) },
		})
		expect(rows.find((r) => r.eventId === 'a3')!.value).toBe(283)
	})
})

/** The base model with alice's two live legs admitted by the chain. */
const admitted = {
	...model,
	admissions: {
		b1: admission(model.bids[0] as { eventId: string; bidder: string; amount: number }, 1_000),
		b3: admission(model.bids[2] as { eventId: string; bidder: string; amount: number }, 1_500),
	},
}

describe('ArenaLotView — only chain-admitted bids hold the top (ADR-0063)', () => {
	test('an unadmitted bid is pending: no crown, no price, the bidder is told it waits', () => {
		const ghost = bidRow('g1', bob, 1_350, 2_000)
		const html = render({
			model: {
				...admitted,
				bids: [...admitted.bids, ghost],
				positions: [
					{ bidder: bob, total: 2_000 },
					{ bidder: alice, total: 1_500 },
				],
				bidCount: 4,
			},
		})
		expect(html).toContain('Current bid')
		expect(html).toContain('1,500')
		expect(html).not.toContain('You hold the top position.')
		expect(html).toContain('Your bid of 2,000 sats is waiting for the chain to confirm it.')
		expect(html).toContain('2,000 pending')
	})

	test('only pending bids: the starting bid stands and nobody holds the top', () => {
		const ghost = bidRow('g1', bob, 1_350, 1_200)
		const html = render({ model: { ...model, bids: [ghost], positions: [{ bidder: bob, total: 1_200 }], refundsByBid: {}, bidCount: 1 } })
		expect(html).toContain('Starting bid')
		expect(html).toContain('Bids are waiting for the chain to confirm them')
		expect(html).not.toContain('holds the top position')
	})

	test('an ended lot the viewer won says so', () => {
		const html = render({
			now: 2_000,
			model: { ...admitted, phase: 'ended', verdict: 'winner' },
			bid: bid({
				viewer: alice,
				blockedReason: 'ended',
				check: { allowed: false, reason: 'ended', amount: null, minimum: 1_600, ownPosition: 1_500 },
			}),
		})
		expect(html).toContain('You won this lot.')
		expect(html).toContain('won this lot')
	})

	test('an ended lot whose only bid was never admitted does not crown it', () => {
		const ghost = bidRow('g1', bob, 1_350, 1_307)
		const html = render({
			now: 2_000,
			model: {
				...model,
				phase: 'ended',
				verdict: 'reserve_not_met',
				bids: [ghost],
				positions: [{ bidder: bob, total: 1_307 }],
				refundsByBid: {},
				bidCount: 1,
			},
			bid: bid({ blockedReason: 'ended', check: { allowed: false, reason: 'ended', amount: null, minimum: 1_000, ownPosition: 0 } }),
		})
		expect(html).not.toContain('♛')
		expect(html).toContain('No bid was confirmed by the chain')
		expect(html).toContain('The chain did not confirm your bid before the lot closed.')
	})
})

describe('ArenaLotView', () => {
	test('renders the arena price, ring and ladder from the read', () => {
		const html = render({ model: admitted })
		expect(html).toContain('A vintage chronograph')
		expect(html).toContain('1,500')
		expect(html).toContain('Current bid')
		expect(html).toContain('3:20')
		expect(html).toContain('1,600')
		expect(html).toContain('refunded')
		expect(html).toContain('LIVE')
	})

	test('an ended lot hides the controls and says why', () => {
		const html = render({
			now: 2_000,
			model: { ...admitted, phase: 'ended' },
			bid: bid({ blockedReason: 'ended', check: { allowed: false, reason: 'ended', amount: null, minimum: 1_600, ownPosition: 1_100 } }),
		})
		expect(html).toContain('ENDED')
		expect(html).toContain('Bidding has closed for this auction.')
		expect(html).not.toContain('arena-lot-ladder')
		expect(html).toContain('Top bid at close')
	})

	test('a signed-out viewer keeps the controls, inert', () => {
		const html = render({
			bid: bid({
				viewer: null,
				blockedReason: 'no-wallet',
				check: { allowed: false, reason: 'no-wallet', amount: null, minimum: 1_600, ownPosition: null },
			}),
		})
		expect(html).toContain('arena-lot-ladder')
		expect(html).toContain('Sign in to bid')
	})

	test('with a sign-in handler, "Sign in to bid" is a live button, not a disabled one', () => {
		const signedOut = {
			viewer: null,
			blockedReason: 'no-wallet' as const,
			check: { allowed: false, reason: 'no-wallet' as const, amount: null, minimum: 1_600, ownPosition: null },
		}
		const inert = render({ bid: bid(signedOut) })
		const live = render({ bid: bid({ ...signedOut, onSignIn: () => {} }) })
		expect(inert).toMatch(/type="submit" disabled=""[^>]*data-testid="arena-lot-place"/)
		expect(live).toMatch(/<button class="arn-btn" type="button" data-testid="arena-lot-place">Sign in to bid/)
	})

	test('every ladder step shows the position it reaches and the delta that position publishes', () => {
		const html = render()
		// The floor is 1,600 for a bidder at 1,100, so Next reaches 1,600 — the
		// number the button shows and puts in the field — and publishes a 500 delta.
		expect(html).toContain('Next: reach position 1,600 sats, publishing 500 sats')
		expect(html).toContain('data-publishes="500"')
		expect(html).toContain('data-reaches="1600"')
		expect(html).toContain('→ adds 500 sats')
		// The position the bidder means to hold is the big number on the button.
		expect(html).toContain('<b>1,600</b>')
		expect(html).not.toContain('<b>500</b>')
	})

	test('the swipe shows the position it reaches and publishes that position’s delta', () => {
		const html = render()
		expect(html).toContain('Swipe to bid: reach position 1,600 sats, publishing 500 sats')
		expect(html).toContain('data-publishes="500"')
		expect(html).toContain('adds 500')
	})

	test('a position the read could not determine is said in words, never summed', () => {
		const html = render({
			model: { ...model, positions: [{ bidder: alice, total: null }], topBidTotal: null },
		})
		expect(html).toContain('position not known')
		expect(html).toContain('The top position is not known')
		expect(html).toContain('not stated')
	})

	test('a missing lot renders the read state, not a zero', () => {
		const html = render({ model: null, status: 'loading' })
		expect(html).toContain('arena-lot-state')
		expect(html).not.toContain('0 sats')
	})

	test('a lot the chain has not accepted shows the banner and no bid controller', () => {
		// The bid controller is handed in ready to render, as the host does; the view
		// must null it for an unaccepted lot, because nothing on it may move money.
		const html = render({
			model: {
				...model,
				phase: 'unaccepted',
				acceptance: { accepted: false, acceptedHeight: null, admitEventId: null },
			},
		})
		expect(html).toContain('data-testid="arena-lot-acceptance"')
		expect(html).toContain('data-accepted="false"')
		expect(html).toContain('no relay carried a create-admission fact')
		expect(html).not.toContain('arena-lot-ladder')
		expect(html).not.toContain('Sign in to bid')
		expect(html).toContain('data-phase="unaccepted"')
	})

	test('a lot the chain refused states the refusal verbatim and offers nothing that moves money', () => {
		// The refusal is the chain's own sentence, kept verbatim through the read
		// (`createRefusal` → `createRefusalLabel`): a refused listing says why, in
		// the chain's words, and offers no bid, no funding and no claim — the view
		// nulls the bid controller and the phase keeps it unaccepted.
		const html = render({
			model: {
				...model,
				phase: 'unaccepted',
				acceptance: { accepted: false, acceptedHeight: null, admitEventId: null },
				createRefusal: {
					reason: 'startPrice out of range (1..10000000)',
					height: 1749,
					refusalEventId: 'refusal-event-1',
				},
			},
		})
		expect(html).toContain('data-testid="arena-lot-acceptance"')
		expect(html).toContain('data-accepted="false"')
		expect(html).toContain('the chain refused this listing: startPrice out of range (1..10000000)')
		expect(html).toContain('data-phase="unaccepted"')
		expect(html).not.toContain('arena-lot-ladder')
		expect(html).not.toContain('Sign in to bid')
		// Not "not found", and never a re-worded reason.
		expect(html).not.toContain('no create-admission fact')
	})

	test('the floor is the placeholder, not a value the app typed in', () => {
		const html = render()
		expect(html).toContain('placeholder="1,600"')
		expect(html).toContain('value=""')
	})

	test('a moving submission keeps the field inert and withholds the floor and validation copy', () => {
		const modelWithOwn: typeof model = { ...model, bidCount: 1, topBidTotal: 1_500, positions: [{ bidder: bob, total: 1_500 }] }
		const html = render({
			model: modelWithOwn,
			bid: bid({
				amountInput: '1500',
				dirty: false,
				check: { allowed: false, reason: 'at-or-below-own-position', amount: null, minimum: 1_530, ownPosition: 1_500 },
				submission: { phase: 'presumed', amount: 500, eventId: 'ev-1', acceptedBy: ['wss://a'], totalRelays: 1 },
			}),
		})
		expect(html).not.toContain('arn-invalid')
		expect(html).not.toContain('class="arn-floor"')
		expect(html).toContain('disabled')
	})

	test('after admission the value is cleared so the post-bid floor becomes the placeholder', () => {
		const html = render({
			bid: bid({
				amountInput: '',
				prefill: '1632',
				dirty: true,
				submission: {
					phase: 'admitted',
					amount: 500,
					eventId: 'ev-1',
					admission: {
						position: 1_600,
						highBid: 'h',
						height: 3490,
						blockHash: 'ab'.repeat(32),
					},
					acceptedBy: ['wss://a'],
					totalRelays: 1,
				},
			}),
		})
		expect(html).toContain('placeholder="1,632"')
		expect(html).toContain('value=""')
		expect(html).not.toContain('arn-invalid')
	})

	test('a genuinely dirty, too-low value still shows the floor message', () => {
		const html = render({
			bid: bid({
				amountInput: '1500',
				dirty: true,
				check: { allowed: false, reason: 'below-minimum', amount: null, minimum: 1_600, ownPosition: 1_100 },
			}),
		})
		expect(html).toContain('arn-floor')
		expect(html).toContain('arn-invalid')
		expect(html).toContain('Bids add to your position. Yours is 1,100 sats')
	})

	test('the host-owned Lightning top-up dialog is rendered where the host puts it', () => {
		const html = render({ bid: bid({ depositModal: createElement('span', { 'data-testid': 'deposit-modal' }) }) })
		expect(html).toContain('data-testid="deposit-modal"')
	})

	test('no third-party hosts or Google in the view', () => {
		const html = render()
		expect(html).not.toMatch(/https?:\/\//)
	})
})

describe('arena lot gallery', () => {
	const photo = (n: number) => ({ type: 'image' as const, url: `https://img.example/${n}.jpg` })

	test('one photo shows the stage and no thumbnails', () => {
		const html = render({ model: { ...model, imageUrl: photo(1).url, media: [photo(1)] } })
		expect(html).toContain('src="/api/img?w=1280&amp;u=https%3A%2F%2Fimg.example%2F1.jpg"')
		expect(html).not.toContain('data-testid="arena-lot-thumbs"')
	})

	test('several items show clickable thumbnails under the stage, the first selected', () => {
		const media = [photo(1), photo(2), photo(3), { type: 'video' as const, url: 'https://img.example/v.mp4' }]
		const html = render({ model: { ...model, imageUrl: photo(1).url, media } })
		expect(html).toContain('data-testid="arena-lot-thumbs"')
		expect(html.match(/class="arn-thumb[ "]/g)).toHaveLength(4)
		expect(html).toContain('aria-pressed="true"')
		expect(html).toContain('Video 4 of 4')
		expect(html).toContain('1 / 4')
		expect(html.indexOf('arena-lot-stage')).toBeLessThan(html.indexOf('arena-lot-thumbs'))
	})

	test('a host that sends no media list still shows imageUrl', () => {
		const { media: _drop, ...rest } = { ...model, imageUrl: photo(9).url }
		const html = render({ model: rest as typeof model })
		expect(html).toContain('src="/api/img?w=1280&amp;u=https%3A%2F%2Fimg.example%2F9.jpg"')
	})
})

describe('withOptimisticViewerLeg (ADR-0066)', () => {
	const me = 'a'.repeat(64)
	const other = 'b'.repeat(64)
	const board = [{ bidder: other, total: 500, pending: 0 }]
	test('a locking bid shows as the viewer’s pending leg at once', () => {
		const out = withOptimisticViewerLeg(board, me, { phase: 'locking', amount: 600 }, new Set())
		expect(out).toContainEqual({ bidder: me, total: 0, pending: 600 })
	})
	test('adds to an existing position without ranking it', () => {
		const out = withOptimisticViewerLeg([{ bidder: me, total: 300, pending: 0 }], me, { phase: 'publishing', amount: 200 }, new Set())
		expect(out).toEqual([{ bidder: me, total: 300, pending: 200 }])
	})
	test('a presumed bid the read already holds is not counted twice', () => {
		const presumed = { phase: 'presumed' as const, amount: 200, eventId: 'e1', acceptedBy: [], totalRelays: 1 }
		expect(withOptimisticViewerLeg(board, me, presumed, new Set(['e1']))).toEqual(board)
	})
	test('idle, admitted or signed out leaves the board as read', () => {
		expect(withOptimisticViewerLeg(board, me, { phase: 'idle' }, new Set())).toEqual(board)
		expect(withOptimisticViewerLeg(board, null, { phase: 'locking', amount: 5 }, new Set())).toEqual(board)
	})
})
