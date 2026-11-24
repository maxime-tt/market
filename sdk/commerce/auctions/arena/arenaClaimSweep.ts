/**
 * `arenaClaimSweep.ts` — the one place the claim **order** runs.
 *
 * The three claim behaviours already exist as separate modules: the anchored
 * receipt claim (`arenaReceiptClaims.ts`), the NUT-09 restore
 * (`arenaReceiptRestore.ts`) and the committed swap executor
 * (`arenaSettlementExecute.ts`). Each is pure planning plus one impure step of
 * its own. What none of them owns is the **decision of which one runs for a
 * move**, taken from the facts the wallet observed — and that is this module.
 *
 * For every observed move it evaluates `nextArenaClaimStrategy` (receipt →
 * restore → swap → none, `arenaReceiptClaims.ts`) and runs exactly the module
 * that behaves the chosen strategy, so the order is written once and the
 * surface (`arenaPurchaseColumns.tsx`) and the background sweep share it.
 *
 * ## One record, one source
 *
 * Every claimed move lands in the **same** `arena_receipt_claims_v1` record with
 * its `source` (`receipt` / `restore` / `swap`), written through the host. The
 * receipt and restore services write their own entries; the swap path is
 * recorded here, because `executeArenaSettlement` has no record of its own. A
 * move already in the record is `none` — that is what makes a late receipt after
 * a restore a no-op instead of a second claim.
 *
 * ## The restore fall-through
 *
 * `nextArenaClaimStrategy` picks **one** behaviour, and for a committed bid the
 * template always exists, so the move reads `restore`. When the mint signed none
 * of the committed `B_` (the swap never happened) the restore answers
 * `restore-found-nothing`, and the handover's order continues: if the escrow is
 * still `UNSPENT` and a 1451 committee signature is present, the same run
 * executes the swap (§3.2 "restore → (if the escrow is still UNSPENT and the
 * committee signature exists) execute the swap"). Only when the swap is **not**
 * available does the move stay `restore-found-nothing` — which is exactly the
 * honest reading of that state ("the committee signature is what is needed
 * next").
 *
 * Pure over injected ports: no relay, no mint, no React. Every branch is
 * testable with fakes.
 */

import {
	nextArenaClaimStrategy,
	type ArenaClaimStrategy,
	type ArenaReceiptClaimRecord,
	type ArenaReceiptClaimRecordedMove,
	type ArenaReceiptClaimedMove,
	type ArenaReceiptClaims,
} from './arenaReceiptClaims'
import type { ParsedArenaReceipt } from './arenaReceiptsRead'
import type { ArenaEscrowProof, ArenaOutcomeTemplate } from './arenaBidFunding'
import type { ArenaReceiptRestore } from './arenaReceiptRestore'
import { ArenaSettlementExecuteError, type ArenaSettlementExecution } from './arenaSettlementExecute'

// =========================================================================
// The facts one move is decided from
// =========================================================================

/**
 * Everything observed about one move. `moveKey` is `(bid_id, outcome)` — the
 * same identity the record and both readers key on (`receiptMoveKey`), so a
 * restore and a late receipt name the same move.
 *
 * The optional facts are `null` when the read did not deliver them, never a
 * default: a missing 1441 is "no committed template read", a missing 1451 is
 * "no committee signature read", an `escrowUnspent` of `null` is the mint's
 * unknown.
 */
export interface ArenaClaimMoveFacts {
	/** `(bid_id, outcome)` — the move's identity. */
	moveKey: string
	bidId: string
	outcome: 'settle' | 'refund'
	auctionId: string
	/** The anchored receipt this move was read from, when one arrived. */
	receipt: ParsedArenaReceipt | null
	/** The committed template for this leg's outcome, when the 1441 read. */
	template: ArenaOutcomeTemplate | null
	/** The committed escrow proofs, when the 1441 read — the swap's inputs. */
	escrow: readonly ArenaEscrowProof[] | null
	/** The verified 1451 aggregate for this `(bid, outcome)`, when one read. */
	committeeSignature: string | null
	/** NUT-07 for the escrow proofs: `true`/`false` the mint's answer, `null` unknown. */
	escrowUnspent: boolean | null
	/**
	 * Whether a NUT-09 restore is still worth attempting for this move. `true`
	 * for a fresh move (the default), `false` once a prior attempt found the mint
	 * signed none of the committed `B_` — which is what selects the swap instead
	 * of another futile restore. It is the pure function's `hasTemplate` fact.
	 */
	restoreAttemptable?: boolean
}

// =========================================================================
// The run
// =========================================================================

/** One refusal, tagged with the move it came from, by its stable name. */
export interface ArenaClaimSweepRefusal {
	eventId: string
	bidId: string
	outcome: string
	refusal: string
	detail: string
}

/** What the sweep did for one move, for the surface to render from. */
export interface ArenaClaimSweepMoveResult {
	moveKey: string
	bidId: string
	outcome: string
	strategy: ArenaClaimStrategy
	/** A restore attempt ran: whether the mint signed the committed outputs. */
	restoreOutcome?: 'claimed' | 'found-nothing' | 'skipped'
	/** A swap was executed (and its carrier published by the host). */
	executed?: boolean
}

export interface ArenaClaimSweepRun {
	/** The moves claimed in this run (the money actually moved). */
	claimed: ArenaReceiptClaimedMove[]
	/** Every entry/move the run refused, by name. */
	refusals: ArenaClaimSweepRefusal[]
	/** Moves whose strategy was `none` (already claimed, or nothing to do). */
	skipped: number
	/** The per-move decision, including the ones that did nothing. */
	moves: ArenaClaimSweepMoveResult[]
}

/** The swap the sweep asks the host to execute, in the protocol's own names. */
export interface ArenaClaimSweepExecuteInput {
	bidId: string
	outcome: 'settle' | 'refund'
	auctionId: string
	escrow: readonly ArenaEscrowProof[]
	template: ArenaOutcomeTemplate
	committeeSignature: string
}

/** The ports the sweep runs over: the three behaviours plus the one record. */
export interface ArenaClaimSweepHost {
	/** The anchored receipt claim (`createArenaReceiptClaims`). */
	claims: ArenaReceiptClaims
	/** The NUT-09 restore (`createArenaReceiptRestore`). */
	restore: ArenaReceiptRestore
	/**
	 * Execute the committed swap and publish its 1452 carrier. Wraps
	 * `executeArenaSettlement` at the host, so the publisher stays injectable and
	 * this module never touches a relay.
	 */
	execute(input: ArenaClaimSweepExecuteInput): Promise<ArenaSettlementExecution>
	getClaimRecord(): ArenaReceiptClaimRecord
	setClaimRecord(record: ArenaReceiptClaimRecord): void
	/** Reconcile wallet state after a successful claim. */
	refresh(): Promise<void>
	/** Injected clock (unix ms), for the record's `claimedAt`. */
	now?(): number
}

/** The move identity both readers and the record key on. `\0` cannot appear in either part. */
export const arenaClaimMoveKey = (bidId: string, outcome: string): string => `${bidId}\u0000${outcome}`

// =========================================================================
// The swap leg, shared by the `swap` strategy and the restore fall-through
// =========================================================================

type SwapResult = { claimed?: ArenaReceiptClaimedMove; refusal?: ArenaClaimSweepRefusal }

/**
 * Execute the committed swap and record the move as `source: 'swap'`. A
 * named `ArenaSettlementExecuteError` is a refusal the caller surfaces; any
 * other throw propagates, because a receive that timed out may already have
 * been processed by the mint (`arenaSettlementExecute.ts`'s own contract).
 */
async function runSwap(move: ArenaClaimMoveFacts, host: ArenaClaimSweepHost): Promise<SwapResult> {
	if (move.escrow === null || move.template === null || move.committeeSignature === null) return {}
	try {
		const execution = await host.execute({
			bidId: move.bidId,
			outcome: move.outcome,
			auctionId: move.auctionId,
			escrow: move.escrow,
			template: move.template,
			committeeSignature: move.committeeSignature,
		})
		// Record only what this wallet actually received. The swap's outputs are not
		// all this wallet's when the escrow pays more than one recipient (a V4V
		// split), and a wallet that was not ready deposits nothing at all — recording
		// a claim then would strand the money by permanently blocking the later
		// receipt/restore leg for this move.
		if (execution.walletProofs.length === 0) return {}
		const amount = execution.walletProofs.reduce((sum, proof) => sum + proof.amount, 0)
		const recorded: ArenaReceiptClaimRecordedMove = {
			moveKey: move.moveKey,
			bidId: move.bidId,
			outcome: move.outcome,
			eventId: '',
			auctionId: move.auctionId,
			amount,
			// The settlement proofs this wallet now holds, and only those.
			spentSecrets: execution.walletProofs.map((proof) => proof.secret),
			source: 'swap',
			claimedAt: host.now?.() ?? Date.now(),
		}
		host.setClaimRecord([...host.getClaimRecord(), recorded])
		await host.refresh()
		return {
			claimed: {
				bidId: move.bidId,
				outcome: move.outcome,
				eventId: '',
				auctionId: move.auctionId,
				amount,
				keysetId: move.template.outputs[0]?.id ?? '',
			},
		}
	} catch (error) {
		if (error instanceof ArenaSettlementExecuteError) {
			return { refusal: { eventId: '', bidId: move.bidId, outcome: move.outcome, refusal: error.refusal, detail: error.message } }
		}
		throw error
	}
}

// =========================================================================
// The sweep
// =========================================================================

/**
 * Run the claim order over the observed moves and return the run.
 *
 * One behaviour per move, chosen from its facts, and the swap fall-through after
 * a `restore-found-nothing` when the escrow is `UNSPENT` and a 1451 is present.
 * The whole sweep performs no retry of its own: a receive that throws propagates
 * rather than being recorded as a claim.
 */
export async function runArenaClaimSweep(facts: readonly ArenaClaimMoveFacts[], host: ArenaClaimSweepHost): Promise<ArenaClaimSweepRun> {
	const claimed: ArenaReceiptClaimedMove[] = []
	const refusals: ArenaClaimSweepRefusal[] = []
	const moves: ArenaClaimSweepMoveResult[] = []
	let skipped = 0

	for (const move of facts) {
		const alreadyClaimed = host.getClaimRecord().some((recorded) => recorded.moveKey === move.moveKey)
		const strategy = nextArenaClaimStrategy({
			alreadyClaimed,
			hasReceipt: move.receipt !== null,
			hasTemplate: move.restoreAttemptable !== false,
			escrowUnspent: move.escrowUnspent,
			hasCommitteeSignature: move.committeeSignature !== null,
		})
		const result: ArenaClaimSweepMoveResult = { moveKey: move.moveKey, bidId: move.bidId, outcome: move.outcome, strategy }

		if (strategy === 'none' || alreadyClaimed) {
			skipped += 1
			moves.push(result)
			continue
		}

		if (strategy === 'receipt' && move.receipt !== null) {
			const run = await host.claims.claimReceipts([move.receipt])
			claimed.push(...run.claimed)
			for (const refusal of run.refusals) refusals.push({ ...refusal })
			moves.push(result)
			continue
		}

		if (strategy === 'restore' && move.template !== null) {
			const restore = await host.restore.restoreMove({
				moveKey: move.moveKey,
				bidId: move.bidId,
				outcome: move.outcome,
				auctionId: move.auctionId,
				template: move.template,
				eventId: move.receipt?.eventId,
			})
			if (restore.kind === 'claimed-by-restore') {
				result.restoreOutcome = 'claimed'
				claimed.push({
					bidId: move.bidId,
					outcome: move.outcome,
					eventId: move.receipt?.eventId ?? '',
					auctionId: move.auctionId,
					amount: restore.amount,
					keysetId: restore.keysetId,
				})
				moves.push(result)
				continue
			}
			if (restore.kind === 'skipped') {
				result.restoreOutcome = 'skipped'
				refusals.push({
					eventId: move.receipt?.eventId ?? '',
					bidId: move.bidId,
					outcome: move.outcome,
					refusal: restore.refusal,
					detail: restore.detail,
				})
				moves.push(result)
				continue
			}
			// `restore-found-nothing`: the mint signed none of the committed B_, so the
			// swap never happened. Continue the handover's order into the swap when it is
			// available; otherwise the move stays honest at `restore-found-nothing`.
			const swapped = move.escrowUnspent === true && move.committeeSignature !== null ? await runSwap(move, host) : null
			if (swapped?.claimed) {
				result.executed = true
				claimed.push(swapped.claimed)
			} else {
				result.restoreOutcome = 'found-nothing'
			}
			if (swapped?.refusal) refusals.push(swapped.refusal)
			moves.push(result)
			continue
		}

		// `swap`, or `receipt`/`restore` whose required read did not arrive: only a
		// move with the committed escrow, template and 1451 can swap; anything else
		// is a no-op, never a guess.
		if (move.escrowUnspent === true && move.committeeSignature !== null) {
			const swapped = await runSwap(move, host)
			if (swapped.claimed) {
				result.executed = true
				claimed.push(swapped.claimed)
			}
			if (swapped.refusal) refusals.push(swapped.refusal)
			moves.push(result)
			continue
		}

		skipped += 1
		moves.push(result)
	}

	return { claimed, refusals, skipped, moves }
}
