/**
 * `ui/auction/arena/bid-panel.test.tsx` — the bid entry surface and the detail
 * view's bid slot, rendered to static markup.
 *
 * Asserted here: markup, the words each state says, and the slot contract. Not
 * asserted: pixels, focus behaviour, and anything that needs a browser — no
 * dev server is started for this slice.
 *
 * The panel is props-only, so every state below is a literal: a blocked reason,
 * a failed check, a submission phase. Nothing is stubbed because nothing here
 * touches a relay (`ui/AGENTS.md:120`).
 */
import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
	ArenaBidPanel,
	BidStepper,
	bidButtonLabel,
	bidFloorLabel,
	bidSubmissionStepper,
	isArenaBidSubmissionUnsuccessful,
	formatPrefill,
	isTerminalSubmission,
	submissionLine,
	type ArenaBidStepper,
} from './bid-panel'
import { CatalogueDetailView } from '@ui/auctions/catalogue/catalogue-detail-view'
import { ARENA_BID_ADVISORY, checkArenaBid, type ArenaBidCheck, type ArenaBidderState } from '@sdk/commerce/auctions/arena'
import type { ArenaAuctionDetailModel, ArenaBidSubmissionState } from '@sdk/commerce/auctions/arena'

const SELLER = 'seller-alice'
const BIDDER = 'bidder-bob'
const SIGNED_IN: ArenaBidderState = { pubkey: BIDDER, wallet: 'ready' }
const NOW = 2000

/** The chain's acceptance of the fixture lot: the fact the gate follows a lot on. */
const ACCEPTED = { accepted: true, acceptedHeight: 4210, admitEventId: 'admit-event-1' } as const

function detail(over: Partial<ArenaAuctionDetailModel> = {}): ArenaAuctionDetailModel {
	return {
		coordinate: `1440:${SELLER}:lot-1`,
		seller: SELLER,
		d: 'lot-1',
		title: 'A handmade mug',
		imageUrl: null,
		startingBid: 1000,
		topBidTotal: null,
		bidCount: 0,
		bidsWithoutAmount: 0,
		endsAt: 4600,
		endSource: 'create-derived',
		createDerivedEndsAt: 4600,
		committedEndHeight: null,
		committedEndOrdinal: null,
		phase: 'open',
		verdict: null,
		verdictCount: 0,
		validatorCount: 0,
		divergent: false,
		relayCount: 2,
		description: null,
		media: [],
		minIncrement: 100,
		minIncrementBps: 200,
		mode: 'fixed',
		windowSec: null,
		durationSec: 3600,
		sellerWallet: null,
		v4vSplit: null,
		versions: 1,
		rootEventId: 'root-event-1',
		canonicalEventId: 'root-event-1',
		rootCreatedAt: 1000,
		bids: [],
		positions: [],
		receipts: [],
		refundsByBidder: {},
		refundsByBid: {},
		settleReceipt: null,
		createRefusal: null,
		acceptance: ACCEPTED,
		bidRefusals: {},
		admissions: {},
		...over,
	}
}

function checkFor(model = detail(), raw = '1000', bidder = SIGNED_IN): ArenaBidCheck {
	return checkArenaBid({ model, status: 'settled', now: NOW, bidder, raw })
}

function panel(over: Partial<Parameters<typeof ArenaBidPanel>[0]> = {}): string {
	const model = over.model === undefined ? detail() : over.model
	const amountInput = over.amountInput ?? ''
	const prefill = over.prefill ?? '1000'
	return renderToStaticMarkup(
		createElement(ArenaBidPanel, {
			model,
			readStatus: 'settled',
			check: model === null ? null : checkFor(model, amountInput === '' ? prefill : amountInput),
			blockedReason: null,
			amountInput,
			prefill,
			dirty: true,
			onAmountChange: () => {},
			pending: false,
			submission: { phase: 'idle' },
			onSubmit: () => {},
			...over,
		}),
	)
}

// =========================================================================
// The entry surface
// =========================================================================

describe('ArenaBidPanel — the entry surface', () => {
	test('renders an amount input in sats, a button and the floor in words', () => {
		const html = panel()
		expect(html).toContain('data-slot="arena-bid-panel"')
		expect(html).toContain('id="arena-bid-amount"')
		expect(html).toContain('inputMode="numeric"')
		expect(html).toContain('>sats</span>')
		expect(html).toContain('Place bid')
		expect(html).toContain('Opening bid: at least 1,000 sats.')
	})

	test('the unit shown is sats — the unit stored', () => {
		const html = panel()
		expect(html).toContain('sats')
		expect(html.toLowerCase()).not.toContain('usd')
		expect(html.toLowerCase()).not.toContain('€')
	})

	test('the advisory is always present: a pre-check is not validity, and no funds move', () => {
		expect(panel()).toContain(ARENA_BID_ADVISORY)
	})

	test('an invalid amount disables the button and shows the reason as an alert', () => {
		const html = panel({ amountInput: '999' })
		expect(html).toContain('data-slot="arena-bid-invalid"')
		expect(html).toContain('role="alert"')
		expect(html).toContain('The lowest position this auction accepts is 1,000 sats.')
		expect(html).toContain('disabled')
	})

	test('a decimal is refused in words, not rounded silently', () => {
		const html = panel({ amountInput: '1000.5' })
		expect(html).toContain('whole satoshis')
	})

	test('while pending the button says so and is disabled', () => {
		const html = panel({ pending: true })
		expect(html).toContain('Submitting…')
		expect(html).toContain('disabled')
	})

	test('the floor for a raise is stated, from the chain’s own raise rule', () => {
		const model = detail({ bidCount: 1, topBidTotal: 1000 })
		expect(panel({ model, amountInput: '1100' })).toContain('Next bid: at least 1,020 sats.')
	})

	test('a bidder with a position is told that bids add to it', () => {
		const model = detail({ bidCount: 1, topBidTotal: 1000, positions: [{ bidder: BIDDER, total: 1000 }] })
		expect(panel({ model, amountInput: '100' })).toContain('Bids add to your position. Yours is 1,000 sats')
	})

	test('a position typed at or below what the bidder holds is refused in words, as a position', () => {
		const model = detail({ bidCount: 1, topBidTotal: 1000, positions: [{ bidder: BIDDER, total: 1000 }] })
		const html = panel({ model, amountInput: '1000' })
		expect(html).toContain('data-slot="arena-bid-invalid"')
		expect(html).toContain('Your bid must raise your position above the 1,000 sats you already hold.')
	})
})

// =========================================================================
// T7 — a moving submission owns the field
// =========================================================================

describe('ArenaBidPanel — a moving submission owns the field', () => {
	const owned = () => detail({ bidCount: 1, topBidTotal: 1000, positions: [{ bidder: BIDDER, total: 1000 }] })
	const presumed: ArenaBidSubmissionState = {
		phase: 'presumed',
		amount: 1000,
		eventId: 'ev-1',
		acceptedBy: ['wss://a'],
		totalRelays: 1,
	}

	test('isTerminalSubmission names only the phases in which the field may be edited', () => {
		for (const phase of ['idle', 'admitted', 'refused', 'unpublished', 'failed'] as const) {
			expect(isTerminalSubmission(phase)).toBe(true)
		}
		for (const phase of ['locking', 'publishing', 'presumed', 'seen', 'unconfirmed', 'not-accepted', 'infrastructure'] as const) {
			expect(isTerminalSubmission(phase)).toBe(false)
		}
	})

	test('while the bid is on the relays neither the floor nor a validation error is judged', () => {
		const html = panel({ model: owned(), amountInput: '1000', dirty: false, submission: presumed })
		expect(html).not.toContain('data-slot="arena-bid-invalid"')
		expect(html).not.toContain('at least 1,020 sats')
		// The input and the button are inert for the whole in-flight window, not
		// only until the relay ACK.
		expect(html).toContain('disabled')
	})

	test('the retained, already-submitted value is never judged against the post-bid floor', () => {
		const html = panel({ model: owned(), amountInput: '1000', dirty: false })
		expect(html).not.toContain('data-slot="arena-bid-invalid"')
		expect(html).not.toContain('Bids add to your position')
	})

	test('a genuinely dirty, too-low value still shows the floor message', () => {
		const html = panel({ model: owned(), amountInput: '1000', dirty: true })
		expect(html).toContain('data-slot="arena-bid-invalid"')
		expect(html).toContain('Bids add to your position. Yours is 1,000 sats')
		expect(html).toContain('Your bid must raise your position above the 1,000 sats you already hold.')
	})

	test('after admission the floor becomes the placeholder and the value is not retained', () => {
		const model = detail({ bidCount: 1, topBidTotal: 1000, positions: [{ bidder: BIDDER, total: 1000 }] })
		const html = panel({
			model,
			amountInput: '',
			prefill: '1020',
			dirty: true,
			submission: {
				phase: 'admitted',
				amount: 1000,
				eventId: 'ev-1',
				admission: { position: 1000, highBid: 'h', height: 3490, blockHash: 'ab' },
				acceptedBy: ['wss://a'],
				totalRelays: 1,
			},
		})
		expect(html).toContain('placeholder="1,020"')
		expect(html).toContain('value=""')
		expect(html).not.toContain('data-slot="arena-bid-invalid"')
		// Editing is possible again only now that the submission is terminal.
		expect(html).not.toContain('id="arena-bid-amount" disabled')
	})
})

// =========================================================================
// The honest blocking states
// =========================================================================

describe('ArenaBidPanel — no disabled button without a sentence', () => {
	const cases: { reason: NonNullable<Parameters<typeof ArenaBidPanel>[0]['blockedReason']>; label: string; copy: string }[] = [
		{ reason: 'ended', label: 'Bidding closed', copy: 'Bidding has closed' },
		{ reason: 'own-auction', label: 'Your auction', copy: 'This is your auction' },
		{ reason: 'no-wallet', label: 'Sign in to bid', copy: 'Sign in with a wallet to bid' },
		{ reason: 'wallet-unavailable', label: 'Wallet not ready', copy: 'wallet is not ready' },
		{ reason: 'end-unknown', label: 'No end time stated', copy: 'states no end time' },
		{ reason: 'concluded', label: 'Auction concluded', copy: 'A verdict has been published' },
		{ reason: 'auction-not-read', label: 'Auction not read', copy: 'could not be read' },
	]

	for (const { reason, label, copy } of cases) {
		test(`${reason}: the button says why and the panel explains it`, () => {
			const html = panel({ blockedReason: reason })
			expect(html).toContain(label)
			expect(html).toContain(copy)
			// The input is inert but still visible: the bidder can see the terms.
			expect(html).toContain('id="arena-bid-amount"')
		})
	}

	test('a not-yet-open auction is its own state', () => {
		expect(bidButtonLabel('not-started', checkFor(), false)).toBe('Not open yet')
	})

	test('the no-wallet case does not claim the wallet is broken', () => {
		expect(panel({ blockedReason: 'no-wallet' })).not.toContain('unlock')
		expect(panel({ blockedReason: 'wallet-unavailable' })).toContain('Unlock it')
	})
})

describe('ArenaBidPanel — an auction that was not read', () => {
	test('renders the reading state instead of an empty form', () => {
		const html = renderToStaticMarkup(
			createElement(ArenaBidPanel, {
				model: null,
				readStatus: 'loading',
				check: null,
				blockedReason: 'auction-not-read',
				amountInput: '',
				prefill: '',
				dirty: false,
				onAmountChange: () => {},
				pending: false,
				submission: { phase: 'idle' },
				onSubmit: () => {},
			}),
		)
		expect(html).toContain('Reading the auction’s terms from relays…')
		expect(html).toContain('could not be read')
	})
})

// =========================================================================
// After publishing: optimistic but honest
// =========================================================================

describe('submissionLine — what the bidder is told between click and relay', () => {
	test('publishing says nothing has been acknowledged yet', () => {
		const line = submissionLine({ phase: 'publishing', amount: 1200 })!
		expect(line.title).toContain('1,200 sats')
		expect(line.detail).toContain('Nothing has been acknowledged yet')
	})

	test('presumed names the ACK count and refuses to call it an admission', () => {
		const line = submissionLine({ phase: 'presumed', amount: 1000, eventId: 'ev-1', acceptedBy: ['wss://a'], totalRelays: 3 })!
		expect(line.title).toContain('Bid on the relays — 1 of 3 relays acknowledged it.')
		expect(line.detail).toContain('That is storage, not admission')
		expect(line.detail).toContain('keeps reading')
		expect(line.tone).toBe('neutral')
	})

	test('seen is storage, not admission — the chain has not admitted it yet', () => {
		const line = submissionLine({ phase: 'seen', amount: 1000, eventId: 'ev-1', acceptedBy: ['wss://a', 'wss://b'], totalRelays: 2 })!
		expect(line.title).toContain('Bid on the relays')
		expect(line.detail).toContain('That is storage, not admission')
		expect(line.detail).toContain('not read an admission fact naming this bid yet')
		expect(line.title).not.toContain('admitted')
	})

	test('unpublished is a failure that names the relays’ answer', () => {
		const line = submissionLine({
			phase: 'unpublished',
			amount: 1000,
			eventId: 'ev-1',
			reason: 'No relay accepted it — wss://a (blocked).',
		})!
		expect(line.title).toContain('not published')
		expect(line.detail).toContain('blocked')
		expect(line.tone).toBe('error')
	})

	test('failed is a failure, and nothing was published', () => {
		const line = submissionLine({ phase: 'failed', amount: 1000, reason: 'Your wallet did not sign the bid.' })!
		expect(line.detail).toContain('Nothing was published')
	})

	test('idle says nothing at all', () => {
		expect(submissionLine({ phase: 'idle' })).toBeNull()
	})

	test('not-accepted says the chain has not admitted the bid, names the locktime, and says no network', () => {
		const line = submissionLine({ phase: 'not-accepted', amount: 1000, eventId: 'ev-1', locktime: 1_794_999_999, reclaimable: true })!
		expect(line.title).toContain('The chain has not admitted this bid.')
		expect(line.detail).toContain('not a network problem')
		expect(line.detail).toContain('no admission fact (arena.bidadmit.v1) names this bid')
		expect(line.detail).toContain('will not invent one')
		expect(line.detail).toContain('2026-11-18T11:06:39.000Z')
		expect(line.detail).toContain('reclaim the locked sats')
		expect(line.tone).toBe('warning')
	})

	test('refused states the chain’s own reason, verbatim, and never a re-worded one', () => {
		const reason = 'locktime below the floor for this lot: 1794924019 is under 1794924021'
		const line = submissionLine({
			phase: 'refused',
			amount: 1000,
			eventId: 'ev-1',
			reason,
			locktime: 1_794_999_999,
			reclaimable: true,
		})!
		expect(line.title).toContain('The chain refused this bid.')
		expect(line.detail).toContain(reason)
		expect(line.detail).toContain('2026-11-18T11:06:39.000Z')
		expect(line.detail).toContain('reclaim the locked sats')
		expect(line.tone).toBe('error')
	})

	test('not-accepted with no locktime says so, and does not promise a reclaim', () => {
		const line = submissionLine({ phase: 'not-accepted', amount: 1000, eventId: 'ev-1', locktime: null, reclaimable: false })!
		expect(line.detail).toContain('locktime is not known')
		expect(line.detail).toContain('Do not bid the same amount again')
	})

	test('infrastructure blames the chain, not the bid, and states the window it watched', () => {
		const line = submissionLine({ phase: 'infrastructure', amount: 1000, eventId: 'ev-1', stalledForSec: 900 })!
		expect(line.title).toContain('The chain is not advancing.')
		expect(line.detail).toContain('read the chain’s committed state for 15 minutes')
		expect(line.detail).toContain('infrastructure problem, not a problem with your bid')
		expect(line.detail).toContain('nothing here says the bid was refused')
	})

	test('waiting for the chain is not a failure: it claims no admission and no infrastructure', () => {
		const line = submissionLine({
			phase: 'unconfirmed',
			amount: 1000,
			eventId: 'ev-1',
			acceptedBy: ['wss://a'],
			totalRelays: 2,
			watchingSince: 1_700_000_000,
		})!
		expect(line.title).toContain('Waiting for the chain to admit the bid')
		expect(line.detail).toContain('no admission fact is not a refusal')
		expect(line.detail).toContain('nothing here says the bid was refused')
		expect(line.detail).toContain('keeps reading')
		expect(line.detail).not.toContain('infrastructure problem')
		// Neutral: the app is still reading, so nothing is presented as a failure.
		expect(line.tone).toBe('neutral')
		expect(
			isArenaBidSubmissionUnsuccessful({
				phase: 'unconfirmed',
				amount: 1000,
				eventId: 'ev-1',
				acceptedBy: ['wss://a'],
				totalRelays: 2,
				watchingSince: 1,
			}),
		).toBe(false)
	})

	test('only unpublished and failed are unsuccessful — a recorded refusal is a fact, not a retry', () => {
		const states: ArenaBidSubmissionState[] = [
			{ phase: 'idle' },
			{ phase: 'publishing', amount: 1 },
			{ phase: 'presumed', amount: 1, eventId: 'e', acceptedBy: ['a'], totalRelays: 1 },
			{ phase: 'seen', amount: 1, eventId: 'e', acceptedBy: ['a'], totalRelays: 1 },
			{ phase: 'unconfirmed', amount: 1, eventId: 'e', acceptedBy: ['a'], totalRelays: 1, watchingSince: 1 },
			{ phase: 'not-accepted', amount: 1, eventId: 'e', locktime: null, reclaimable: false },
			{ phase: 'refused', amount: 1, eventId: 'e', reason: 'x', locktime: null, reclaimable: false },
			{ phase: 'infrastructure', amount: 1, eventId: 'e', stalledForSec: 900 },
			{ phase: 'unpublished', amount: 1, eventId: 'e', reason: 'x' },
			{ phase: 'failed', amount: 1, reason: 'x' },
		]
		// A published-but-not-committed bid, a bid the chain has not decided yet,
		// and a bid the chain recorded a refusal for are *recorded* facts, not
		// retryable failures: the escrow is locked until its locktime, so retrying
		// the same amount would lock a second one.
		expect(states.filter(isArenaBidSubmissionUnsuccessful).map((state) => state.phase)).toEqual(['unpublished', 'failed'])
	})

	test('the panel renders the submission block with its phase as a data attribute', () => {
		const html = panel({ submission: { phase: 'unpublished', amount: 1000, eventId: 'ev-1', reason: 'No relay accepted it.' } })
		expect(html).toContain('data-slot="arena-bid-submission"')
		expect(html).toContain('data-phase="unpublished"')
		expect(html).toContain('not published')
	})
})

describe('bidButtonLabel and bidFloorLabel', () => {
	test('the placeholder is the floor, formatted — the raw prefill stays digit-only', () => {
		expect(formatPrefill('1020')).toBe('1,020')
		expect(formatPrefill('1600000')).toBe('1,600,000')
		expect(formatPrefill('')).toBe('')
		expect(formatPrefill('abc')).toBe('')
	})

	test('a missing auction reads as reading terms, not as an enabled bid', () => {
		expect(bidButtonLabel(null, null, false)).toBe('Reading terms…')
	})

	test('an unstated starting bid is stated as unstated', () => {
		expect(bidFloorLabel(detail({ startingBid: null }), checkFor(detail({ startingBid: null })))).toBe(
			'This auction published no starting bid.',
		)
	})
})

// =========================================================================
// The detail view's slot
// =========================================================================

describe('CatalogueDetailView — the bid slot', () => {
	test('renders the host panel in its slot', () => {
		const html = renderToStaticMarkup(
			createElement(CatalogueDetailView, {
				model: detail(),
				status: 'settled',
				relayHealth: { answered: 2, total: 2 },
				now: 1400,
				bidPanel: createElement(ArenaBidPanel, {
					model: detail(),
					readStatus: 'settled',
					check: checkFor(),
					blockedReason: null,
					amountInput: '',
					prefill: '1000',
					dirty: true,
					onAmountChange: () => {},
					pending: false,
					submission: { phase: 'idle' },
					onSubmit: () => {},
				}),
			}),
		)
		expect(html).toContain('data-slot="arena-auction-detail-bid"')
		expect(html).toContain('data-testid="catalogue-bid-slot"')
		expect(html).toContain('data-slot="arena-bid-panel"')
		// The slot sits with the buy column, before the bid feed below it.
		const slotAt = html.indexOf('data-slot="arena-auction-detail-bid"')
		const feedAt = html.indexOf('Live bidding')
		expect(feedAt).toBeGreaterThan(-1)
		expect(slotAt).toBeLessThan(feedAt)
	})

	test('omitting the slot renders nothing in its place — no placeholder implying bidding exists', () => {
		const html = renderToStaticMarkup(
			createElement(CatalogueDetailView, { model: detail(), status: 'settled', relayHealth: { answered: 2, total: 2 }, now: 1400 }),
		)
		expect(html).not.toContain('arena-auction-detail-bid')
		expect(html).not.toContain('arena-bid-panel')
	})
})

// =========================================================================
// The submission stepper
// =========================================================================

describe('bidSubmissionStepper — each step advances on its own fact', () => {
	test('nothing submitted means no stepper at all', () => {
		expect(bidSubmissionStepper({ phase: 'idle' })).toBeNull()
	})

	test('while the escrow is being locked the lock step is active and nothing else has succeeded', () => {
		const stepper = bidSubmissionStepper({ phase: 'locking', amount: 1000 })!
		expect(stepper.steps.map((step) => [step.key, step.status])).toEqual([
			['lock', 'active'],
			['publish', 'pending'],
			['admit', 'pending'],
		])
		expect(stepper.active).toBe('lock')
		expect(stepper.complete).toBe(false)
	})

	test('a lock alone does not light the publish step; an ACK alone does not light the admission step', () => {
		const publishing = bidSubmissionStepper({ phase: 'publishing', amount: 1000 })!
		expect(publishing.steps.map((step) => [step.key, step.status])).toEqual([
			['lock', 'done'],
			['publish', 'active'],
			['admit', 'pending'],
		])
		expect(publishing.complete).toBe(false)

		// The relay ACK is a storage fact, not an admission fact.
		const presumed = bidSubmissionStepper({ phase: 'presumed', amount: 1000, eventId: 'ev-1', acceptedBy: ['wss://a'], totalRelays: 2 })!
		expect(presumed.steps.map((step) => [step.key, step.status])).toEqual([
			['lock', 'done'],
			['publish', 'done'],
			['admit', 'active'],
		])
		expect(presumed.active).toBe('admit')
		expect(presumed.complete).toBe(false)
	})

	test('it never says the bid is in without an admission fact — seen and unconfirmed keep the admission step active', () => {
		const seen: ArenaBidSubmissionState = { phase: 'seen', amount: 1000, eventId: 'ev-1', acceptedBy: ['wss://a'], totalRelays: 1 }
		const unconfirmed: ArenaBidSubmissionState = {
			phase: 'unconfirmed',
			amount: 1000,
			eventId: 'ev-1',
			acceptedBy: ['wss://a'],
			totalRelays: 1,
			watchingSince: 1_700_000_000,
		}
		for (const state of [seen, unconfirmed]) {
			const stepper = bidSubmissionStepper(state)!
			expect(stepper.complete).toBe(false)
			expect(stepper.steps.find((step) => step.key === 'admit')!.status).toBe('active')
			// And the sentence the panel shows states no admission.
			const line = submissionLine(state)!
			expect(line.title).not.toContain('admitted this bid')
			expect(line.tone).not.toBe('success')
		}
	})

	test('an admission fact completes the stepper, and the admission step states the chain’s position', () => {
		const stepper = bidSubmissionStepper({
			phase: 'admitted',
			amount: 1000,
			eventId: 'ev-1',
			acceptedBy: ['wss://a'],
			totalRelays: 1,
			admission: { position: 1105, highBid: 'high-1', height: 3490, blockHash: 'ab'.repeat(32) },
		})!
		expect(stepper.steps.map((step) => [step.key, step.status])).toEqual([
			['lock', 'done'],
			['publish', 'done'],
			['admit', 'done'],
		])
		expect(stepper.complete).toBe(true)
		expect(stepper.active).toBeNull()
		expect(stepper.steps[2].detail).toContain('height 3490')
		expect(stepper.steps[2].detail).toContain('1,105 sats')
	})

	test('a recorded refusal fails the admission step, in its own words', () => {
		const stepper = bidSubmissionStepper({
			phase: 'refused',
			amount: 1000,
			eventId: 'ev-1',
			reason: 'late',
			locktime: null,
			reclaimable: false,
		})!
		expect(stepper.steps.find((step) => step.key === 'admit')!.status).toBe('failed')
		expect(stepper.complete).toBe(false)
	})

	test('a zero-ACK publish keeps the publish step failed and states whether the lock happened', () => {
		const withoutLock = bidSubmissionStepper({ phase: 'unpublished', amount: 1000, eventId: null, reason: 'no relay' })!
		expect(withoutLock.steps.find((step) => step.key === 'lock')!.status).toBe('pending')
		expect(withoutLock.steps.find((step) => step.key === 'publish')!.status).toBe('failed')

		const withLock = bidSubmissionStepper({ phase: 'unpublished', amount: 1000, eventId: null, reason: 'no relay', escrowLocked: true })!
		expect(withLock.steps.find((step) => step.key === 'lock')!.status).toBe('done')
	})
})

describe('BidStepper — the rendered indicator', () => {
	test('the active step carries a spinning progress indicator and the others do not', () => {
		const stepper: ArenaBidStepper = bidSubmissionStepper({
			phase: 'presumed',
			amount: 1000,
			eventId: 'ev-1',
			acceptedBy: ['wss://a'],
			totalRelays: 2,
		})!
		const html = renderToStaticMarkup(createElement(BidStepper, { stepper }))
		expect(html).toContain('data-slot="arena-bid-stepper"')
		expect(html).toContain('data-active="admit"')
		expect(html).toContain('data-step="admit" data-status="active"')
		expect(html).toContain('animate-spin')
		expect(html).toContain('role="progressbar"')
		// The done lock step shows a tick, not a spinner.
		expect(html).toContain('data-step="lock" data-status="done"')
	})

	test('the panel renders the stepper for a submission and omits it when idle', () => {
		const withSteps = panel({ submission: { phase: 'publishing', amount: 1000 } })
		expect(withSteps).toContain('data-slot="arena-bid-stepper"')
		expect(withSteps).toContain('Relay publish')
		expect(withSteps).toContain('Validator confirmation')
		expect(withSteps).toContain('data-active="publish"')

		const idle = panel({ submission: { phase: 'idle' } })
		expect(idle).not.toContain('data-slot="arena-bid-stepper"')
	})

	test('the stepper’s admission step is never done in markup unless the state is admitted', () => {
		const html = panel({
			submission: { phase: 'seen', amount: 1000, eventId: 'ev-1', acceptedBy: ['wss://a'], totalRelays: 1 },
		})
		expect(html).toContain('data-step="admit" data-status="active"')
		expect(html).not.toContain('data-step="admit" data-status="done"')
		expect(html).not.toContain('data-complete="true"')
	})
})
