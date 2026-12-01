import type { Ref } from 'react'
import { formatSats } from '@sdk/commerce/payments/display'
import { Button } from '../primitives/button'
import { Notice, type NoticeTone } from '../shared/notice'
import { cn } from '../utils/cn'

/**
 * `v4v-claim-view.tsx` — the panel a V4V **recipient** uses to redeem its share
 * of a settled lot.
 *
 * A V4V recipient is a third party who never bid: nothing in the bidder/seller
 * sweeps pays it, so before this panel existed the money sat in a carrier no
 * surface mentioned. The panel is the last, purely presentational step of the
 * recipient's claim: the read (`v4vClaimDiscovery.ts`) and the money movement
 * (`useV4vClaim.ts`) are done and tested, and the host wiring
 * (`useV4vLotClaim.ts`) decides **whether** the viewer is a recipient, reads the
 * carriers once, and hands the result down.
 *
 * ## What it renders
 *
 * - `reading` — the host is reading the auction's settlement carriers.
 * - `claimable` — at least one carrier holds a proof locked to this wallet; the
 *   owed figure and an enabled Claim button.
 * - `nothing` — no carrier holds a share yet (not settled, or not published), or
 *   the carriers could not be read. The same sentence for both, because the
 *   panel cannot tell them apart and must not invent a verdict for either.
 * - `unavailable` — the host could not establish the auction's mint, so no claim
 *   can run at all; the host's canonical `mint-unreachable` copy says why.
 *
 * The amount shown is the host's figure, never computed here: the host uses the
 * discovered legs once a carrier is read (exactly what Claim redeems) and the
 * chain's committed settle output before that. A non-recipient renders nothing
 * at all — the panel never guesses a share from an empty split.
 *
 * ## What it refuses to do
 *
 * - **No relays, no store, no wallet.** Every fact arrives as a prop; `onClaim`
 *   is the one callback. This is the `ui/AGENTS.md` boundary: a component is a
 *   pure function of props.
 * - **No second notification or button style.** The outcome is the shared
 *   `Notice` with a tone the host derived from the outcome's own name, and the
 *   action is the shared `Button` the bid panel already uses.
 * - **No auto-retry.** Once the host reports a terminal outcome (`claimed` /
 *   `receive-refused`) `canClaim` is false and the button is disabled; a second
 *   claim of the same move is refused by the mint, so the panel does not invite
 *   one.
 */

/**
 * The states a recipient's panel can be in, as the host last read them.
 * `nothing` is deliberately one state: a carrier that has not been published and
 * a relay that could not be read both mean "no claimable leg was read".
 * `unavailable` is the host's own failure to establish the mint — no claim can
 * run at all, so the panel does not pretend the carriers were read.
 */
export type V4vClaimPanelState = 'reading' | 'claimable' | 'nothing' | 'unavailable'

/** The canonical outcome copy and its tone, derived by the host from `v4vClaimOutcomeMessage`. */
export interface V4vClaimPanelOutcome {
	message: string
	tone: NoticeTone
}

export interface V4vClaimPanelProps {
	/** Whether the viewer is a recipient of this lot. `false` renders nothing. */
	recipient: boolean
	/** The share state, from the host's `discover()`. */
	state: V4vClaimPanelState
	/** Sats owed: the discovered legs, or the chain's committed output before a carrier is read. */
	amount: number | null
	/** A claim is in flight. */
	claiming: boolean
	/** The Claim affordance is usable (a host exists, nothing is in flight, no terminal outcome). */
	canClaim: boolean
	/** The last outcome, already rendered to canonical copy by the host; `null` before the first claim. */
	outcome: V4vClaimPanelOutcome | null
	/** Runs the claim. The host owns idempotence; this is called at most once per enabled press. */
	onClaim: () => void
	className?: string
	ref?: Ref<HTMLElement>
}

function stateLine(state: V4vClaimPanelState): string {
	switch (state) {
		case 'reading':
			return 'Reading the auction’s settlement carriers…'
		case 'claimable':
			return 'A settlement carrier holds a share locked to this wallet.'
		case 'nothing':
			return 'Nothing to claim yet: no settlement carrier holds a share locked to this wallet.'
		case 'unavailable':
			return 'This share cannot be claimed right now.'
	}
}

/**
 * The recipient's claim panel. Renders nothing for a viewer the host did not
 * qualify as a recipient of this lot's committed split.
 */
export function V4vClaimPanel({ recipient, state, amount, claiming, canClaim, outcome, onClaim, className, ref }: V4vClaimPanelProps) {
	if (!recipient) return null

	return (
		<section
			ref={ref}
			data-slot="v4v-claim-panel"
			data-state={state}
			className={cn('space-y-3 rounded-xl border border-border-default bg-surface-sunken/40 p-4', className)}
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-xs font-semibold uppercase tracking-[0.18em] text-text-mid">Your V4V share</p>
				{amount !== null && (
					<p data-slot="v4v-claim-amount" className="text-[10px] text-text-mid opacity-80">
						{formatSats(amount)} sats
					</p>
				)}
			</div>

			<p data-slot="v4v-claim-state" className="text-sm text-text-high">
				{stateLine(state)}
			</p>

			<Button type="button" onClick={onClaim} disabled={!canClaim}>
				{claiming ? 'Claiming…' : amount === null ? 'Claim' : `Claim ${formatSats(amount)} sats`}
			</Button>

			{outcome !== null && (
				<Notice tone={outcome.tone} compact>
					{outcome.message}
				</Notice>
			)}
		</section>
	)
}
