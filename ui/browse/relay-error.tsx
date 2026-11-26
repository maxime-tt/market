/**
 * browse/relay-error.tsx — Relay error and dead-search surfaces.
 *
 * Frame `X_kMCMIsAp__state-relay-error-1440.html`:
 * - Minimal indicator: "9 relays responded with 40 products"
 * - Details chip: ALWAYS on screen, "Details" plus the failed / not-asked counts
 * - Popover (on expand): per-relay rows grouped Answered / Failed / Not asked,
 *   each stating its counts or the reason it did not answer, then the disclosure
 *   of what could not be verified at all; Escape and an outside press dismiss it
 * - Dead-search panel: left-accented error bar with retry
 */

import type { FC } from 'react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../utils/cn'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface RelayDetail {
	/** Relay URL (truncated for display; the full URL is the row's `title`). */
	relay: string
	/**
	 * How the relay ended the read: `answered` (EOSE), `failed` (errored or
	 * missed EOSE) or `skipped` (hinted but never dialed). Rendered as the row's
	 * state word, and grouped under Answered / Failed / Not asked.
	 */
	state: 'answered' | 'failed' | 'skipped'
	/** Why a `failed` / `skipped` relay is not `answered`. */
	reason?: string
	/** Coordinates this relay was asked for (absent on an older service). */
	asked?: number
	/** Delivered products this relay is a source of (absent on an older service). */
	products?: number
}

/**
 * The listings the read could not show as results — the counts the popover
 * discloses.
 *
 * Kept as numbers, not a list: the popover states the split, the footnote (in
 * the results grid) states the listings themselves. Absent when the read states
 * nothing, in which case the popover omits the disclosure line entirely —
 * "every result was delivered" is a claim, never a default.
 *
 * The FOUR sources are counted apart because they are four different facts, and
 * the words must say which — a listing the INDEX confirmed gone is not a listing
 * "on a relay we could not ask". `total` is the whole set and must equal their
 * sum.
 */
export interface RelayUnverified {
	/** Listings not shown as results, whatever the source. */
	total: number
	/** Confirmed gone by the index's own mark (the index walked the listing's own relays). */
	index: number
	/**
	 * The OLDEST check time in the `index` group, ms since the epoch — the claim's
	 * expiry, and the most conservative time to state about a group: no entry in
	 * it is fresher than this.
	 */
	indexCheckedAt?: number
	/** Withdrawn, or not on any relay that ANSWERED. */
	absent: number
	/** On a relay the read asked and could not get an answer from. */
	unknown: number
	/** No relay was dialed for it at all. */
	noReachableRelay: number
}

/**
 * Why ONE listing is unavailable, as the footnote and the disclosure word it.
 * The read's three reasons, plus the index's own mark.
 */
export type UnavailableVerdict = 'index' | 'absent' | 'unknown' | 'no_reachable_relay'

/** A source as the two surfaces state it: a verdict, and — for the index's own mark — when it was checked. */
export interface UnavailableSourceLike {
	verdict: UnavailableVerdict
	checkedAt?: number
}

/**
 * A check time as the claim's own expiry, stated in UTC.
 *
 * WHY UTC rather than the visitor's locale: the sentence is the same on every
 * runner and every machine, so a test can assert it and two readers of the same
 * page cannot read two different times. `YYYY-MM-DD HH:MM UTC` is unambiguous.
 */
function formatCheckedAt(ms: number | undefined): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'time unknown'
	const iso = new Date(ms).toISOString()
	return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

/**
 * The words for ONE listing's absence from the results, in the read's own
 * vocabulary — never a fourth reason, and never one word for two facts.
 *
 * The index's own verdict is a claim with a time and says so; the read's three
 * reasons say what the read did or could not do.
 */
export function unavailableSourceLabel(source: UnavailableSourceLike): string {
	// An exhaustive switch on the CLOSED union: a fifth verdict is a type error
	// here, never a silent mislabel.
	switch (source.verdict) {
		case 'index':
			return `confirmed gone from every relay that answered (checked ${formatCheckedAt(source.checkedAt)})`
		case 'absent':
			return 'withdrawn, or not on any relay that answered'
		case 'unknown':
			return 'on a relay we could not ask'
		case 'no_reachable_relay':
			return 'no reachable relay'
	}
}

export interface RelayIndicatorProps {
	/** Total relays that responded. */
	responded: number
	/** Total products received. */
	totalProducts: number
	/** Per-relay breakdown for the expanding detail. */
	relays?: readonly RelayDetail[]
	/** What the read could not verify, for the popover's disclosure line. */
	unverified?: RelayUnverified
	/**
	 * The read is still in flight. The indicator then states the search as
	 * *fetching* — "Searching relays…", or the partial count — instead of
	 * announcing "0 relays responded with 0 products" about a query that has
	 * not finished answering. It is always the caller's read state: the
	 * component never guesses one.
	 */
	loading?: boolean
	/**
	 * The read stopped before it reached a verdict (its deadline tripped, or the
	 * stream ended without one). The products are what ARRIVED, not an answer,
	 * so the indicator states the interruption and never the verdict sentence —
	 * "N relays responded with M products" is unreachable from here by
	 * construction, not by convention.
	 */
	incomplete?: boolean
	/**
	 * What the count counts. The results grid leaves it at `products`; the
	 * seller profile reads `products from this seller`, so the sentence stays
	 * true about the read it summarises.
	 */
	productsLabel?: string
	/** Extra classes for the root. */
	className?: string
}

export interface DeadSearchErrorProps {
	/** Total relays contacted. */
	totalRelays: number
	/** Relays that did not reach EOSE. */
	pendingCount: number
	/** Suggestion text. */
	message?: string
	/** Retry callback. */
	onRetry?: () => void
	/** Extra classes. */
	className?: string
}

// ---------------------------------------------------------------------------
// Relay indicator — minimal line + expanding popover
// ---------------------------------------------------------------------------

/**
 * The three relay states, in the order the popover groups them, with the words
 * the UI uses for each.
 *
 * `skipped` reads `Not asked`, NOT "Unreachable": measured live, eleven relays
 * were grouped "unreachable" that had merely lost the relay BUDGET (they answer
 * fine in other searches). The state means the read never dialed them, and the
 * group says exactly that.
 */
const RELAY_GROUPS = [
	{ state: 'answered', heading: 'Answered', word: 'answered', dot: 'bg-fill-ink' },
	{ state: 'failed', heading: 'Failed', word: 'failed', dot: 'bg-fill-accent' },
	{ state: 'skipped', heading: 'Not asked', word: 'not asked', dot: 'bg-text-mid' },
] as const satisfies ReadonlyArray<{ state: RelayDetail['state']; heading: string; word: string; dot: string }>

/**
 * The disclosure's own words, in ONE place.
 *
 * The popover's line and the results footnote's line must read IDENTICALLY, so
 * both render what this returns: the read's own fact first, then the per-source
 * split.
 *
 * WHY the first line is "were not shown as results" rather than "were not
 * delivered by any relay": the set now UNIONs the read's own undelivered rows
 * with listings the INDEX had already confirmed gone. "not delivered by any
 * relay" is FALSE about a mark-driven entry — the index did ask relays, and they
 * answered — so the shared total states only what is true of both, and the split
 * lines below carry the source of each.
 */
export function unavailableDisclosureLines(unverified: RelayUnverified): string[] {
	if (unverified.total === 0) return ['Every result was delivered by a relay']
	const lines = [
		`${unverified.total.toLocaleString()} listing${unverified.total === 1 ? '' : 's'} ${
			unverified.total === 1 ? 'was' : 'were'
		} not shown as results`,
	]
	// The index's own claim first: it is the strongest one, and it carries its time.
	if (unverified.index > 0)
		lines.push(
			`${unverified.index.toLocaleString()} confirmed gone from every relay that answered (checked ${formatCheckedAt(
				unverified.indexCheckedAt,
			)})`,
		)
	if (unverified.absent > 0) lines.push(`${unverified.absent.toLocaleString()} withdrawn, or not on any relay that answered`)
	if (unverified.unknown > 0) lines.push(`${unverified.unknown.toLocaleString()} on a relay we could not ask`)
	if (unverified.noReachableRelay > 0) lines.push(`${unverified.noReachableRelay.toLocaleString()} no reachable relay`)
	return lines
}

/**
 * Relay indicator: the read's relay state, always present.
 *
 * Its one job is to never lie about a query. "N relays responded with M
 * products" is a **verdict**, and a verdict is only true once the read has
 * finished — so while `loading` the line states the search as in flight
 * ("Searching relays…", or "2 of 5 relays responded · 12 products so far"), and
 * a zero-verdict is never printed about a query still running. A read that
 * stopped before its verdict (`incomplete`) states the interruption instead;
 * the verdict sentence is not reachable from either branch. Once the counts
 * are known they stay on screen; the per-relay breakdown (which relay answered,
 * which failed, which the budget never asked) is behind the `Details` chip.
 *
 * The chip is ALWAYS on screen — the popover is the read's only full account of
 * itself — and when a relay did not answer it appends the two counts as muted
 * text ("Details · 3 failed · 8 not asked"), never as the whole label and never
 * as one word for two different facts. A failing relay is NORMAL: results are
 * kept, and the details are on demand.
 */
export const RelayIndicator: FC<RelayIndicatorProps> = ({
	responded,
	totalProducts,
	relays = [],
	unverified,
	loading = false,
	incomplete = false,
	productsLabel = 'products',
	className,
}) => {
	const [expanded, setExpanded] = useState(false)
	const rootRef = useRef<HTMLDivElement | null>(null)

	// The caller may state a responded count without a per-relay list; the
	// larger of the two is the only total that cannot undercount.
	const totalRelays = Math.max(relays.length, responded)
	// The two ways a relay did not answer are DIFFERENT facts (a failure vs the
	// relay budget skipping it), so the chip states them apart, and only when
	// they exist. While the read runs there is no split to make yet — everything
	// unanswered is simply pending.
	const failedCount = relays.filter((relay) => relay.state === 'failed').length
	const notAskedCount = relays.filter((relay) => relay.state === 'skipped').length
	const unansweredCount = totalRelays - responded

	// Dismissal is the popover's own business: Escape closes it, and so does a
	// press anywhere outside. Neither listener exists while it is closed, so a
	// page with no popover open pays nothing.
	useEffect(() => {
		if (!expanded) return
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') setExpanded(false)
		}
		const onPointerDown = (event: Event) => {
			const node = rootRef.current
			if (node && event.target instanceof Node && !node.contains(event.target)) setExpanded(false)
		}
		document.addEventListener('keydown', onKeyDown)
		document.addEventListener('pointerdown', onPointerDown)
		return () => {
			document.removeEventListener('keydown', onKeyDown)
			document.removeEventListener('pointerdown', onPointerDown)
		}
	}, [expanded])

	const products = totalProducts.toLocaleString()

	return (
		<div
			ref={rootRef}
			data-slot="relay-indicator"
			data-testid="widget-relay-indicator"
			data-state={loading ? 'fetching' : incomplete ? 'incomplete' : 'settled'}
			className={cn(
				'flex',
				'items-center',
				'gap-2.5',
				'text-xs',
				'leading-none',
				'text-text-mid',
				'font-variant-numeric-tabular-nums',
				// The indicator's OWN stacking context, ABOVE the results grid: a card's
				// overlay and tools are `z-10` (`ui/browse/product-card.tsx`) and the grid
				// comes later in the DOM, so an equal z-index would paint the popover UNDER
				// the cards (measured live). `z-30` wins over the grid's `z-10`; the popover
				// keeps its own `z-10` INSIDE this context.
				'relative',
				'z-30',
				className,
			)}
		>
			{/* Status dot — pulses while the read is in flight */}
			<div
				data-slot="status-dot"
				className={cn('size-[7px] rounded-full flex-none', loading ? 'bg-text-mid animate-pulse' : 'bg-fill-ink')}
				aria-hidden="true"
			/>

			{/* Summary line — a verdict only once the read has settled */}
			<span>
				{loading && totalRelays === 0 ? (
					<span data-slot="relay-fetching">Searching relays…</span>
				) : loading ? (
					<span data-slot="relay-fetching">
						{responded} of {totalRelays} relay{totalRelays === 1 ? '' : 's'} responded ·{' '}
						<b className="font-normal text-text-high">{products}</b> {productsLabel} so far
					</span>
				) : incomplete ? (
					<span data-slot="relay-incomplete">
						Search incomplete — <b className="font-normal text-text-high">{products}</b> {productsLabel} received before the read stopped
					</span>
				) : totalRelays === 0 ? (
					<span data-slot="relay-unreported">Relay detail unavailable for this search</span>
				) : (
					<>
						{responded} relay{responded !== 1 ? 's' : ''} responded with <b className="font-normal text-text-high">{products}</b>{' '}
						{productsLabel}
					</>
				)}
			</span>

			{/* Details chip — ALWAYS visible; the popover is the read's full account.
			    A relay that did not answer appends its count, never replaces the label. */}
			<button
				type="button"
				data-slot="relay-expand-chip"
				data-testid="widget-relay-indicator-chip"
				className={cn(
					'shrink-0',
					'flex',
					'items-center',
					'gap-1.5',
					'py-[3px]',
					'px-2.5',
					'border',
					'border-border-default',
					'rounded-full',
					'text-xs',
					'text-text-mid',
					'cursor-pointer',
					'transition-colors',
					'hover:text-text-high',
				)}
				aria-expanded={expanded}
				onClick={() => setExpanded((open) => !open)}
			>
				<span>Details</span>
				{loading
					? unansweredCount > 0 && (
							<span data-slot="relay-chip-count" className="text-text-mid">
								· {unansweredCount} pending
							</span>
						)
					: (failedCount > 0 || notAskedCount > 0) && (
							<span data-slot="relay-chip-count" className="text-text-mid">
								{failedCount > 0 && <> · {failedCount} failed</>}
								{notAskedCount > 0 && <> · {notAskedCount} not asked</>}
							</span>
						)}
				<svg
					className={cn('size-3', 'text-text-mid', 'transition-transform', expanded && 'rotate-180')}
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					aria-hidden="true"
				>
					{/* Points DOWN (collapsed) and, rotated, UP (expanded) — never a `>`. */}
					<path d="M6 9l6 6 6-6" />
				</svg>
			</button>

			{/* Popover — per-relay breakdown, then what could not be shown at all */}
			{expanded && (
				<div
					data-slot="relay-popover"
					data-testid="widget-relay-indicator-popover"
					className={cn(
						'absolute',
						'right-0',
						'top-full',
						'mt-1.5',
						// Never wider than the viewport (a phone must not clip the left
						// edge), and never taller than it: internal scroll, not overflow.
						'w-[min(392px,calc(100vw-2rem))]',
						'max-h-[min(70vh,420px)]',
						'overflow-y-auto',
						'z-10',
						'bg-surface-raised',
						'border',
						'border-border-strong',
						'rounded',
						'shadow-[var(--shadow-2)]',
						'p-3.5',
					)}
				>
					{/* Popover head — the same two numbers the footer states */}
					<div
						data-slot="pop-head"
						className={cn(
							'flex',
							'items-baseline',
							'justify-between',
							'gap-2.5',
							'pb-2',
							'border-b',
							'border-border-strong',
							'text-[10.5px]',
							'tracking-[0.14em]',
							'uppercase',
							'text-text-mid',
						)}
					>
						<span>Relay details</span>
						<span className="font-normal text-text-high text-[11.5px] tracking-normal">
							{totalRelays} relays · {products} {productsLabel}
						</span>
					</div>

					{/* One group per state, each row a relay's own line */}
					{RELAY_GROUPS.map((group) => {
						const groupRelays = relays.filter((r) => r.state === group.state)
						if (groupRelays.length === 0) return null

						return (
							<div key={group.state} data-slot="pop-group" data-state={group.state} className="mt-2">
								<div
									data-slot="pop-group-label"
									className={cn('text-[10.5px]', 'tracking-[0.14em]', 'uppercase', 'text-text-mid', 'mb-[2px]')}
								>
									{group.heading}
								</div>
								<div data-slot="pop-rows" className={cn('flex', 'flex-col')}>
									{groupRelays.map((relay, index) => (
										<div
											key={`${relay.relay}-${index}`}
											data-slot="pop-row"
											className={cn(
												'grid',
												'grid-cols-[minmax(0,1fr)_auto]',
												'items-center',
												'gap-2',
												'py-[5px]',
												index < groupRelays.length - 1 && 'border-b',
												'border-border-default',
											)}
										>
											<span className="min-w-0 text-text-high text-sm truncate" title={relay.relay}>
												{relay.relay}
											</span>
											<div data-slot="pop-status" className={cn('flex', 'items-center', 'gap-1.5', 'text-[11.5px]', 'text-text-mid')}>
												<div className={cn('size-[6px]', 'rounded-full', 'flex-none', group.dot)} />
												{relay.state === 'answered' ? (
													<>
														<span data-slot="pop-state">{group.word}</span>
														{typeof relay.asked === 'number' && (
															<span data-slot="pop-asked" className="tabular-nums">
																asked {relay.asked.toLocaleString()}
															</span>
														)}
														{typeof relay.products === 'number' && (
															<span data-slot="pop-products" className="tabular-nums">
																{relay.products.toLocaleString()} {relay.products === 1 ? 'product' : 'products'}
															</span>
														)}
													</>
												) : (
													/* A relay that did not answer states WHY, in place of the
													   counts it never produced; with no reason on the wire, the
													   state word is the honest fallback. */
													<span data-slot="pop-reason">{relay.reason ?? group.word}</span>
												)}
											</div>
										</div>
									))}
								</div>
							</div>
						)
					})}

					{/* Disclosure — the products that could not be shown, split by why.
					    The words come from `unavailableDisclosureLines`, the SAME helper
					    the results footnote renders, so the two can never drift. */}
					{unverified && (
						<div
							data-slot="pop-disclosure"
							className={cn('mt-2.5', 'pt-2', 'border-t', 'border-border-strong', 'text-[11.5px]', 'text-text-mid', 'leading-relaxed')}
						>
							{unavailableDisclosureLines(unverified).map((line, index) => (
								<div key={line} data-slot={index === 0 ? 'pop-disclosure-total' : 'pop-disclosure-split'}>
									{index === 0 ? <b className="font-normal text-text-high">{line}</b> : line}
								</div>
							))}
						</div>
					)}
				</div>
			)}
		</div>
	)
}

// ---------------------------------------------------------------------------
// Dead search error panel — shown only when the search is dead
// ---------------------------------------------------------------------------

/**
 * Compact error panel for the dead-search case.
 * The ONLY state that earns an error treatment: the search itself is dead.
 * Shown below the relay indicator when no products were received.
 */
export const DeadSearchError: FC<DeadSearchErrorProps> = ({
	totalRelays,
	pendingCount,
	message = 'All relays failed. Check your connection and try again.',
	onRetry,
	className,
}) => {
	return (
		<div
			data-slot="dead-search-error"
			data-testid="widget-dead-search-error"
			className={cn(
				'flex',
				'items-center',
				'gap-3.5',
				'mt-4',
				'p-3.5',
				'bg-surface-sunken',
				'border',
				'border-border-strong',
				'border-l-[3px]',
				'border-l-fill-accent',
				'rounded',
				className,
			)}
		>
			<svg
				className="size-4 flex-none text-text-mid"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				aria-hidden="true"
			>
				<path d="M12 9v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
			</svg>
			<div className="min-w-0 flex-1">
				<div className="text-[10.5px] tracking-[0.14em] uppercase text-text-mid">
					{totalRelays} relays contacted · {pendingCount} pending
				</div>
				<p className="mt-1 text-sm leading-relaxed text-text-high">{message}</p>
			</div>
			{onRetry && (
				<button
					type="button"
					data-slot="error-retry"
					data-testid="widget-dead-search-error-retry"
					className="shrink-0 h-9 px-4.5 rounded-full bg-fill-ink text-on-fill-ink text-sm font-medium cursor-pointer transition-colors hover:bg-fill-ink-hover"
					onClick={onRetry}
				>
					Retry
				</button>
			)}
		</div>
	)
}
