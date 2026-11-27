import { useState, type ReactNode } from 'react'
import type { ParsedValidatorVerdictEvent } from '@sdk/commerce/auctions/events'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import type { BidGroupStatus } from '@sdk/commerce/auctions/bidGroupStatus'
import type { AuctionFormData } from '@sdk/commerce/auctions/auctionForm'
import { AuctionCategoryTab, AuctionNameTab } from '@ui/auction/auction-editor-tabs'
import { AuctionFiltersView, AuctionListItemView, AuctionTopBidBox } from '@ui/auction/auction-list-views'
import { AuctionDisplayView } from '@ui/auction/auction-display-view'
import { AuctionShippingView } from '@ui/auction/auction-shipping-view'
import { AuctionTabView } from '@ui/auction/auction-tab-view'
import type { AuctionShippingOptionSummary } from '@ui/auction/model'
import { AuctionTimelinePreview } from '@ui/auction/auction-timeline-preview'
import { BidStatusBanner, BidStatusPill, getBidStatusCopy, type BidStatusDisplayInput } from '@ui/auction/bid-status-views'
import { AuctionShippingDetailRow, AuctionShippingOptionCard } from '@ui/auction/shipping-option-views'
import { AuctionVerdictView } from '@ui/auction/auction-verdict-view'
import { AuctionBidsView } from '@ui/auction/auction-bids-view'
import { AuctionBidProgressDialogView, type AuctionBidProgressDialogViewProps } from '@ui/auction/auction-bid-progress-view'
import {
	AuctionBidderView,
	AuctionConfirmBidDialogView,
	AuctionRulesDialogView,
	type AuctionBidderViewProps,
} from '@ui/auction/auction-bidder-views'
import { AuctionCardView } from '@ui/auction/auction-card-view'
import { AuctionTimelineChartView } from '@ui/auction/auction-timeline-chart-view'
import { AuctionActivityRow } from '@ui/auction/auction-overview-views'
import {
	AuctionDetailCard,
	AuctionPartyCard,
	AuctionSettlementBadge,
	AuctionStatusBadge,
	AuctionTechnicalRow,
} from '@ui/auction/auction-detail-views'
import { ArenaLotView, type ArenaLotBidProps } from '@ui/auctions/arena-lot/arena-lot-view'
import { CreateAcceptanceStepper, createAcceptanceStepper } from '@ui/auction/arena/create-stepper'
import { arenaRequiredRaise } from '@sdk/commerce/auctions/arena'
import type { ArenaAuctionDetailModel, ArenaCreateAcceptanceState } from '@sdk/commerce/auctions/arena'
import type { WidgetLibrary } from '../libraries'

/**
 * Auction detail presentations. Every entry is a literal-prop render so the
 * gallery and the Playwright spec show a deterministic state.
 *
 * The components are presentation-only: the host resolves status, settlement
 * state, pubkeys and copy values and passes them in, so the library needs no
 * query plumbing. `AuctionPartyCard` receives its identity cluster as a node
 * because resolving a pubkey to an avatar and display name is host work.
 */

/** Stand-in for the host's `<AvatarUser>` + `<ProfileName>` cluster. */
function SamplePartyIdentity() {
	return (
		<span className="flex items-center gap-2">
			<span className="flex h-7 w-7 items-center justify-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground">
				S
			</span>
			<span className="text-sm font-medium text-foreground">satoshi</span>
		</span>
	)
}

/** Inline SVG data URI so the list-item thumbnail renders without any network. */
const svgImage = (fill: string) =>
	`data:image/svg+xml,${encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="${fill}"/><circle cx="100" cy="100" r="55" fill="rgba(255,255,255,0.7)"/></svg>`,
	)}`

const AUCTION_THUMBNAIL = svgImage('#10b981')

/** Fixed offsets from load time; the labels stay stable for the length of a test run. */
const AUCTION_CREATED_AT = Math.floor(Date.now() / 1000) - 3 * 86_400
const TOP_BID_CREATED_AT = Math.floor(Date.now() / 1000) - 5 * 60

/** Full literal `BidStatusDisplayInput` so each demo only overrides its state. */
function bidInput(status: BidGroupStatus, overrides: Partial<BidStatusDisplayInput> = {}): BidStatusDisplayInput {
	return {
		status,
		reclaimableCount: 2,
		waitingForReclaim: false,
		hasTrackedTokens: true,
		latestLocktime: 1_760_000_000,
		reclaimCountdownLabel: 'Reclaim opens in 4m 10s',
		...overrides,
	}
}

/** Full dashboard list row: thumbnail, top-bid panel, countdown and fresh activity. */
function AuctionListItemDemo() {
	return (
		<div className="max-w-5xl">
			<AuctionListItemView
				title="Handmade mug auction"
				summary="One-of-a-kind stoneware mug"
				createdAt={AUCTION_CREATED_AT}
				thumbnailUrl={AUCTION_THUMBNAIL}
				status="Live"
				openAuctionAction={
					<button type="button" className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground">
						View auction
					</button>
				}
				topBidBox={
					<AuctionTopBidBox
						topBidSats={15000}
						topBidCreatedAt={TOP_BID_CREATED_AT}
						bidderName="satoshi"
						bidderIdentity={<SamplePartyIdentity />}
					/>
				}
				countdown={
					<span className="text-sm font-medium text-text-high" data-slot="demo-countdown">
						2d 4h left
					</span>
				}
				activity={{ bids: 4, newBids: 2, comments: 1, newComments: 0, liveChat: 0, newChat: 0 }}
				hasNewActivity
				onMarkActivitySeen={() => {}}
			/>
		</div>
	)
}

/** The app-settings featured-auction row: a static auction with a stubbed countdown slot. */
function AuctionDisplayViewDemo() {
	return (
		<div className="max-w-2xl">
			<AuctionDisplayView
				title="Handmade mug auction"
				summary="One-of-a-kind stoneware mug"
				imageUrl={AUCTION_THUMBNAIL}
				endAtLabel="1/1/2027, 12:00:00 PM"
				coordsIdentifier="handmade-mug"
				countdownSlot={
					<span className="text-sm font-medium text-text-high" data-slot="demo-countdown">
						2d 4h left
					</span>
				}
				onMoveUp={() => {}}
				onMoveDown={() => {}}
				onRemove={() => {}}
				canMoveUp
				canMoveDown
				isReordering={false}
				isRemoving={false}
			/>
		</div>
	)
}

/** The drained-down state: no thumbnail, no top bid, no countdown, nothing unseen. */
function AuctionListItemSeenDemo() {
	return (
		<div className="max-w-5xl">
			<AuctionListItemView
				title="Frosted vase auction"
				summary="Cut-glass vase, reserve met"
				createdAt={AUCTION_CREATED_AT}
				thumbnailUrl={null}
				status="Ended"
				topBidBox={<AuctionTopBidBox topBidSats={null} />}
				activity={{ bids: 3, newBids: 0, comments: 0, newComments: 0, liveChat: 2, newChat: 0 }}
				hasNewActivity={false}
				onMarkActivitySeen={() => {}}
			/>
		</div>
	)
}

/** A full literal `AuctionFormData` for the editor-tab demos (T6.3 S5a). */
const AUCTION_FORM_DATA: AuctionFormData = {
	auctionId: 'handmade-mug',
	title: 'Handmade mug',
	imageUrl: 'https://img.example/mug.png',
	media: [],
	imageUrl: 'https://img.example/mug.png',
	category: 'Collectibles',
	name: 'Studio Nord',
	startPrice: '1000',
	minIncrement: '50',
	mode: 'fixed',
	windowSec: '',
	durationSec: 86_400,
	v4vSplit: [{ role: 'validator', recipientPubkey: 'a'.repeat(64), allocationBps: '100' }],
}

/** The flattened option shape the host hands the shipping view. */
const SHIPPING_OPTION: AuctionShippingOptionSummary = {
	id: '30406:me:std',
	name: 'Standard Post',
	price: '10',
	currency: 'USD',
	service: 'standard',
	carrier: 'DHL',
}

/** Host stand-in for `AvatarHost`: the book shows a plain deterministic chip. */
function SampleVerdictAvatar({ pubkey }: { pubkey: string }) {
	return (
		<span
			data-slot="verdict-avatar"
			data-pubkey={pubkey}
			className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-secondary text-[10px] font-semibold text-secondary-foreground"
		>
			{pubkey.slice(0, 1).toUpperCase()}
		</span>
	)
}

const VERDICT_VALIDATOR_PUBKEY = 'a'.repeat(64)
const VERDICT_BIDDER_PUBKEY = 'b'.repeat(64)
const VERDICT_OTHER_BIDDER_PUBKEY = 'c'.repeat(64)
const VERDICT_OBSERVED_AT = 1_760_000_000

/** One literal kind-30440 verdict row; overrides carry the per-claim differences. */
function verdictFixture(
	id: string,
	claim: ParsedValidatorVerdictEvent['claim'],
	overrides: Partial<ParsedValidatorVerdictEvent> = {},
): ParsedValidatorVerdictEvent {
	return {
		rawEvent: { id, pubkey: VERDICT_VALIDATOR_PUBKEY, kind: 30440, created_at: VERDICT_OBSERVED_AT, content: '', tags: [] },
		id,
		validatorPubkey: VERDICT_VALIDATOR_PUBKEY,
		createdAt: VERDICT_OBSERVED_AT,
		dTag: `${VERDICT_BIDDER_PUBKEY}:root-event:bid-event`,
		bidderPubkey: VERDICT_BIDDER_PUBKEY,
		auctionRootEventId: 'root-event',
		auctionCoordinate: '30402:root-event:handmade-mug',
		bidEventId: 'bid-event',
		claim,
		observedAt: VERDICT_OBSERVED_AT,
		...overrides,
	}
}

/** Every claim tone the panel maps: settled, valid, fraudulent and griefed. */
function AuctionVerdictViewDemo() {
	return (
		<div className="max-w-md">
			<AuctionVerdictView
				verdicts={[
					verdictFixture('v-settled', 'settled_promptly', { nut7State: 'spent' }),
					verdictFixture('v-valid', 'valid_bid_placed', { nut7State: 'unspent' }),
					verdictFixture('v-fraud', 'fraudulent_bid', { bidderPubkey: VERDICT_OTHER_BIDDER_PUBKEY, reason: 'proof_double_spent' }),
					verdictFixture('v-griefed', 'griefed', { bidderPubkey: VERDICT_OTHER_BIDDER_PUBKEY, reason: 'no_release' }),
				]}
				renderAvatar={(pubkey) => <SampleVerdictAvatar pubkey={pubkey} />}
			/>
		</div>
	)
}

/** Host stand-in for `UserCardHost` in the bids list: a plain deterministic node. */
function SampleBidderCard({ pubkey }: { pubkey: string }) {
	return (
		<span data-slot="bidder-card" data-pubkey={pubkey} className="inline-flex items-center gap-2 text-sm text-text-high">
			<span className="flex h-7 w-7 items-center justify-center rounded-full bg-fill-accent text-xs font-semibold text-on-fill-accent">
				{pubkey.slice(0, 1).toUpperCase()}
			</span>
			{pubkey.slice(0, 8)}
		</span>
	)
}

/** Host stand-in for the progress dialog's validator avatar row: a plain deterministic node. */
function SampleValidatorAvatar({ pubkey }: { pubkey: string }) {
	return (
		<span
			data-slot="validator-avatar"
			className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-fill-accent text-[10px] font-semibold text-on-fill-accent"
		>
			{pubkey.slice(0, 1).toUpperCase()}
		</span>
	)
}

const PROGRESS_VALIDATOR_PUBKEYS = ['f'.repeat(64)]

/**
 * The bid progress dialog behind a trigger, with literal verdict booleans, so
 * the spec opens one lifecycle state at a time and asserts the stage mapping,
 * the verdict-bound copy and the #1235 retry gating.
 */
function AuctionBidProgressDialogViewDemo({
	trigger,
	lifecycleState,
	hasPositiveVerdict = false,
	hasNegativeVerdict = false,
	hasNeutralVerdict = false,
	representativeVerdictClaim,
	bidAmount,
	refundLocktime,
	onRetryPublish,
	lockOutcomeUncertain,
}: {
	trigger: string
	lifecycleState: AuctionBidProgressDialogViewProps['lifecycleState']
} & Partial<Omit<AuctionBidProgressDialogViewProps, 'lifecycleState'>>) {
	return (
		<ModalTrigger label={trigger}>
			{(open, setOpen) => (
				<AuctionBidProgressDialogView
					open={open}
					onClose={() => setOpen(false)}
					lifecycleState={lifecycleState}
					hasPositiveVerdict={hasPositiveVerdict}
					hasNegativeVerdict={hasNegativeVerdict}
					hasNeutralVerdict={hasNeutralVerdict}
					representativeVerdictClaim={representativeVerdictClaim}
					validatorPubkeys={PROGRESS_VALIDATOR_PUBKEYS}
					renderValidatorAvatar={(pubkey) => <SampleValidatorAvatar pubkey={pubkey} />}
					bidAmount={bidAmount}
					refundLocktime={refundLocktime}
					onRetryPublish={onRetryPublish}
					lockOutcomeUncertain={lockOutcomeUncertain}
				/>
			)}
		</ModalTrigger>
	)
}

/**
 * Trigger-driven dialog mount: a mounted-open Radix dialog hides the rest of the
 * catalogue from the accessibility tree and blocks pointer events, so every dialog
 * entry renders CLOSED behind its own trigger button and the spec opens/closes
 * one dialog at a time (the wallet-library discipline, C2/J-b).
 */
function ModalTrigger({ label, children }: { label: string; children: (open: boolean, setOpen: (open: boolean) => void) => ReactNode }) {
	const [open, setOpen] = useState(false)
	return (
		<div className="min-h-20 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
			<button type="button" className="rounded-md border px-3 py-1.5 text-sm" onClick={() => setOpen(true)}>
				{label}
			</button>
			{children(open, setOpen)}
		</div>
	)
}

/** Host stand-in for the router link the card host injects (`Link to={`/auctions/${id}`}`). */
const sampleCardRenderLink = (children: ReactNode, className?: string) => (
	<a href="#auction" className={className} data-slot="card-link">
		{children}
	</a>
)

/** Host stand-in for the confirm dialog's seller card (`UserCardHost`). */
function SampleSellerCard() {
	return (
		<span data-slot="seller-card" className="inline-flex items-center gap-2 text-sm text-text-high">
			<span className="flex h-8 w-8 items-center justify-center rounded-full bg-fill-accent text-xs font-semibold text-on-fill-accent">
				S
			</span>
			<span>satoshi</span>
		</span>
	)
}

const BIDDER_MINT_OPTIONS: AuctionBidderViewProps['availableMints'] = [
	{ mintUrl: 'https://mint.example', hostname: 'mint.example', balance: 12_000, hasSufficientBalance: true },
	{ mintUrl: 'https://mint.two.example', hostname: 'mint.two.example', balance: 40_000, hasSufficientBalance: true },
]

const bidderPanelProps = (overrides: Partial<AuctionBidderViewProps>): AuctionBidderViewProps => ({
	compact: false,
	ended: false,
	notStarted: false,
	isOwnAuction: false,
	hasSignedInBidder: true,
	inCurveWindow: false,
	curveShape: 'none',
	curvePeakMultiplier: 2,
	minBid: 10_000,
	bidStep: 1_000,
	showMintSelector: true,
	availableMints: BIDDER_MINT_OPTIONS,
	selectedMint: 'https://mint.example',
	onSelectMint: () => {},
	isDisabledInput: false,
	isDisabledBid: false,
	bidAmountInput: '10000',
	onBidAmountChange: () => {},
	onBidAmountPaste: () => {},
	buttonText: 'Place Bid',
	onSubmitBid: () => {},
	onOpenRules: () => {},
	...overrides,
})

const BIDS_VIEW_TOP_PUBKEY = 'd'.repeat(64)
const BIDS_VIEW_OTHER_PUBKEY = 'e'.repeat(64)
const BIDS_VIEW_CREATED_AT = 1_760_000_000

/** One literal bid event; overrides carry the per-bid amount/mint/timestamp. */
function auctionBidFixture(overrides: Partial<NostrEventLike>): NostrEventLike {
	return {
		id: 'bid-top',
		pubkey: BIDS_VIEW_TOP_PUBKEY,
		kind: 1024,
		created_at: BIDS_VIEW_CREATED_AT,
		content: '',
		tags: [
			['amount', '15000'],
			['mint', 'https://mint.example.com'],
		],
		...overrides,
	}
}

/** S5a: the bid list with a top bid and one latest bid, each behind its
 * collapsed technical accordion. */
function AuctionBidsViewDemo() {
	return (
		<div className="max-w-md">
			<AuctionBidsView
				bids={[
					auctionBidFixture({}),
					auctionBidFixture({
						id: 'bid-other',
						pubkey: BIDS_VIEW_OTHER_PUBKEY,
						created_at: BIDS_VIEW_CREATED_AT - 60,
						tags: [
							['amount', '12000'],
							['mint', 'https://mint.two'],
						],
					}),
				]}
				renderUserCard={(pubkey) => <SampleBidderCard pubkey={pubkey} />}
			/>
		</div>
	)
}

const TIMELINE_AUCTION_START = 1_760_000_000
const TIMELINE_AUCTION_END = TIMELINE_AUCTION_START + 86_400
const TIMELINE_AUCTION_MAX_END = TIMELINE_AUCTION_END + 1_800

/** Fixed-timestamp auction + bid set so the timeline chart is stable. */
const TIMELINE_AUCTION: NostrEventLike = {
	id: 'auction-timeline',
	pubkey: BIDS_VIEW_TOP_PUBKEY,
	kind: 30408,
	created_at: TIMELINE_AUCTION_START - 3_600,
	content: '',
	tags: [
		['start_at', String(TIMELINE_AUCTION_START)],
		['end_at', String(TIMELINE_AUCTION_END)],
		['max_end_at', String(TIMELINE_AUCTION_MAX_END)],
		['settlement_grace', '3600'],
		['starting_bid', '10000'],
		['reserve', '20000'],
	],
}

const TIMELINE_BIDS: NostrEventLike[] = [
	auctionBidFixture({
		id: 'timeline-1',
		pubkey: BIDS_VIEW_TOP_PUBKEY,
		created_at: TIMELINE_AUCTION_START + 3_600,
		tags: [['amount', '12000']],
	}),
	auctionBidFixture({
		id: 'timeline-2',
		pubkey: BIDS_VIEW_OTHER_PUBKEY,
		created_at: TIMELINE_AUCTION_START + 7_200,
		tags: [['amount', '18000']],
	}),
	auctionBidFixture({ id: 'timeline-3', pubkey: 'f'.repeat(64), created_at: TIMELINE_AUCTION_START + 10_800, tags: [['amount', '22000']] }),
]

/** S5b: the bid timeline chart — lollipop bids over time with the reserve and
 * settlement reference lines and a plain host-injected identity slot. */
function AuctionTimelineChartViewDemo() {
	return (
		<div className="max-w-2xl">
			<AuctionTimelineChartView
				bids={TIMELINE_BIDS}
				auction={TIMELINE_AUCTION}
				renderUserCard={(pubkey) => <SampleBidderCard pubkey={pubkey} />}
			/>
		</div>
	)
}

/** The mechanics tab with local form state, so the spec can switch the closing rule. */
function AuctionTabViewDemo() {
	const [formData, setFormData] = useState<AuctionFormData>(AUCTION_FORM_DATA)
	return (
		<div className="max-w-md">
			<AuctionTabView formData={formData} setFormData={setFormData} validationMessages={{}} />
		</div>
	)
}

// ---------------------------------------------------------------------------
// Arena lot page fixtures: a lot mid-auction with three bidders.
// ---------------------------------------------------------------------------
const ARENA_NOW = 1_800_000_000
const arenaKey = (c: string) => c.repeat(64)
const arenaLotImage = `data:image/svg+xml,${encodeURIComponent(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500"><defs><radialGradient id="g" cx="50%" cy="40%" r="70%"><stop offset="0" stop-color="#ff3eb5"/><stop offset=".55" stop-color="#3a1030"/><stop offset="1" stop-color="#0e0d0e"/></radialGradient></defs><rect width="400" height="500" fill="url(#g)"/><circle cx="200" cy="220" r="96" fill="none" stroke="#f7931a" stroke-width="14"/><path d="M188 160h30c22 0 34 12 34 28 0 12-7 20-17 24 13 3 22 13 22 27 0 20-15 33-40 33h-29z" fill="#f7931a"/></svg>',
)}`
const arenaLotModel: ArenaAuctionDetailModel = {
	coordinate: `1440:${arenaKey('ab')}:hodl-print-07`,
	seller: arenaKey('ab'),
	d: 'hodl-print-07',
	title: 'Signed HODL print, 1 of 21',
	imageUrl: arenaLotImage,
	media: [{ type: 'image', url: arenaLotImage }],
	startingBid: 5_000,
	topBidTotal: 21_000,
	bidCount: 5,
	bidsWithoutAmount: 0,
	endsAt: ARENA_NOW + 47,
	phase: 'open',
	verdict: null,
	verdictCount: 0,
	validatorCount: 4,
	divergent: false,
	relayCount: 3,
	description:
		'A risograph print on cotton paper, signed and numbered.\n\nShips in a tube from Cornwall. Paid in sats through Cashu ecash escrow.',
	minIncrement: 1_000,
	minIncrementBps: 200,
	mode: 'antisnipe',
	windowSec: 60,
	durationSec: 600,
	sellerWallet: null,
	v4vSplit: null,
	versions: 1,
	rootEventId: 'r'.repeat(64),
	canonicalEventId: 'c'.repeat(64),
	rootCreatedAt: ARENA_NOW - 553,
	bids: [
		{ eventId: 'b1', bidder: arenaKey('c1'), createdAt: ARENA_NOW - 400, amount: 5_000, relays: ['r1'] },
		{ eventId: 'b2', bidder: arenaKey('d2'), createdAt: ARENA_NOW - 300, amount: 8_000, relays: ['r1'] },
		{ eventId: 'b3', bidder: arenaKey('e3'), createdAt: ARENA_NOW - 200, amount: 12_000, relays: ['r1'] },
		{ eventId: 'b4', bidder: arenaKey('c1'), createdAt: ARENA_NOW - 90, amount: 10_000, relays: ['r1'] },
		{ eventId: 'b5', bidder: arenaKey('d2'), createdAt: ARENA_NOW - 12, amount: 13_000, relays: ['r1'] },
	],
	positions: [
		{ bidder: arenaKey('c1'), total: 15_000 },
		{ bidder: arenaKey('d2'), total: 21_000 },
		{ bidder: arenaKey('e3'), total: 12_000 },
	],
	receipts: [],
	refundsByBidder: {},
	refundsByBid: {},
	settleReceipt: null,
}
const arenaNames: Record<string, string> = { c1: 'satsjoy', d2: 'hodlqueen', e3: 'lostwithiel' }
const arenaRenderName = (pubkey: string) => arenaNames[pubkey.slice(0, 2)] ?? pubkey.slice(0, 8)

function ArenaLotDemo({ model, now, blocked }: { model: ArenaAuctionDetailModel; now: number; blocked: boolean }) {
	const [amount, setAmount] = useState('')
	const own = 15_000
	// The chain's own raise rule, not the create-time increment: top + 2% of the top.
	const minimum = (model.topBidTotal ?? 0) + arenaRequiredRaise(model.topBidTotal ?? 0, model.minIncrementBps ?? 200)
	const raw = amount === '' ? String(minimum - own) : amount
	const bid: ArenaLotBidProps = {
		viewer: arenaKey('c1'),
		check: blocked
			? { allowed: false, reason: 'ended', amount: null, minimum, ownPosition: own }
			: {
					allowed: own + Number(raw) >= minimum,
					reason: own + Number(raw) >= minimum ? 'ok' : 'below-minimum',
					amount: Number(raw),
					minimum,
					ownPosition: own,
				},
		blockedReason: blocked ? 'ended' : null,
		amountInput: raw,
		// The floor this demo offers as the placeholder, and the value as the bidder's own:
		// `ArenaLotBidProps` distinguishes a typed value from a retained one.
		prefill: String(minimum),
		dirty: true,
		onAmountChange: setAmount,
		pending: false,
		submission: { phase: 'idle' },
		onSubmit: () => {},
		onSubmitAmount: () => {},
	}
	return (
		<ArenaLotView
			model={model}
			status="settled"
			relayHealth={{ answered: 3, total: 3 }}
			now={now}
			backHref="#"
			chainClockLabel="Chain height 4,812"
			renderName={arenaRenderName}
			bid={bid}
		/>
	)
}

/**
 * The create-acceptance stepper's whole life, literal: still reading (the
 * acceptance step spins), accepted (both steps done), and refused (the chain's
 * words). Rendered stacked so the owner sees all three states at once.
 */
function CreateAcceptanceStepperDemo() {
	const facts = {
		eventId: 'create-stepper-demo',
		coordinate: '1440:demo-seller:lot-demo',
		acceptedBy: ['wss://relay.one', 'wss://relay.two'],
		totalRelays: 3,
	}
	const states: ArenaCreateAcceptanceState[] = [
		{ phase: 'published', ...facts },
		{ phase: 'accepted', acceptedHeight: 4_210, ...facts },
		{ phase: 'refused', reason: 'title required (max 120 chars)', ...facts },
	]
	return (
		<div className="flex max-w-md flex-col gap-6">
			{states.map((state) => (
				<CreateAcceptanceStepper key={state.phase} stepper={createAcceptanceStepper(state)} />
			))}
		</div>
	)
}

export const auction: WidgetLibrary = {
	name: 'auction',
	entries: [
		{
			name: 'ArenaLotViewLive',
			render: () => <ArenaLotDemo model={arenaLotModel} now={ARENA_NOW} blocked={false} />,
		},
		{
			name: 'ArenaLotViewEnded',
			render: () => (
				<ArenaLotDemo
					model={{ ...arenaLotModel, phase: 'ended', refundsByBidder: { [arenaKey('e3')]: 4_820 }, refundsByBid: { b3: 4_820 } }}
					now={ARENA_NOW + 600}
					blocked
				/>
			),
		},
		{
			name: 'AuctionStatusBadge',
			render: () => (
				<div className="flex flex-wrap gap-2">
					<AuctionStatusBadge status="Live" />
					<AuctionStatusBadge status="Scheduled" />
					<AuctionStatusBadge status="Ended" />
				</div>
			),
		},
		{
			name: 'AuctionSettlementBadge',
			render: () => (
				<div className="flex flex-wrap gap-2">
					<AuctionSettlementBadge state="awaiting" />
					<AuctionSettlementBadge state="ready" />
					<AuctionSettlementBadge state="settled" />
					<AuctionSettlementBadge state="reserve_not_met" />
					<AuctionSettlementBadge state="cancelled" />
				</div>
			),
		},
		{
			name: 'AuctionDetailCard',
			render: () => (
				<div className="grid max-w-md grid-cols-1 gap-3 sm:grid-cols-2">
					<AuctionDetailCard label="Auction type" value="English" helper="Primary format shown to buyers." />
					<AuctionDetailCard label="Currency" value="sats" helper="Display currency for bidding." />
					<AuctionDetailCard label="Schedule" value="Oct 20, 2026 to Oct 22, 2026" />
				</div>
			),
		},
		{
			name: 'AuctionPartyCard',
			render: () => (
				<div className="grid max-w-md grid-cols-1 gap-3 sm:grid-cols-2">
					<AuctionPartyCard label="Seller" helper="You" identity={<SamplePartyIdentity />} />
					<AuctionPartyCard label="Winner" identity={<SamplePartyIdentity />} />
				</div>
			),
		},
		{
			name: 'AuctionActivityRow',
			render: () => (
				<div className="max-w-xs space-y-3 rounded-xl border p-5">
					<AuctionActivityRow header="Bids" unit="Bid" count={3} newCount={1} />
					<AuctionActivityRow header="Comments" unit="Comment" count={1} newCount={0} />
					<AuctionActivityRow header="Live Chat" unit="Message" count={0} newCount={0} />
				</div>
			),
		},
		{
			name: 'AuctionTechnicalRow',
			render: () => (
				<div className="max-w-md space-y-3">
					<AuctionTechnicalRow
						label="Bidder pubkey"
						value="d943e96d0c7828b0e0c2b2d1f0a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c782"
						copyValue="d943e96d0c7828b0e0c2b2d1f0a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c782"
					/>
					<AuctionTechnicalRow label="Schema" value="N/A" />
					<AuctionTechnicalRow label="Trusted mints" value={'mint.one\nmint.two'} stacked />
				</div>
			),
		},
		{
			// T3.0 debt: the dashboard auctions list lifts this row out of the route.
			name: 'AuctionListItemView',
			render: () => <AuctionListItemDemo />,
		},
		{
			name: 'AuctionListItemViewSeen',
			render: () => <AuctionListItemSeenDemo />,
		},
		{
			// T6.x: the auctions-index filter/sort control, lifted out of the
			// legacy host so the route assembles it from host-resolved props.
			name: 'AuctionFiltersView',
			render: () => (
				<AuctionFiltersView
					appliedFilterCount={2}
					hideEnded
					sort="newest"
					sortOptions={[
						{ value: 'newest', title: 'Newest' },
						{ value: 'oldest', title: 'Oldest' },
					]}
					onToggleHideEnded={() => {}}
					onSortChange={() => {}}
					onReset={() => {}}
				/>
			),
		},
		{
			// W-E7.1: the app-settings featured-auction row, lifted out of the retired
			// src/components/AuctionDisplayComponent.tsx leaf.
			name: 'AuctionDisplayView',
			render: () => <AuctionDisplayViewDemo />,
		},
		{
			// T3.0 debt: the top-bid panel of the same card.
			name: 'AuctionTopBidBox',
			render: () => (
				<div className="max-w-sm">
					<AuctionTopBidBox
						topBidSats={15000}
						topBidCreatedAt={TOP_BID_CREATED_AT}
						bidderName="satoshi"
						bidderIdentity={<SamplePartyIdentity />}
					/>
				</div>
			),
		},
		{
			name: 'AuctionTopBidBoxEmpty',
			render: () => (
				<div className="max-w-sm">
					<AuctionTopBidBox topBidSats={null} />
				</div>
			),
		},
		{
			// Settlement phase: the success frame plus the settlement-details accordion.
			name: 'AuctionTopBidBoxSettlement',
			render: () => (
				<div className="max-w-sm">
					<AuctionTopBidBox
						topBidSats={15000}
						topBidCreatedAt={TOP_BID_CREATED_AT}
						bidderName="satoshi"
						bidderIdentity={<SamplePartyIdentity />}
						isSettlementPhase
						showReleasePathDetails
						showWaitingForReleasePath
						showReleasePathReceived
						releasePathSecondsLeft={2 * 86_400 + 3 * 3_600}
						showSettlementGrievedNoRelease
						showWaitingForShippingMethod
						releaseDetailsItemValue="demo-release-details"
					/>
				</div>
			),
		},
		{
			name: 'BidStatusPill',
			render: () => (
				<div className="flex flex-wrap gap-2">
					<BidStatusPill copy={getBidStatusCopy(bidInput('winning'))} />
					<BidStatusPill copy={getBidStatusCopy(bidInput('reclaim_available', { reclaimableCount: 1 }))} />
					<BidStatusPill copy={getBidStatusCopy(bidInput('locked'))} />
					<BidStatusPill copy={getBidStatusCopy(bidInput('outbid'))} />
					<BidStatusPill copy={getBidStatusCopy(bidInput('cancelled'))} />
				</div>
			),
		},
		{
			name: 'BidStatusBanner',
			render: () => (
				<div className="max-w-md space-y-3">
					<BidStatusBanner copy={getBidStatusCopy(bidInput('winning'))} />
					<BidStatusBanner copy={getBidStatusCopy(bidInput('reclaim_available', { reclaimableCount: 1 }))} />
					<BidStatusBanner copy={getBidStatusCopy(bidInput('outbid'))} />
				</div>
			),
		},
		{
			name: 'AuctionShippingDetailRow',
			render: () => (
				// Rows with an empty value render nothing, so only two rows appear.
				<dl className="grid max-w-sm gap-3">
					<AuctionShippingDetailRow label="Base price" value="500 sats" />
					<AuctionShippingDetailRow label="Service" value="International Priority" />
					<AuctionShippingDetailRow label="Carrier" />
				</dl>
			),
		},
		{
			name: 'AuctionShippingOptionCard',
			render: () => (
				<ul className="max-w-md space-y-4">
					<AuctionShippingOptionCard
						status="valid"
						title="International Priority"
						description="Door-to-door courier with tracking"
						priceLabel="1,200 sats"
						basePriceLabel="1,000 sats"
						extraCost="200 sats"
						service="Courier"
						carrier="DHL"
						destination="Worldwide"
						duration="3–5 days"
					/>
				</ul>
			),
		},
		{
			// The three degenerate branches of the same card, stacked.
			name: 'AuctionShippingOptionCardStates',
			render: () => (
				<ul className="max-w-md space-y-4">
					<AuctionShippingOptionCard status="invalid" title="Ignored" priceLabel="" description="Event 30402:abc123 could not be parsed." />
					<AuctionShippingOptionCard status="valid" isLoading title="Loading" priceLabel="" />
					<AuctionShippingOptionCard status="valid" isUnavailable title="Unavailable" priceLabel="" />
				</ul>
			),
		},
		{
			name: 'AuctionShippingOptionCardPartial',
			render: () => (
				<ul className="max-w-md">
					<AuctionShippingOptionCard
						status="valid"
						title="Standard Post"
						priceLabel="500 sats"
						basePriceLabel="500 sats"
						carrier="Royal Mail"
						hasPartialShippingInfo
					/>
				</ul>
			),
		},
		{
			// The time-axis preview with an anti-snipe window and a curve (T6.3 S3).
			name: 'AuctionTimelinePreview',
			render: () => (
				<div className="max-w-md">
					<AuctionTimelinePreview
						startingBid={1000}
						bidIncrement={50}
						reserve={2500}
						curveShape="linear"
						curvePeakMultiplier={2}
						startAtSeconds={1_760_000_000}
						endAtSeconds={1_760_086_400}
						maxEndAtSeconds={1_760_090_000}
						settlementGraceSeconds={86_400}
						showCurve
					/>
				</div>
			),
		},
		{
			// No anti-snipe window: the flat auction, no curve phase.
			name: 'AuctionTimelinePreviewFlat',
			render: () => (
				<div className="max-w-md">
					<AuctionTimelinePreview
						startingBid={1000}
						bidIncrement={50}
						reserve={0}
						curveShape="none"
						curvePeakMultiplier={1}
						startAtSeconds={1_760_000_000}
						endAtSeconds={1_760_086_400}
						maxEndAtSeconds={1_760_086_400}
						settlementGraceSeconds={86_400}
						showCurve={false}
					/>
				</div>
			),
		},
		{
			// The early return: no end time picked yet, so the preview prompts instead of charting.
			name: 'AuctionTimelinePreviewWaiting',
			render: () => (
				<div className="max-w-md">
					<AuctionTimelinePreview
						startingBid={1000}
						bidIncrement={50}
						reserve={0}
						curveShape="none"
						curvePeakMultiplier={1}
						startAtSeconds={1_760_000_000}
						endAtSeconds={0}
						maxEndAtSeconds={0}
						settlementGraceSeconds={86_400}
						showCurve={false}
					/>
				</div>
			),
		},
		{
			// The four simple editor tabs, as one cluster file (T6.3 S5a).
			name: 'AuctionNameTab',
			render: () => (
				<div className="max-w-md">
					<AuctionNameTab formData={AUCTION_FORM_DATA} setFormData={() => {}} />
				</div>
			),
		},
		{
			name: 'AuctionCategoryTab',
			render: () => (
				<div className="max-w-md">
					<AuctionCategoryTab formData={AUCTION_FORM_DATA} setFormData={() => {}} mainCategories={['Collectibles', 'Art', 'Bitcoin']} />
				</div>
			),
		},
		{
			// The mechanics tab: start/end timing, starting bid, Advanced (T6.3 S5a).
			name: 'AuctionTabView',
			render: () => (
				<div className="max-w-md">
					<AuctionTabView formData={AUCTION_FORM_DATA} setFormData={() => {}} validationMessages={{}} />
				</div>
			),
		},
		{
			// Interactive: switch the closing rule and the duration, and watch the mode's
			// own controls appear.
			name: 'AuctionTabViewInteractive',
			render: () => <AuctionTabViewDemo />,
		},
		{
			// The shipping panel with attached and available options (T6.3 S5a).
			name: 'AuctionShippingView',
			render: () => (
				<div className="max-w-md">
					<AuctionShippingView
						attached={[
							{ shippingRef: '30406:me:std', extraCost: '5', option: SHIPPING_OPTION },
							{ shippingRef: '30406:me:gone', extraCost: '', option: null },
						]}
						unselected={[SHIPPING_OPTION]}
						hasUser
						isLoading={false}
						hasAnyOptions
						extraCostErrors={{ 0: 'Enter a whole number' }}
						onAdd={() => {}}
						onRemove={() => {}}
						onExtraCostChange={() => {}}
					/>
				</div>
			),
		},
		{
			// S4b: the kind-30440 verdict list with its claim-tone mapping and
			// host-injected avatars.
			name: 'AuctionVerdictView',
			render: () => <AuctionVerdictViewDemo />,
		},
		{
			// S5a: the streaming bid list (top bid + latest bid) with the collapsed
			// technical accordion and a plain host-injected bidder slot.
			name: 'AuctionBidsView',
			render: () => <AuctionBidsViewDemo />,
		},
		{
			// S5b: the bid timeline scatter chart — lollipop bids over time, the
			// reserve/starting-bid reference lines, the anti-snipe and settlement
			// windows, and a plain host-injected identity slot.
			name: 'AuctionTimelineChartView',
			render: () => <AuctionTimelineChartViewDemo />,
		},
		{
			// I-PARKED commit B: the bid submission progress dialog — one entry per
			// money-path lifecycle state the host can hand the view. Each holds its own
			// `open` state behind a trigger (a mounted-open Radix dialog hides the rest
			// of the catalogue from the accessibility tree), so the spec opens one state
			// at a time to assert the stage mapping, the verdict-bound copy and the
			// retry gating.
			name: 'BidProgressPlacing',
			render: () => <AuctionBidProgressDialogViewDemo trigger="Open placing-your-bid dialog" lifecycleState="payment_acknowledged" />,
		},
		{
			name: 'BidProgressConfirmed',
			render: () => (
				<AuctionBidProgressDialogViewDemo
					trigger="Open confirmed-bid dialog"
					lifecycleState="bid_published"
					hasPositiveVerdict
					representativeVerdictClaim="valid_bid_placed"
					bidAmount={21000}
					refundLocktime={1_767_000_000}
				/>
			),
		},
		{
			name: 'BidProgressPublishFailedRetry',
			render: () => (
				<AuctionBidProgressDialogViewDemo
					trigger="Open publish-failed dialog"
					lifecycleState="mint_succeeded_bid_publish_failed_reclaimable"
					onRetryPublish={() => {}}
				/>
			),
		},
		{
			// #1235 round-3 fix 3: the uncertain-lock variant — same publish-failed
			// lifecycle state, re-branded copy, and NO retry affordance.
			name: 'BidProgressLockUncertain',
			render: () => (
				<AuctionBidProgressDialogViewDemo
					trigger="Open lock-uncertain dialog"
					lifecycleState="mint_succeeded_bid_publish_failed_reclaimable"
					lockOutcomeUncertain
					onRetryPublish={() => {}}
				/>
			),
		},
		{
			name: 'BidProgressRejected',
			render: () => (
				<AuctionBidProgressDialogViewDemo
					trigger="Open rejected-bid dialog"
					lifecycleState="bid_published"
					hasNegativeVerdict
					representativeVerdictClaim="fraudulent_bid"
				/>
			),
		},
		{
			// I-PARKED commit C: the bidder panel — one entry per gating state the
			// host resolves (curve window, compact card, ended, lower-bound gate).
			name: 'BidderPanelFull',
			render: () => <AuctionBidderView {...bidderPanelProps({})} />,
		},
		{
			name: 'BidderPanelCompact',
			render: () => <AuctionBidderView {...bidderPanelProps({ compact: true, buttonText: 'Bid 10,000 sats' })} />,
		},
		{
			// AUCTIONS.md §6.1: the anti-snipe banner inside `(end_at, max_end_at]`.
			name: 'BidderPanelAntiSnipe',
			render: () => <AuctionBidderView {...bidderPanelProps({ inCurveWindow: true, curveShape: 'linear', curvePeakMultiplier: 2 })} />,
		},
		{
			name: 'BidderPanelEnded',
			render: () => <AuctionBidderView {...bidderPanelProps({ ended: true, buttonText: 'Auction Ended' })} />,
		},
		{
			// Lower-bound gate: bidding has not opened yet (`now < start_at`).
			name: 'BidderPanelNotStarted',
			render: () => (
				<AuctionBidderView
					{...bidderPanelProps({ notStarted: true, isDisabledInput: true, isDisabledBid: true, buttonText: 'Bidding not started' })}
				/>
			),
		},
		{
			// The rules acknowledgement dialog, trigger-driven.
			name: 'BidderRulesDialog',
			render: () => (
				<ModalTrigger label="Open auction rules dialog">
					{(open, setOpen) => (
						<AuctionRulesDialogView open={open} onOpenChange={setOpen} publishPending={false} onConfirmRules={() => setOpen(false)} />
					)}
				</ModalTrigger>
			),
		},
		{
			// The confirm-bid dialog: mint options, the delta top-up and the
			// refund locktime warning, trigger-driven.
			name: 'BidderConfirmDialog',
			render: () => (
				<ModalTrigger label="Open confirm-bid dialog">
					{(open, setOpen) => (
						<AuctionConfirmBidDialogView
							open={open}
							onOpenChange={setOpen}
							publishPending={false}
							auctionThumbnailUrl={AUCTION_THUMBNAIL}
							auctionTitle={'Handmade mug'}
							renderSellerCard={<SampleSellerCard />}
							endsInLabel={'2d 3h'}
							minBid={10_000}
							bidStep={1_000}
							inCurveWindow={false}
							curveShape={'none'}
							curvePeakMultiplier={2}
							confirmBidAmountInput={'11000'}
							onConfirmBidAmountChange={() => {}}
							mintOptions={BIDDER_MINT_OPTIONS}
							confirmBidMint={'https://mint.example'}
							onConfirmBidMintChange={() => {}}
							hasExistingBid={false}
							confirmMintBalance={12_000}
							previousBidAmount={5_000}
							confirmDeltaAmount={6_000}
							confirmTopUpNeeded={0}
							refundLocktime={1_767_000_000}
							onConfirm={() => {}}
							confirmButtonDisabled={false}
						/>
					)}
				</ModalTrigger>
			),
		},
		{
			// I-PARKED commit D: the auction list card — one entry per surface state
			// (bids-count fallback, winning pill, ended badge). The countdown, the
			// test-label notice and the compact bidder panel are host-owned nodes,
			// so the gallery shows the slots as plain stand-ins.
			name: 'AuctionCardView',
			render: () => (
				<div className="max-w-[280px]">
					<AuctionCardView
						title="Handmade mug"
						imageUrl={AUCTION_THUMBNAIL}
						currentPrice={21_000}
						bidsCount={3}
						bidderStatus={null}
						ended={false}
						notStarted={false}
						renderLink={sampleCardRenderLink}
						countdown={<span className="text-xs text-text-mid">2d 3h left</span>}
					/>
				</div>
			),
		},
		{
			name: 'AuctionCardViewWinning',
			render: () => (
				<div className="max-w-[280px]">
					<AuctionCardView
						title="Handmade mug"
						imageUrl={AUCTION_THUMBNAIL}
						currentPrice={21_000}
						bidsCount={3}
						bidderStatus={{ status: 'winning', label: "You're winning" }}
						ended={false}
						notStarted={false}
						renderLink={sampleCardRenderLink}
					/>
				</div>
			),
		},
		{
			name: 'AuctionCardViewEndedNoImage',
			render: () => (
				<div className="max-w-[280px]">
					<AuctionCardView
						title="Handmade mug"
						imageUrl={null}
						currentPrice={21_000}
						bidsCount={1}
						bidderStatus={{ status: 'was_outbid', label: 'You were outbid' }}
						ended
						notStarted={false}
						renderLink={sampleCardRenderLink}
					/>
				</div>
			),
		},
		{
			// #1235 round-3 B3: the deposit closed with an unevidenced Lightning
			// outcome — terminal, but NOT rendered as "Funding Failed".
			name: 'BidProgressDepositUncertain',
			render: () => <AuctionBidProgressDialogViewDemo trigger="Open deposit-uncertain dialog" lifecycleState="deposit_outcome_uncertain" />,
		},
		{
			// S5b: the degenerate Available branches as four reachable states.
			// Each renders the shared state kit: not-connected -> EmptyState,
			// loading -> LoadingState, no-options -> EmptyState with the link in
			// its action slot, all-attached -> Notice.
			name: 'AuctionShippingViewNotConnected',
			render: () => (
				<div className="max-w-md">
					<AuctionShippingView
						attached={[]}
						unselected={[]}
						hasUser={false}
						isLoading={false}
						hasAnyOptions
						extraCostErrors={{}}
						onAdd={() => {}}
						onRemove={() => {}}
						onExtraCostChange={() => {}}
					/>
				</div>
			),
		},
		{
			name: 'AuctionShippingViewLoading',
			render: () => (
				<div className="max-w-md">
					<AuctionShippingView
						attached={[]}
						unselected={[]}
						hasUser
						isLoading
						hasAnyOptions
						extraCostErrors={{}}
						onAdd={() => {}}
						onRemove={() => {}}
						onExtraCostChange={() => {}}
					/>
				</div>
			),
		},
		{
			name: 'AuctionShippingViewNoOptions',
			render: () => (
				<div className="max-w-md">
					<AuctionShippingView
						attached={[]}
						unselected={[]}
						hasUser
						isLoading={false}
						hasAnyOptions={false}
						extraCostErrors={{}}
						onAdd={() => {}}
						onRemove={() => {}}
						onExtraCostChange={() => {}}
					/>
				</div>
			),
		},
		{
			name: 'AuctionShippingViewAllAttached',
			render: () => (
				<div className="max-w-md">
					<AuctionShippingView
						attached={[]}
						unselected={[]}
						hasUser
						isLoading={false}
						hasAnyOptions
						extraCostErrors={{}}
						onAdd={() => {}}
						onRemove={() => {}}
						onExtraCostChange={() => {}}
					/>
				</div>
			),
		},
		{
			name: 'CreateAcceptanceStepper',
			render: () => <CreateAcceptanceStepperDemo />,
		},
	],
}
