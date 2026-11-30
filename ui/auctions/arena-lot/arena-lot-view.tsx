import { thumbnailSrc } from '@ui/utils/thumbnail'
/**
 * `ui/auctions/arena-lot/arena-lot-view.tsx` — the single-lot auction page in
 * the layout of Plebeian Auctions Arena (the "C · Arena" template of
 * https://github.com/ChiefmonkeyArt/plebeian-arena-auctions).
 *
 * Only the presentation is ported. The demo's own functionality (fake sats,
 * its validator network, its browser wallet) is not: every figure on this page
 * is the arena read-model this app already builds (`@ui/auction/arena/model`),
 * and every bid goes through the host's existing check and publish path, handed
 * in as `bid`. The view is props-only (`ui/AGENTS.md`): it never sees a relay,
 * a signer or a promise.
 *
 * Honesty rules carried over from the catalogue view:
 *  - a field the read does not carry is said in words, never defaulted to 0;
 *  - the leader line names the top **derived position**, not a winner — the
 *    verdict is the authority on who won;
 *  - the Chat tab shows the host-provided live chat when one is passed, and says
 *    plainly that lot chat is not connected otherwise.
 */
import './arena-lot.css'
import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { UiLink } from '../../provider/UiProvider'
import {
	ARENA_ESCROW_COPY,
	ARENA_NO_RECEIPT_LABEL,
	ARENA_POSITION_UNKNOWN_LABEL,
	antisnipeBehaviourLabel,
	createAcceptanceNotice,
	readStateMessage,
	refundReceiptLabel,
	settleReceiptLabel,
	shortKey,
} from '@ui/auction/arena/model'
import type { ArenaAuctionDetailModel, ArenaLotMediaItem, ArenaRelayCounts, ArenaSurfaceStatus } from '@sdk/commerce/auctions/arena'
import {
	arenaRequiredRaise,
	bidBlockedCopy,
	type ArenaBidBlockedReason,
	type ArenaBidCheck,
	type ArenaBidSubmissionState,
} from '@sdk/commerce/auctions/arena'
import {
	bidButtonLabel,
	bidFloorLabel,
	bidSubmissionStepper,
	formatPrefill,
	isTerminalSubmission,
	submissionLine,
} from '@ui/auction/arena/bid-panel'

// =========================================================================
// Props
// =========================================================================

/** The host's bid controller, as plain values and callbacks. */
export interface ArenaLotBidProps {
	/** The signed-in viewer, or `null`. Used only to mark "you" in the lists. */
	viewer: string | null
	check: ArenaBidCheck | null
	blockedReason: ArenaBidBlockedReason | null
	/** The typed bid — the **position** the bidder means to hold, not the delta published. Empty when untouched. */
	amountInput: string
	/** The floor offered as the field's placeholder, in sats; `''` when unknown. */
	prefill: string
	/** Whether the typed value differs from the value the last submission used. */
	dirty: boolean
	onAmountChange: (value: string) => void
	pending: boolean
	submission: ArenaBidSubmissionState
	/** Publish `amountInput`. */
	onSubmit: () => void
	/** Publish this exact **position** at once (the swipe), through the same check and path. */
	onSubmitAmount: (raw: string) => void
	/** Open sign-in. When present, a signed-out viewer's bid button opens it instead of sitting disabled (ADR-0063). */
	onSignIn?: () => void
	/**
	 * The host-owned Lightning top-up dialog (the existing deposit host), or
	 * `null`. It portals itself; rendering it here keeps the platform seam out
	 * of this props-only view while the bid controller owns the invoice.
	 */
	depositModal?: ReactNode
}

export interface ArenaLotViewProps {
	model: ArenaAuctionDetailModel | null
	status: ArenaSurfaceStatus
	relayHealth: ArenaRelayCounts
	/** Unix seconds; the route's one ticking clock. */
	now: number
	/** Host-rendered chain clock words, or `null`. */
	chainClockLabel?: string | null
	/** Host-owned seller identity node (avatar + name). */
	sellerIdentity?: ReactNode
	/** Host-owned display name for a pubkey; falls back to a short key. */
	renderName?: (pubkey: string) => ReactNode
	/** Host-owned avatar for a pubkey; falls back to the letter circle. */
	renderAvatar?: (pubkey: string) => ReactNode
	/** The bid controller, or `null` to render the page read-only. */
	bid?: ArenaLotBidProps | null
	/** Host-rendered verdict panel, shown under the leaderboard. */
	verdicts?: ReactNode
	/**
	 * Host-rendered live chat for this lot, shown in the Chat tab. The host owns
	 * the read and the publish; the view only places it. When absent the tab says
	 * so in words rather than pretending.
	 */
	chat?: ReactNode
	backHref?: string | null
}

// =========================================================================
// Pure helpers (exported for tests)
// =========================================================================

/** SVG ring circumference for r = 88. */
export const ARENA_RING_LENGTH = 2 * Math.PI * 88

/** `m:ss`, `h:mm:ss`, or `Nd HHh` — the demo's clock, on the lot's real end. */
export function arenaClock(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds))
	const d = Math.floor(s / 86_400)
	const h = Math.floor((s % 86_400) / 3600)
	const m = Math.floor((s % 3600) / 60)
	const sec = s % 60
	const pad = (n: number) => String(n).padStart(2, '0')
	if (d > 0) return `${d}d ${pad(h)}h`
	if (h > 0) return `${h}:${pad(m)}:${pad(sec)}`
	return `${m}:${pad(sec)}`
}

/** Ring stroke offset: full ring at the start, empty at the close. */
export function arenaRingOffset(remaining: number, durationSec: number | null): number {
	if (durationSec === null || durationSec <= 0) return remaining > 0 ? 0 : ARENA_RING_LENGTH
	const left = Math.min(1, Math.max(0, remaining / durationSec))
	return ARENA_RING_LENGTH * (1 - left)
}

export interface ArenaLadderStep {
	key: 'next' | 'jump' | 'big'
	label: string
	/** The position this step means to reach — **the number the button displays** and puts in the field. */
	target: number
	/** The delta that position publishes — the sats the chain is handed and the escrow locks. */
	delta: number
}

/**
 * NEXT / JUMP / BIG MOVE, as in the demo, on this lot's real floor.
 *
 * The panel's number is a **position**, so each button names the position it
 * means to reach (`target` — the value it hands the field) and the delta that
 * position publishes (`delta`, `target − own`). The step is the chain's own
 * required raise (`arenaRequiredRaise(top, min_increment_bps)`, passed in by the
 * caller); when the raise is not known the buttons fall back to 5% of the floor,
 * which only picks suggested positions — the floor itself is still the check's
 * (`bid-rules.ts`), and the check converts every position to a delta and holds
 * it to that floor.
 *
 * The bidder's own position must be settled (`ownPosition !== null`): without
 * it neither the target nor the delta can be known, so there are no steps. The
 * empty list is the honest answer, not a step measured from a guessed `0`.
 */
export function arenaLadder(check: Pick<ArenaBidCheck, 'minimum' | 'ownPosition'> | null, step: number | null): ArenaLadderStep[] {
	if (check === null || check.minimum === null || check.ownPosition === null) return []
	const min = check.minimum
	const stride = step !== null && step > 0 ? step : Math.max(1, Math.round(min * 0.05))
	const own = check.ownPosition
	// A bidder already at or above the floor (a leader the read has not yet
	// advanced past `min`) is stepped forward from their own position; everyone
	// else reaches the floor first.
	const first = own >= min ? own + stride : min
	const make = (key: ArenaLadderStep['key'], label: string, target: number): ArenaLadderStep => ({
		key,
		label,
		target,
		delta: Math.max(1, target - own),
	})
	return [make('next', 'Next', first), make('jump', 'Jump', min + 2 * stride), make('big', 'Big move', min + 5 * stride)]
}

/** Short relative time for the feeds: `now`, `45s`, `3m`, `2h`, `4d`. */
export function arenaAgo(createdAt: number, now: number): string {
	const s = Math.max(0, now - createdAt)
	if (s < 5) return 'now'
	if (s < 60) return `${s}s`
	if (s < 3600) return `${Math.floor(s / 60)}m`
	if (s < 86_400) return `${Math.floor(s / 3600)}h`
	return `${Math.floor(s / 86_400)}d`
}

const AVATAR_COLOURS = ['#7B5CFA', '#F7931A', '#16A35A', '#3B6FE0', '#FF3EB5', '#0EA5A4', '#E5484D']

function avatarColour(pubkey: string): string {
	let h = 0
	for (let i = 0; i < Math.min(pubkey.length, 16); i++) h = (h * 31 + pubkey.charCodeAt(i)) >>> 0
	return AVATAR_COLOURS[h % AVATAR_COLOURS.length]!
}

/**
 * Each bid with the position it carried when it was made, ordered by value.
 *
 * The chain's admission fact (`arena.bidadmit.v1`) carries `position` — the
 * position the bid belongs to: the sum of its bidder's leading legs at
 * admission, computed by the chain's own `applyBid`. That fact IS the number
 * this row shows, so nothing is re-derived here: a re-bid after being outbid is
 * a fresh position (283, never 271 + 283), a leader's self-raise accumulates,
 * and a bid with no admission fact has no chain position, so it shows its bare
 * `amount` and says `unconfirmed`.
 *
 * A refund is a **later** fact: it names one bid event, and it does not change
 * the value that row carried. The row says `refunded`, and `refundsByBid` keeps
 * the receipt on the one leg it names. An unreadable `amount` on an unadmitted
 * bid still yields `null` (`arenaBidRows` cannot invent a size).
 *
 * Rows sort by `value` descending (nulls last), then `createdAt` descending —
 * the biggest position first, newest first among equals.
 */
export interface ArenaLotBidRow {
	eventId: string
	bidder: string
	createdAt: number
	amount: number | null
	value: number | null
	refunded: boolean
	state: 'refunded' | 'refused' | 'confirmed' | 'unconfirmed'
}

export function arenaBidRows(model: ArenaAuctionDetailModel): ArenaLotBidRow[] {
	const rows = [...model.bids].map((b): ArenaLotBidRow => {
		const amount = typeof b.amount === 'number' && Number.isFinite(b.amount) ? b.amount : null
		const admission = model.admissions[b.eventId]
		const value = admission !== undefined ? admission.position : amount
		const refunded = model.refundsByBid[b.eventId] !== undefined
		const state = refunded ? 'refunded' : model.bidRefusals[b.eventId] ? 'refused' : admission !== undefined ? 'confirmed' : 'unconfirmed'
		return { eventId: b.eventId, bidder: b.bidder, createdAt: b.createdAt, amount, value, refunded, state }
	})
	return rows.sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || b.createdAt - a.createdAt)
}

/** One bidder's place on the board: the chain-admitted total, plus what is still pending. */
export interface ArenaLotRankedPosition {
	bidder: string
	/** Sats the chain has admitted for this bidder; `null` when the read cannot know. */
	total: number | null
	/** Sats in this bidder's published bids the chain has not admitted (nor refused, nor refunded). */
	pending: number
}

/**
 * The board, counting only chain-admitted legs (ADR-0063).
 *
 * While the read is still loading the admission facts may simply not have
 * arrived, so the read's own derived positions are used unchanged
 * (`confirmedOnly: false`) rather than flashing every bid as pending. Once the
 * read has settled, a bidder's total is the sum of their admitted, unrefunded
 * legs, and every other live leg is `pending` — shown, never ranked.
 */
export function arenaConfirmedRanking(
	model: Pick<ArenaAuctionDetailModel, 'positions' | 'bids' | 'admissions' | 'refundsByBid' | 'bidRefusals'>,
	admissionFactsSettled: boolean,
): { positions: ArenaLotRankedPosition[]; confirmedOnly: boolean } {
	const sortPositions = (list: ArenaLotRankedPosition[]) =>
		list.sort((a, b) => {
			if (a.total === null || b.total === null) {
				if (a.total === b.total) return a.bidder.localeCompare(b.bidder)
				return a.total === null ? 1 : -1
			}
			return b.total - a.total || b.pending - a.pending || a.bidder.localeCompare(b.bidder)
		})
	if (!admissionFactsSettled) {
		return {
			positions: sortPositions(model.positions.map((p) => ({ bidder: p.bidder, total: p.total, pending: 0 }))),
			confirmedOnly: false,
		}
	}
	const confirmed = new Map<string, number>()
	const pending = new Map<string, number>()
	for (const bid of model.bids) {
		if (typeof bid.amount !== 'number' || !Number.isFinite(bid.amount)) continue
		if (model.refundsByBid[bid.eventId] !== undefined || model.bidRefusals[bid.eventId] !== undefined) continue
		const admission = model.admissions[bid.eventId]
		if (admission !== undefined) confirmed.set(bid.bidder, (confirmed.get(bid.bidder) ?? 0) + admission.amount)
		else pending.set(bid.bidder, (pending.get(bid.bidder) ?? 0) + bid.amount)
	}
	const positions = model.positions.map((p) => ({
		bidder: p.bidder,
		total: p.total === null ? null : (confirmed.get(p.bidder) ?? 0),
		pending: pending.get(p.bidder) ?? 0,
	}))
	// A bidder whose every leg was refunded or refused holds nothing and waits
	// for nothing, so they leave the board rather than show a 0.
	return { positions: sortPositions(positions.filter((p) => p.total !== 0 || p.pending > 0)), confirmedOnly: true }
}

/**
 * The viewer's own bid on the board **the moment they swipe** (ADR-0066).
 *
 * Between the swipe and the read echoing the signed bid back (escrow lock,
 * signing, relay round trip: about 1.7 s on a warm wallet) the board did not
 * move, so the swipe looked ignored. While the submission is `locking`,
 * `publishing` or `presumed` and the read does not hold that bid yet, its
 * amount (the delta the event names) is added to the viewer's **pending** legs.
 * Pending is never ranked (ADR-0063), so this claims nothing the chain has not
 * said; it only stops the board from looking frozen. Once the read holds the
 * bid, the read's own leg replaces it and nothing is counted twice.
 */
export function withOptimisticViewerLeg(
	positions: readonly ArenaLotRankedPosition[],
	viewer: string | null,
	submission: ArenaBidSubmissionState | null,
	readBidIds: ReadonlySet<string>,
): ArenaLotRankedPosition[] {
	if (viewer === null || submission === null) return [...positions]
	if (submission.phase !== 'locking' && submission.phase !== 'publishing' && submission.phase !== 'presumed') return [...positions]
	if (submission.phase === 'presumed' && readBidIds.has(submission.eventId)) return [...positions]
	const amount = submission.amount
	if (!Number.isFinite(amount) || amount <= 0) return [...positions]
	const existing = positions.find((p) => p.bidder === viewer)
	if (existing === undefined) return [...positions, { bidder: viewer, total: 0, pending: amount }]
	return positions.map((p) => (p.bidder === viewer ? { ...p, pending: p.pending + amount } : p))
}

function sats(n: number): string {
	return n.toLocaleString('en-GB')
}

// =========================================================================
// Small parts
// =========================================================================

function Avatar({ pubkey }: { pubkey: string }) {
	return (
		<span className="arn-av" style={{ background: avatarColour(pubkey) }} aria-hidden="true">
			{pubkey.slice(0, 1)}
		</span>
	)
}

/** The gallery to show: the model's `media`, or the lone `imageUrl` when a host sent no list. */
export function lotGalleryOf(model: Pick<ArenaAuctionDetailModel, 'imageUrl'> & { media?: ArenaLotMediaItem[] }): ArenaLotMediaItem[] {
	if (model.media && model.media.length > 0) return model.media
	return model.imageUrl !== null ? [{ type: 'image', url: model.imageUrl }] : []
}

const MEDIA_LABEL: Record<ArenaLotMediaItem['type'], string> = { image: 'Photo', video: 'Video', live: 'Live stream' }

/**
 * The lot's media: one stage and, when there is more than one item, a row of
 * clickable thumbnails under it (scrolls sideways when it overflows). Photos are
 * the common case; a video plays with controls, a live stream starts muted.
 */
function LotGallery({ media, title, live }: { media: ArenaLotMediaItem[]; title: string | null; live: boolean }) {
	const [index, setIndex] = useState(0)
	const thumbs = useRef<HTMLDivElement>(null)
	const count = media.length
	const current = count > 0 ? media[Math.min(index, count - 1)] : null
	const select = (next: number) => {
		const i = (next + count) % count
		setIndex(i)
		const el = thumbs.current?.children[i] as HTMLElement | undefined
		el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
	}
	const alt = title ?? 'Lot photo'
	return (
		<>
			<div className="arn-screen" data-testid="arena-lot-stage">
				{current === null ? (
					<div className="arn-screen__empty">No image published</div>
				) : current.type === 'image' ? (
					<img
						key={current.url}
						src={thumbnailSrc(current.url, 1280)}
						decoding="async"
						alt={count > 1 ? `${alt}, photo ${index + 1} of ${count}` : alt}
					/>
				) : (
					<video
						key={current.url}
						className="arn-screen__video"
						src={current.url}
						controls
						playsInline
						preload="metadata"
						autoPlay={current.type === 'live'}
						muted={current.type === 'live'}
						aria-label={`${alt}, ${MEDIA_LABEL[current.type].toLowerCase()}`}
					/>
				)}
				<LiveBadge live={live} />
				{count > 1 && (
					<>
						<button type="button" className="arn-nav is-prev" aria-label="Previous" onClick={() => select(index - 1)}>
							‹
						</button>
						<button type="button" className="arn-nav is-next" aria-label="Next" onClick={() => select(index + 1)}>
							›
						</button>
						<span className="arn-count" aria-hidden="true">
							{index + 1} / {count}
						</span>
					</>
				)}
			</div>
			{count > 1 && (
				<div className="arn-thumbs" ref={thumbs} role="group" aria-label="Lot gallery" data-testid="arena-lot-thumbs">
					{media.map((item, i) => (
						<button
							key={`${item.type}:${item.url}:${i}`}
							type="button"
							className={`arn-thumb${i === index ? ' is-on' : ''}`}
							aria-label={`${MEDIA_LABEL[item.type]} ${i + 1} of ${count}`}
							aria-pressed={i === index}
							onClick={() => select(i)}
						>
							{item.type === 'image' ? (
								<img src={thumbnailSrc(item.url, 160)} alt="" loading="lazy" decoding="async" />
							) : (
								<span className={`arn-thumb__tile is-${item.type}`}>
									<i aria-hidden="true">{item.type === 'live' ? '' : '▶'}</i>
									{item.type === 'live' ? 'LIVE' : 'VIDEO'}
								</span>
							)}
						</button>
					))}
				</div>
			)}
		</>
	)
}

function LiveBadge({ live }: { live: boolean }) {
	return (
		<span className={live ? 'arn-live' : 'arn-live is-ended'} data-testid="arena-lot-live">
			<i />
			{live ? 'LIVE' : 'ENDED'}
		</span>
	)
}

/**
 * Drag the knob to the end to publish. Keyboard: Enter or Space.
 *
 * `position` is the **position this control means to reach** — the number it
 * **shows** and hands the field (`bid.onSubmitAmount` takes exactly
 * `String(position)`), which the check converts to a delta before anything is
 * signed. `adds` is that delta: the sats the chain is handed and the escrow
 * locks. One conversion, so the number shown and the sats published cannot
 * drift apart.
 */
function SwipeToBid({
	label,
	position,
	adds,
	disabled,
	onConfirm,
}: {
	label: string
	position: number
	adds: number
	disabled: boolean
	onConfirm: () => void
}) {
	const track = useRef<HTMLDivElement>(null)
	const [x, setX] = useState(0)
	const [dragging, setDragging] = useState(false)
	const start = useRef(0)

	const max = () => Math.max(1, (track.current?.clientWidth ?? 300) - 54)
	const onDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
		if (disabled) return
		start.current = e.clientX - x
		setDragging(true)
		e.currentTarget.setPointerCapture(e.pointerId)
	}
	const onMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
		if (!dragging) return
		setX(Math.min(max(), Math.max(0, e.clientX - start.current)))
	}
	const onUp = () => {
		if (!dragging) return
		setDragging(false)
		if (x >= max() * 0.88) onConfirm()
		setX(0)
	}

	return (
		<div
			ref={track}
			className={dragging ? 'arn-swipe' : 'arn-swipe is-settling'}
			role="button"
			tabIndex={disabled ? -1 : 0}
			aria-disabled={disabled}
			aria-label={`${label}: reach position ${sats(position)} sats, publishing ${sats(adds)} sats`}
			data-testid="arena-lot-swipe"
			data-publishes={adds}
			onKeyDown={(e) => {
				if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
					e.preventDefault()
					onConfirm()
				}
			}}
		>
			<div className="arn-swipe__fill" style={{ width: x + 50 }} />
			<span className="arn-swipe__label">
				{label} <b>{sats(position)}</b>
				<em> · adds {sats(adds)}</em>
			</span>
			<span
				className="arn-swipe__knob"
				style={{ transform: `translateX(${x}px)` }}
				onPointerDown={onDown}
				onPointerMove={onMove}
				onPointerUp={onUp}
				onPointerCancel={onUp}
				aria-hidden="true"
			>
				›
			</span>
		</div>
	)
}

// =========================================================================
// The view
// =========================================================================

export function ArenaLotView({
	model,
	status,
	relayHealth,
	now,
	chainClockLabel = null,
	sellerIdentity,
	renderName,
	renderAvatar,
	bid: bidProp = null,
	verdicts,
	chat,
	backHref = null,
}: ArenaLotViewProps) {
	const [tab, setTab] = useState<'bids' | 'chat' | 'chain'>('bids')

	if (model === null) {
		const message = readStateMessage(status)
		return (
			<div className="arn" data-slot="arena-lot" data-state={status}>
				<div className="arn-wrap">
					<p className="arn-state" data-testid="arena-lot-state">
						{message?.title ?? 'Reading the auction from relays…'}
					</p>
				</div>
			</div>
		)
	}

	const name = (pubkey: string) => (renderName ? renderName(pubkey) : shortKey(pubkey))
	const avatar = (pubkey: string) => (renderAvatar ? renderAvatar(pubkey) : <Avatar pubkey={pubkey} />)
	// **The gate, at the one place the page can enforce it.** A lot the chain has
	// not accepted (`arena.createadmit.v1`, kind 1449 — the phase `unaccepted`) is
	// not followed: nothing is offered on it that moves money, so the bid
	// controller is dropped here whatever the host passed. The page still states
	// which constraint failed, in the banner below.
	const unaccepted = model.phase === 'unaccepted'
	const bid = unaccepted ? null : bidProp
	const acceptanceNotice = createAcceptanceNotice(model.acceptance, model.createRefusal, status)
	const ended = model.verdict !== null || model.phase === 'ended' || (model.endsAt !== null && now >= model.endsAt)
	const live = model.phase === 'open' && !ended
	// An unaccepted lot's clock is not a deadline anyone can bid against, so no
	// countdown runs on it: the ring stays empty and the label states the gate.
	const remaining = unaccepted || model.endsAt === null ? 0 : Math.max(0, model.endsAt - now)
	const urgent = live && remaining > 0 && remaining <= 60
	const clock = unaccepted || model.endsAt === null ? '–:––' : ended ? '0:00' : arenaClock(remaining)
	const antisnipe = antisnipeBehaviourLabel(model.mode, model.windowSec)
	const modeTag = model.mode === 'antisnipe' ? 'Anti-snipe close' : model.mode === null ? 'Close mode not stated' : 'Fixed close'
	const ringLabel = unaccepted
		? 'Not accepted by the chain'
		: model.endsAt === null
			? 'End not stated'
			: ended
				? 'Closed'
				: model.mode === 'antisnipe'
					? 'Bids reset the clock'
					: 'Until close'

	// Only a read that has ENDED can say a bid has no admission fact. While it is
	// still loading, every row would flash `unconfirmed` for a bid the chain may
	// already have admitted — the same false claim S1 removes from the panel.
	const admissionFactsSettled = status === 'settled' || status === 'incomplete'
	// The crown, the price and the leaderboard rank count only what the chain
	// has admitted (ADR-0063). A published bid the chain has not admitted is
	// **pending**: it is shown, beside its bidder, but it never holds the top
	// position — a bid the chain refuses must not wear the crown first.
	const ranking = arenaConfirmedRanking(model, admissionFactsSettled)
	const positions = ranking.confirmedOnly
		? withOptimisticViewerLeg(
				ranking.positions,
				bidProp?.viewer ?? null,
				bidProp?.submission ?? null,
				new Set(model.bids.map((b) => b.eventId)),
			)
		: ranking.positions
	const positionsUnknown = positions.some((p) => p.total === null)
	// The leader is named only when the top is known: `topBidTotal === null` with
	// bids read means a bidder's position is unknown, and that bidder could be
	// above `positions[0]`.
	const leader = positionsUnknown ? null : (positions.find((p) => p.total !== null && p.total > 0) ?? null)
	const hasBids = model.bidCount > 0
	const hasConfirmedTop = leader !== null || positionsUnknown
	const priceLabel = !hasBids || !hasConfirmedTop ? 'Starting bid' : ended ? 'Top bid at close' : 'Current bid'
	// With bids read and no known top, the line says "not known" rather than
	// falling back to the starting bid, which would state there were no bids.
	const priceValue = hasBids && hasConfirmedTop ? (ranking.confirmedOnly ? (leader?.total ?? null) : model.topBidTotal) : model.startingBid

	const rows = arenaBidRows(model)
	const topRowId = leader === null ? null : (rows.find((r) => r.bidder === leader.bidder && r.state === 'confirmed')?.eventId ?? null)
	const viewer = bidProp?.viewer ?? null
	const viewerPos = viewer === null ? null : (positions.find((p) => p.bidder === viewer) ?? null)
	const viewerPending = viewerPos?.pending ?? 0
	const won = ended && model.verdict === 'winner' && leader !== null
	const viewerLine =
		viewerPos === null
			? null
			: viewerPos.total === null
				? `Your ${ARENA_POSITION_UNKNOWN_LABEL} — one of your legs could not be read as live.`
				: viewerPending > 0 && !ended
					? `Your bid of ${sats(viewerPending)} sats is waiting for the chain to confirm it.`
					: viewerPending > 0 && ended && (viewerPos.total ?? 0) === 0
						? 'The chain did not confirm your bid before the lot closed.'
						: leader?.bidder === viewer
							? won
								? 'You won this lot.'
								: ended
									? 'You held the top position.'
									: 'You hold the top position.'
							: `Your position: ${sats(viewerPos.total)} sats.`

	// The step the ladder suggests is the chain's own required raise when the
	// params have been read and a top is known; otherwise `null` (the ladder's
	// 5% fallback). It is a suggestion — the floor and every position-to-delta
	// conversion are the check's.
	const ladderStep =
		model.topBidTotal !== null && model.minIncrementBps !== null ? arenaRequiredRaise(model.topBidTotal, model.minIncrementBps) : null
	const ladder = bid === null ? [] : arenaLadder(bid.check, ladderStep)
	const hardBlocked = bid !== null && bid.blockedReason !== null
	// Closed for good: the controls would offer nothing, so only the reason shows.
	// Other blocks (sign in, own lot) keep the controls visible but inert.
	const closedForGood = bid !== null && (bid.blockedReason === 'ended' || bid.blockedReason === 'concluded')
	// A submission that is still moving owns the field: the value it retained is
	// the position that bid is raising, so the controls stay inert and no floor or
	// validation copy may be computed against it.
	const terminal = bid === null || isTerminalSubmission(bid.submission.phase)
	const judge = bid !== null && bid.dirty && terminal
	const controlsDisabled = bid === null || hardBlocked || bid.pending || !terminal
	const submitDisabled = controlsDisabled || bid.check === null || !bid.check.allowed
	const signInToBid = bid !== null && bid.blockedReason === 'no-wallet' && bid.onSignIn !== undefined ? bid.onSignIn : null
	const invalidCopy =
		bid !== null && judge && bid.check !== null && !bid.check.allowed && !hardBlocked ? bidBlockedCopy(bid.check.reason, bid.check) : null
	const line = bid === null ? null : submissionLine(bid.submission)
	const stepper = bid === null ? null : bidSubmissionStepper(bid.submission)
	const next = ladder[0] ?? null
	const maxPos = leader?.total ?? 0

	const tickerItems = (pass: string) =>
		rows.length > 0
			? rows.slice(0, 12).map((r) => (
					<span key={`${pass}${r.eventId}`}>
						{name(r.bidder)} bid <b>{r.amount === null ? 'an unreadable amount' : `${sats(r.amount)} sats`}</b> ·{' '}
						{arenaAgo(r.createdAt, now)}
					</span>
				))
			: [
					<span key={`${pass}a`}>
						Lot <b>{model.d}</b>
					</span>,
					<span key={`${pass}b`}>
						Starting bid <b>{model.startingBid === null ? 'not stated' : `${sats(model.startingBid)} sats`}</b>
					</span>,
					<span key={`${pass}c`}>Escrow in Cashu ecash</span>,
					<span key={`${pass}d`}>
						{relayHealth.total > 0 ? `${relayHealth.answered} of ${relayHealth.total} relays answered` : 'Relays not read'}
					</span>,
				]

	return (
		<div
			className="arn"
			data-slot="arena-lot"
			data-state={status}
			data-phase={live ? 'live' : unaccepted ? 'unaccepted' : 'ended'}
			data-accepted={model.acceptance.accepted ? 'true' : 'false'}
		>
			<div className="arn-wrap">
				<div className="arn-ticker" aria-hidden="true">
					<div className="arn-ticker__track">
						{tickerItems('a')}
						{tickerItems('b')}
					</div>
				</div>

				<header className="arn-head">
					<div style={{ minWidth: 0 }}>
						<div className="arn-tags">
							<LiveBadge live={live} />
							{backHref !== null && (
								<UiLink className="arn-tag" href={backHref} style={{ textDecoration: 'none' }}>
									← All lots
								</UiLink>
							)}
							<span className="arn-tag">Lot {model.d}</span>
							<span className="arn-tag">{modeTag}</span>
							{model.validatorCount > 0 && <span className="arn-tag">{model.validatorCount} validators</span>}
							{model.divergent && <span className="arn-tag arn-tag--note">Relays disagree on the verdict</span>}
						</div>
						<h1 className="arn-title" data-testid="arena-lot-title">
							{model.title ?? model.d}
						</h1>
					</div>
					<div className="arn-seller" data-testid="arena-lot-seller">
						{sellerIdentity ?? (
							<>
								{avatar(model.seller)}
								<span>
									<b>{shortKey(model.seller)}</b>
									<small>Seller</small>
								</span>
							</>
						)}
					</div>
				</header>

				{!model.acceptance.accepted && (
					<p className="arn-blocked" role="alert" data-testid="arena-lot-acceptance" data-accepted="false">
						{acceptanceNotice}
					</p>
				)}

				<div className="arn-grid">
					<section className="arn-panel" aria-label="Lot media">
						<LotGallery key={model.coordinate} media={lotGalleryOf(model)} title={model.title} live={live} />
						<div className="arn-strip">
							<span>Signed listing</span>
							<span>·</span>
							<span>
								{model.relayCount} relay{model.relayCount === 1 ? '' : 's'}
							</span>
							{model.versions > 1 && (
								<>
									<span>·</span>
									<span>{model.versions} versions</span>
								</>
							)}
						</div>
					</section>

					<section className="arn-panel arn-core" id="arn-bid" aria-label="Bidding">
						<div className={`arn-ring${urgent ? ' is-urgent' : ''}${ended ? ' is-ended' : ''}`} data-testid="arena-lot-ring">
							<svg viewBox="0 0 200 200" aria-hidden="true">
								<circle cx="100" cy="100" r="88" className="arn-ring__bg" />
								<circle
									cx="100"
									cy="100"
									r="88"
									className="arn-ring__fg"
									style={
										{ strokeDasharray: ARENA_RING_LENGTH, strokeDashoffset: arenaRingOffset(remaining, model.durationSec) } as CSSProperties
									}
								/>
							</svg>
							<div className="arn-ring__inner">
								<div className={clock.length > 5 ? 'arn-ring__time is-long' : 'arn-ring__time'} data-testid="arena-lot-clock">
									{clock}
								</div>
								<div className="arn-label">{ringLabel}</div>
							</div>
						</div>

						<div className="arn-price">
							<div className="arn-label">{priceLabel}</div>
							<div className="arn-price__num" data-testid="arena-lot-price">
								{priceValue === null ? 'not stated' : sats(priceValue)}
								{priceValue !== null && <small>sats</small>}
							</div>
							<div className="arn-leader">
								{leader !== null ? (
									<>
										<span className="arn-crown" aria-hidden="true">
											♛
										</span>
										<b>{name(leader.bidder)}</b>
										<span className="arn-muted">{won ? 'won this lot' : ended ? 'held the top position' : 'holds the top position'}</span>
									</>
								) : (
									<span className="arn-muted">
										{ended
											? hasBids
												? 'No bid was confirmed by the chain'
												: 'No bids were read'
											: positionsUnknown
												? 'The top position is not known'
												: hasBids
													? 'Bids are waiting for the chain to confirm them'
													: 'No bids yet. Open the arena.'}
									</span>
								)}
							</div>
							{viewerLine !== null && (
								<div className="arn-muted" style={{ marginTop: 4 }} data-testid="arena-lot-viewer-line">
									{viewerLine}
								</div>
							)}
						</div>

						{bid !== null && hardBlocked && bid.blockedReason !== null && (
							<p className="arn-blocked" data-testid="arena-lot-blocked">
								{bidBlockedCopy(bid.blockedReason, bid.check ?? { minimum: null, ownPosition: null })}
							</p>
						)}

						{bid !== null && !closedForGood && (
							<>
								<div className="arn-ladder" data-testid="arena-lot-ladder">
									{ladder.length === 0
										? (['Next', 'Jump', 'Big move'] as const).map((label) => (
												<button key={label} type="button" disabled>
													<small>{label}</small>
													<b>–</b>
												</button>
											))
										: ladder.map((step) => (
												<button
													key={step.key}
													type="button"
													className={String(step.target) === bid.amountInput.trim() ? 'is-on' : undefined}
													disabled={controlsDisabled}
													onClick={() => bid.onAmountChange(String(step.target))}
													aria-label={`${step.label}: reach position ${sats(step.target)} sats, publishing ${sats(step.delta)} sats`}
													data-publishes={step.delta}
													data-reaches={step.target}
												>
													<small>{step.label}</small>
													<b>{sats(step.target)}</b>
													<em className="arn-ladder__reaches">→ adds {sats(step.delta)} sats</em>
												</button>
											))}
								</div>

								<form
									className="arn-custom"
									onSubmit={(e) => {
										e.preventDefault()
										if (!submitDisabled) bid.onSubmit()
									}}
								>
									<label className="arn-amount" data-invalid={invalidCopy !== null && bid.amountInput.trim() !== ''}>
										<input
											value={bid.amountInput}
											placeholder={formatPrefill(bid.prefill) !== '' ? formatPrefill(bid.prefill) : undefined}
											onChange={(e) => bid.onAmountChange(e.target.value)}
											inputMode="numeric"
											autoComplete="off"
											disabled={controlsDisabled}
											aria-label="Bid amount in sats"
											aria-describedby="arn-floor"
											data-testid="arena-lot-amount"
										/>
										<span>sats</span>
									</label>
									{signInToBid !== null ? (
										<button className="arn-btn" type="button" onClick={signInToBid} data-testid="arena-lot-place">
											{bidButtonLabel(bid.blockedReason, bid.check, bid.pending)}
										</button>
									) : (
										<button className="arn-btn" type="submit" disabled={submitDisabled} data-testid="arena-lot-place">
											{bidButtonLabel(bid.blockedReason, bid.check, bid.pending)}
										</button>
									)}
								</form>

								{judge && (
									<p className="arn-floor" id="arn-floor">
										{bidFloorLabel(model, bid.check)}
									</p>
								)}
								{invalidCopy !== null && (
									<p className="arn-invalid" role="alert">
										{invalidCopy}
									</p>
								)}

								{!hardBlocked && next !== null && (
									<SwipeToBid
										label="Swipe to bid"
										position={next.target}
										adds={next.delta}
										disabled={controlsDisabled}
										onConfirm={() => bid.onSubmitAmount(String(next.target))}
									/>
								)}

								{stepper !== null && (
									<ol
										className="arn-steps"
										data-slot="arena-bid-stepper"
										data-active={stepper.active ?? 'none'}
										data-complete={stepper.complete ? 'true' : 'false'}
									>
										{stepper.steps.map((step, index) => (
											<li key={step.key} data-slot="arena-bid-step" data-step={step.key} data-status={step.status}>
												<span className={`arn-steps__dot is-${step.status}`} aria-hidden="true">
													{step.status === 'active' ? (
														<span className="arn-steps__spin" role="progressbar" aria-label={`${step.label} in progress`} />
													) : step.status === 'done' ? (
														'✓'
													) : (
														index + 1
													)}
												</span>
												<span className="arn-steps__body">
													<b>{step.label}</b>
													<small>{step.detail}</small>
												</span>
											</li>
										))}
									</ol>
								)}

								{line !== null && (
									<div className="arn-status" role="status" data-tone={line.tone} data-phase={bid.submission.phase}>
										<p>
											<b>{line.title}</b>
										</p>
										<p>{line.detail}</p>
									</div>
								)}
							</>
						)}

						{/* The escrow sentence describes money this page can take from you.
						    A lot the chain has not accepted takes none, so it is not shown
						    there — the banner above states the gate in its place. */}
						{!unaccepted && <p className="arn-note">{ARENA_ESCROW_COPY}</p>}
					</section>

					<section className="arn-panel arn-feeds" aria-label="Activity">
						<div className="arn-tabs" role="tablist">
							{(
								[
									['bids', 'Bids'],
									['chat', 'Chat'],
									['chain', 'Chain'],
								] as const
							).map(([key, label]) => (
								<button
									key={key}
									type="button"
									role="tab"
									aria-selected={tab === key}
									onClick={() => setTab(key)}
									data-testid={`arena-lot-tab-${key}`}
								>
									{label} {key === 'bids' && <span>{model.bidCount}</span>}
								</button>
							))}
						</div>

						{tab === 'bids' && (
							<ol className="arn-pane" data-testid="arena-lot-bids">
								{rows.length === 0 && <li className="arn-empty">{ended ? 'No bids were read for this lot.' : 'The arena is quiet…'}</li>}
								{rows.map((r) => (
									<li key={r.eventId} className={r.eventId === topRowId ? 'arn-bid is-top' : 'arn-bid'}>
										{avatar(r.bidder)}
										<span className="arn-bid__name">
											{name(r.bidder)}
											{r.bidder === viewer && <em className="arn-pill arn-pill--you">you</em>}
											{r.refunded && (
												<em className="arn-pill" title={refundReceiptLabel(model.refundsByBid[r.eventId]!)}>
													refunded
												</em>
											)}
											{admissionFactsSettled && r.state === 'unconfirmed' && (
												<em className="arn-pill" title="No chain admission fact (arena.bidadmit.v1) names this bid yet.">
													{ended ? 'not confirmed' : 'pending'}
												</em>
											)}
											{r.state === 'refused' && (
												<em className="arn-pill" title={model.bidRefusals[r.eventId]!.reason}>
													refused
												</em>
											)}
										</span>
										<span className="arn-bid__amt">{r.value === null ? 'unreadable' : sats(r.value)}</span>
										<time>{arenaAgo(r.createdAt, now)}</time>
									</li>
								))}
								{model.bidsWithoutAmount > 0 && (
									<li className="arn-empty">
										{model.bidsWithoutAmount} bid{model.bidsWithoutAmount === 1 ? '' : 's'} had no readable amount, so positions may be
										incomplete.
									</li>
								)}
							</ol>
						)}

						{tab === 'chat' && (
							<div className="arn-pane" data-testid="arena-lot-chat">
								{chat ?? (
									<p className="arn-empty">
										Lot chat is not connected on this server yet. Bids, receipts and verdicts are the live record for now.
									</p>
								)}
							</div>
						)}

						{tab === 'chain' && (
							<ol className="arn-pane" data-testid="arena-lot-chain">
								{chainClockLabel !== null && (
									<li className="arn-chain">
										<b>Chain clock</b>
										<small>{chainClockLabel}</small>
									</li>
								)}
								<li className="arn-chain">
									<b>Relays</b>
									<small>
										{relayHealth.total > 0 ? `${relayHealth.answered} of ${relayHealth.total} answered` : 'none configured'}
										{status === 'settled' ? '' : ' · still reading'}
									</small>
								</li>
								<li
									className="arn-chain"
									data-testid="arena-lot-chain-acceptance"
									data-accepted={model.acceptance.accepted ? 'true' : 'false'}
								>
									<b>Chain acceptance</b>
									<small>{acceptanceNotice}</small>
								</li>
								{model.settleReceipt !== null && (
									<li className="arn-chain">
										<b>Settled</b>
										<small>{settleReceiptLabel(model.settleReceipt)}</small>
									</li>
								)}
								{model.receipts
									.filter((r) => r !== model.settleReceipt)
									.map((r) => (
										<li key={r.eventId} className="arn-chain">
											<b>
												{r.outcome === 'refund' ? 'Refund' : 'Settle'} · {r.total === null ? 'amount not stated' : `${sats(r.total)} sats`}
											</b>
											<small>
												height {r.height} · {shortKey(r.blockHash)}
											</small>
										</li>
									))}
								{model.receipts.length === 0 && <li className="arn-empty">Money receipts: {ARENA_NO_RECEIPT_LABEL}.</li>}
							</ol>
						)}
					</section>
				</div>

				<section className="arn-board" aria-label="Leaderboard">
					<div className="arn-board__head">
						<h2>Leaderboard</h2>
						<span className="arn-muted">Position per bidder: bids add up</span>
					</div>
					<ol>
						{positions.length === 0 && <li className="arn-empty">Nobody has a position yet.</li>}
						{positions.map((p, i) => {
							const ranked = p.total !== null && p.total > 0
							return (
								<li key={p.bidder} className={ranked && p.bidder === leader?.bidder ? 'arn-lb is-first' : 'arn-lb'}>
									<span className="arn-lb__rank">{ranked ? i + 1 : '–'}</span>
									{avatar(p.bidder)}
									<span className="arn-bid__name">
										{name(p.bidder)}
										{p.bidder === viewer && <em className="arn-pill arn-pill--you">you</em>}
										{p.pending > 0 && (
											<em className="arn-pill" title="Published, but the chain has not confirmed it yet.">
												{ended ? 'not confirmed' : 'pending'}
											</em>
										)}
									</span>
									<span className="arn-lb__bar">
										<i style={{ width: `${ranked && maxPos > 0 ? Math.max(4, ((p.total ?? 0) / maxPos) * 100) : 0}%` }} />
									</span>
									<span className="arn-lb__amt">
										{p.total === null ? ARENA_POSITION_UNKNOWN_LABEL : ranked ? sats(p.total) : `${sats(p.pending)} pending`}
									</span>
								</li>
							)
						})}
					</ol>
					<div className="arn-stats">
						<div>
							<b>{model.bidCount}</b>
							<span>bids</span>
						</div>
						<div>
							<b>{positions.length}</b>
							<span>bidders</span>
						</div>
						<div>
							<b>{model.validatorCount}</b>
							<span>validators with a verdict</span>
						</div>
						<div>
							<b>
								{relayHealth.answered}/{relayHealth.total}
							</b>
							<span>relays answered</span>
						</div>
					</div>
				</section>

				<section className="arn-about" aria-label="About this lot">
					<h2>About this lot</h2>
					{model.description !== null && model.description.trim() !== '' ? (
						model.description.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)
					) : (
						<p className="arn-muted">The seller published no description.</p>
					)}
					<dl className="arn-terms">
						<div>
							<dt>Starting bid</dt>
							<dd>{model.startingBid === null ? 'not stated' : `${sats(model.startingBid)} sats`}</dd>
						</div>
						<div>
							<dt>Minimum increment</dt>
							<dd>{model.minIncrement === null ? 'not stated' : `${sats(model.minIncrement)} sats`}</dd>
						</div>
						<div>
							<dt>Close</dt>
							<dd>{antisnipe ?? modeTag}</dd>
						</div>
						<div>
							<dt>Ends</dt>
							<dd>{model.endsAt === null ? 'not stated' : new Date(model.endsAt * 1000).toUTCString().replace(' GMT', ' UTC')}</dd>
						</div>
					</dl>
				</section>

				{verdicts !== undefined && verdicts !== null && <div className="arn-verdicts">{verdicts}</div>}

				<div className="arn-sticky" data-testid="arena-lot-sticky">
					<div>
						<b>{priceValue === null ? 'not stated' : `${sats(priceValue)} sats`}</b>
						<span className="arn-sticky__time">{unaccepted ? 'Not accepted' : ended ? 'Closed' : clock}</span>
					</div>
					{live && bid !== null && !hardBlocked && next !== null ? (
						<a
							className="arn-btn"
							href="#arn-bid"
							style={{ textDecoration: 'none' }}
							onClick={() => bid.onAmountChange(String(next.target))}
						>
							Bid {sats(next.target)}
						</a>
					) : signInToBid !== null ? (
						<button className="arn-btn" type="button" onClick={signInToBid}>
							{bidButtonLabel(bid?.blockedReason ?? null, bid?.check ?? null, false)}
						</button>
					) : (
						<button className="arn-btn" type="button" disabled>
							{bid === null
								? unaccepted
									? 'Not accepted by the chain'
									: 'Bidding closed'
								: bidButtonLabel(bid.blockedReason, bid.check, false)}
						</button>
					)}
				</div>
			</div>
			{bid?.depositModal}
		</div>
	)
}
