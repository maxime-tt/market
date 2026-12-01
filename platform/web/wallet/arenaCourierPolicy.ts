/**
 * `arenaCourierPolicy.ts` — the courier's timing and selection rules (ADR-0071), as
 * plain functions so they are tested without a relay or a wallet.
 */

/**
 * Follow-up delays after an immediate claim that did not move the money. A fresh
 * 1451 is often one step ahead of what the relay or the mint has caught up to (the
 * anchoring 1447, the escrow state); a short retry ladder covers that instead of
 * the old 15 s floor and the 60 s poll.
 */
export const ARENA_CLAIM_RETRY_DELAYS_MS: readonly number[] = [1_500, 3_000, 6_000]

/** The delay before retry `attempt` (0-based), or `null` when the ladder is spent and the poll takes over. */
export function arenaClaimRetryDelay(attempt: number): number | null {
	return ARENA_CLAIM_RETRY_DELAYS_MS[attempt] ?? null
}

/**
 * The moves a sweep should read and act on: every hinted move the wallet has not
 * already claimed and no claim is running for. A claimed move is never re-read:
 * each one cost two relay reads and a mint check per sweep, and a bidder with many
 * past bids made every sweep walk all of them before reaching a fresh refund.
 */
export function arenaMovesToSweep<T>(hints: Iterable<[string, T]>, claimedKeys: ReadonlySet<string>, inFlight: ReadonlySet<string>): T[] {
	const due: T[] = []
	for (const [key, move] of hints) {
		if (claimedKeys.has(key) || inFlight.has(key)) continue
		due.push(move)
	}
	return due
}
