/**
 * `watchedLot.ts` — the seam between the lot page and the app-wide win monitor.
 *
 * The lot host (`relay/ArenaAuctionLotHost.tsx`) owns the `ArenaAuctionView` the
 * page is showing and publishes its identity here while the page is open. The
 * win monitor (`useAuctionWinMonitor.ts`) reads it and, for exactly that
 * coordinate, subscribes to the kind-1445 verdict and evaluates that one lot — so
 * a win lands on the page the winner is watching at the moment the chain
 * publishes the verdict, instead of waiting on the monitor's own reconciliation.
 *
 * A module `Store` rather than React context: the monitor mounts at the app root
 * (`app/AppMonitors.tsx`) while the lot host is deep inside a route, so the two
 * are not in one React subtree.
 */
import { Store } from '@tanstack/store'
import { ARENA_VERDICT_KIND } from '@sdk/commerce/auctions/constants'
import type { WatchableLot } from '@sdk/commerce/auctions/arena'
import type { FilterIn } from '@sdk/core/nostr-io'

/** The lot the page is showing, or `null` when none is. */
export const watchedLotStore = new Store<WatchableLot | null>(null)

/** Publish the lot the page is showing (`null` on unmount/teardown). */
export function setWatchedLot(lot: WatchableLot | null): void {
	watchedLotStore.setState(() => lot)
}

/**
 * The verdict subscription for exactly the watched lot: a kind-1445 tagged with
 * its coordinate. A 1445 names its lot with the `auction` tag (never `a`), so the
 * filter scopes the lane to this lot and a verdict for any other coordinate is
 * never delivered to it.
 */
export function watchedLotVerdictFilter(coordinate: string): FilterIn {
	return { kinds: [ARENA_VERDICT_KIND], '#auction': [coordinate] }
}
