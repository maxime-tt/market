/**
 * `create-stepper.tsx` — the create form's **acceptance** stepper: what happened
 * to a just-published create (kind 1440), step by step.
 *
 * ## Why the form needs this at all
 *
 * A relay ACK is storage, not acceptance. The chain accepts a create by
 * publishing its own **create-admission** fact (`arena.createadmit.v1`, kind
 * 1449), and until that fact is read the app does not follow the lot at all
 * (`arenaAuctionRead.ts` `isFollowedAuction`). So the form cannot navigate on an
 * ACK and call the create listed: it has to say, in order, what is known —
 * the relays took the signed event, then the chain accepted it, or the chain
 * refused it in its own words, or neither has arrived yet. That last state is
 * *still reading*, never "accepted" and never "refused"
 * (`notes/DECISION-2026-11-18-refused-bids-are-not-committed.md` is the same
 * rule for bids).
 *
 * ## The shape it mirrors
 *
 * `ArenaBidSubmissionState` / `bidSubmissionStepper`
 * (`ui/auction/arena/bid-panel.tsx`) plus its pure transition helper
 * `nextPublishedBidState` (`sdk/commerce/auctions/arena/arenaBidPublish.ts`):
 * a discriminated union of states, a derivation that maps one state to the
 * steps to render, and a presenter that only shows what the derivation
 * concluded. The transition helper lives in the sdk, next to the
 * publish path (`arenaAuctionCreate.ts` `nextCreateAcceptanceState`),
 * for the same reason the bid's does.
 *
 * ## Each step rests on its own fact
 *
 * - **publish** — at least one relay ACKed the signed event (nothing before
 *   that lights it);
 * - **accept** — the chain's `arena.createadmit.v1` fact names this lot's
 *   coordinate. An ACK, a timeout and a read that has not settled never reach
 *   it. A kind-1450 refusal **fails** it, with the chain's reason verbatim.
 *
 * Props-only: no relay, no signer, no promise (`ui/AGENTS.md`).
 */

import { cn } from '../../utils/cn'
import type { ArenaCreateAcceptanceState, ArenaCreatePublishedFacts } from '@sdk/commerce/auctions/arena'
import { createRefusalLabel } from './model'

// =========================================================================
// The stepper
// =========================================================================

/** The two steps, in the order they happen. */
export const ARENA_CREATE_STEP_KEYS = ['publish', 'accept'] as const

export type ArenaCreateStepKey = (typeof ARENA_CREATE_STEP_KEYS)[number]

/** A step's status: done (its own fact holds), active (in progress), pending, or failed. */
export type ArenaCreateStepStatus = 'done' | 'active' | 'pending' | 'failed'

export interface ArenaCreateStep {
	key: ArenaCreateStepKey
	/** The word the step is named by. */
	label: string
	status: ArenaCreateStepStatus
	/** The one sentence this step states about itself, from its own fact only. */
	detail: string
}

export interface ArenaCreateStepper {
	steps: ArenaCreateStep[]
	/** The step in progress (the one to animate), or `null` when none is. */
	active: ArenaCreateStepKey | null
	/** True only when both steps are done — the one state in which the chain has accepted. */
	complete: boolean
}

const STEP_LABELS: Record<ArenaCreateStepKey, string> = {
	publish: 'Relay publish',
	accept: 'Chain acceptance',
}

const ACCEPT_ACTIVE_DETAIL =
	'Waiting for the chain’s create-admission fact (arena.createadmit.v1) naming this listing. A relay ACK is not acceptance.'

/**
 * The stepper for one submission. Every status comes from the state's own fact
 * for that step: an ACK lights `publish` and nothing else, and `accept` is
 * `done` **only** in `accepted` — the one phase a `arena.createadmit.v1` fact
 * produced. `refused` fails `accept` (the chain said no, in its words), and
 * `published` leaves it `active`, which is *still reading*.
 */
export function createAcceptanceStepper(state: ArenaCreateAcceptanceState): ArenaCreateStepper {
	const step = (key: ArenaCreateStepKey, status: ArenaCreateStepStatus, detail: string): ArenaCreateStep => ({
		key,
		label: STEP_LABELS[key],
		status,
		detail,
	})

	switch (state.phase) {
		case 'published':
			return {
				steps: [step('publish', 'done', publishDetail(state)), step('accept', 'active', ACCEPT_ACTIVE_DETAIL)],
				active: 'accept',
				complete: false,
			}
		case 'accepted':
			return {
				steps: [
					step('publish', 'done', publishDetail(state)),
					step('accept', 'done', `The chain accepted this listing at height ${state.acceptedHeight.toLocaleString()}.`),
				],
				active: null,
				complete: true,
			}
		case 'refused':
			return {
				steps: [step('publish', 'done', publishDetail(state)), step('accept', 'failed', createRefusalLabel(state.reason))],
				active: null,
				complete: false,
			}
	}
}

/** The publish step's sentence, from the ACK count it actually carries. */
function publishDetail(state: ArenaCreatePublishedFacts): string {
	return `A relay acknowledged the signed create (${state.acceptedBy.length} of ${state.totalRelays}). That is storage, not acceptance.`
}

// =========================================================================
// The presenter
// =========================================================================

/**
 * The steps, as the form shows them. It decides no fact — it renders what
 * {@link createAcceptanceStepper} concluded, and states the active and complete
 * steps in data attributes so a test (and a stylesheet) can tell them apart.
 *
 * The step in progress carries an animated indicator (`animate-spin`) in place
 * of its number, the same one {@link BidStepper} uses so the circle keeps its
 * `h-6 w-6` rhythm. A hairline rail joins one step's circle to the next so the
 * two read as one sequence rather than two unrelated rows.
 */
export function CreateAcceptanceStepper({ stepper }: { stepper: ArenaCreateStepper }) {
	return (
		<ol
			className="flex flex-col gap-3"
			data-slot="arena-create-stepper"
			data-active={stepper.active ?? 'none'}
			data-complete={stepper.complete ? 'true' : 'false'}
		>
			{stepper.steps.map((step, index) => (
				<li
					key={step.key}
					className="relative flex items-start gap-3"
					data-slot="arena-create-step"
					data-step={step.key}
					data-status={step.status}
				>
					{index < stepper.steps.length - 1 ? (
						<span
							aria-hidden="true"
							data-slot="arena-create-step-rail"
							className="absolute left-3 top-6 -bottom-3 w-px -translate-x-1/2 bg-border-default"
						/>
					) : null}
					<span
						aria-hidden="true"
						className={cn(
							'relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors',
							step.status === 'done' && 'border-success bg-success-muted text-success-muted-foreground',
							step.status === 'active' && 'border-focus bg-focus/10 text-focus',
							step.status === 'failed' && 'border-error bg-error-muted text-error',
							step.status === 'pending' && 'border-border-default bg-surface-raised text-text-mid',
						)}
					>
						{step.status === 'active' ? (
							<span
								className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent"
								role="progressbar"
								aria-label={`${step.label} in progress`}
							/>
						) : step.status === 'done' ? (
							'✓'
						) : step.status === 'failed' ? (
							'✕'
						) : (
							index + 1
						)}
					</span>
					<span className="flex min-w-0 flex-col">
						<b className="text-sm text-text-high">{step.label}</b>
						<small className="text-xs text-text-mid">{step.detail}</small>
					</span>
				</li>
			))}
		</ol>
	)
}
