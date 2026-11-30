/**
 * `arenaReturningStore.ts` — sats on their way back from auction escrow (ADR-0066).
 *
 * Between the committee signing a refund (kind 1451, outcome `refund`) and the
 * wallet swapping that escrow back into spendable ecash, the sats are neither in
 * the balance nor lost. The wallet said nothing about them, so a bidder who was
 * outbid saw their balance drop and stay down. The settlement courier records
 * each such refund here, by bid, with the escrow's own amount, and clears it the
 * moment the claim record shows the refund claimed. The wallet panel shows the
 * total as "returning". It is a display fact only: nothing spends from it.
 */
import { Store } from '@tanstack/store'

export interface ArenaReturningState {
	/** Escrow sats per bid id whose refund is signed but not yet claimed. */
	byBid: Record<string, number>
}

export const arenaReturningStore = new Store<ArenaReturningState>({ byBid: {} })

/** Record a signed, unclaimed refund. A non-positive amount is ignored. */
export function markArenaReturning(bidId: string, sats: number): void {
	if (!Number.isFinite(sats) || sats <= 0) return
	if (arenaReturningStore.state.byBid[bidId] === sats) return
	arenaReturningStore.setState((state) => ({ byBid: { ...state.byBid, [bidId]: sats } }))
}

/** Drop bids whose refund has been claimed (or that no longer apply). */
export function clearArenaReturning(bidIds: Iterable<string>): void {
	const drop = new Set(bidIds)
	if (drop.size === 0) return
	const current = arenaReturningStore.state.byBid
	if (![...drop].some((id) => id in current)) return
	const next: Record<string, number> = {}
	for (const [id, sats] of Object.entries(current)) if (!drop.has(id)) next[id] = sats
	arenaReturningStore.setState(() => ({ byBid: next }))
}

/** Forget everything (sign-out, identity change). */
export function resetArenaReturning(): void {
	if (Object.keys(arenaReturningStore.state.byBid).length === 0) return
	arenaReturningStore.setState(() => ({ byBid: {} }))
}

/** The total returning, in sats. */
export function arenaReturningTotal(state: ArenaReturningState): number {
	let total = 0
	for (const sats of Object.values(state.byBid)) total += sats
	return total
}
