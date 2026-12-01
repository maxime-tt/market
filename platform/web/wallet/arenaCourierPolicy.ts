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

/**
 * How many recent kind-1447s a tip read asks for. Every validator publishes its own
 * 1447 for each block, and they land out of order: the single newest by
 * `created_at` is often a lagging validator one height behind the others. Four
 * validators times a few blocks is enough to see the real head.
 */
export const ARENA_TIP_READ_LIMIT = 16

/**
 * The chain's committed head from a set of kind-1447s: the highest anchored height
 * among commitments authored by the committed roster (any author when the roster is
 * not known yet). `parse` throws for an unanchored commitment, which is skipped.
 * Taking the newest event instead (`limit: 1`) refused fresh refund 1451s as
 * "ahead of the chain" whenever a slower validator published last (ADR-0071).
 */
export function highestArenaCommitment<E extends { pubkey: string }, C extends { height: number | null }>(
	events: readonly E[],
	parse: (event: E) => C,
	roster: readonly string[] | null,
): C | null {
	const allowed = roster !== null && roster.length > 0 ? new Set(roster) : null
	let best: C | null = null
	for (const event of events) {
		if (allowed !== null && !allowed.has(event.pubkey)) continue
		let commitment: C
		try {
			commitment = parse(event)
		} catch {
			continue
		}
		if (commitment.height === null) continue
		if (best === null || commitment.height > (best.height ?? -1)) best = commitment
	}
	return best
}
