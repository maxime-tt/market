/**
 * `FeaturedAuctionHost.tsx` — the `/auctions` **featured lot** panel, with its
 * own lot-scoped read.
 *
 * When the lots index is the grid's source, the grid paints from the index's
 * summary frame in ~2 s; the panel below the grid is still slow, because that
 * frame carries only aggregates and the panel needs the lot's bids, chain state
 * and verdicts. The route used to hand the panel the **whole-arena** relay read
 * (the unconstrained REQ, ~11 s to leave `loading`), so the panel waited on a
 * firehose read for one lot.
 *
 * This host gives the panel the **lot-scoped** read instead — the same fast,
 * live path `/auctions/<d>` uses (`arenaLotFilters`, `arenaLotFollowUpFilters`),
 * so it asks relays for this one lot rather than the whole arena. It resolves the
 * same lot and renders the same `ArenaAuctionLotHost`, so bids, chain state and
 * verdicts are read exactly as on a lot's own page; only the subscription is
 * narrower.
 *
 * The `refreshKey` is this host's own, not the route's: the route's key reopens
 * the whole-arena read, which the index no longer dials, so a bid published on
 * the featured lot must reopen *this* read.
 */

import { useReducer } from 'react'
import type { ArenaAuctionCardModel } from '@sdk/commerce/auctions/arena'
import { ArenaAuctionLotHost, useArenaLotRead } from '@platform/web/auctions/relay/ArenaAuctionLotHost'

export interface FeaturedAuctionHostProps {
	/** The lot the index featured, carrying the `d` and `seller` its read is scoped to. */
	card: ArenaAuctionCardModel
	/** Unix seconds; the route's one ticking clock, shared with the panel. */
	now: number
}

/**
 * The featured lot: own its read, resolve the lot, render the panel.
 *
 * The read is live while the panel is mounted (a named lot stays subscribed), and
 * a bid published from the panel bumps the local key so a relay-served bid
 * appears without a page reload.
 */
export function FeaturedAuctionHost({ card, now }: FeaturedAuctionHostProps) {
	// This host's own key: the route's reopens the whole-arena read, which the
	// index does not dial, so a bid published here must reopen *this* read.
	const [refreshKey, bumpRefresh] = useReducer((key: number) => key + 1, 0)
	// The named lot, never `d: null` — the whole-arena read is what this replaces.
	const read = useArenaLotRead({ d: card.d, seller: card.seller, refreshKey })

	return (
		<ArenaAuctionLotHost
			d={card.d}
			seller={card.seller}
			now={now}
			read={read}
			onPublished={() => bumpRefresh()}
			onRefresh={() => bumpRefresh()}
			backHref={null}
		/>
	)
}
