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
import { lotHref, type ArenaAuctionCardModel } from '@sdk/commerce/auctions/arena'
import { ArenaAuctionLotHost, useArenaLotRead } from '@platform/web/auctions/relay/ArenaAuctionLotHost'
import { CatalogueLotCard } from '@ui/auctions/catalogue/catalogue-view'
import { catalogueCssVars } from '@ui/auctions/catalogue/catalogue-preset'
import { UserCardHost } from '@platform/web/profiles/userCardHosts'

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
 *
 * **First paint never waits on the relay.** The panel is handed the index's own
 * card, so it paints that summary — image, title, starting/top bid, countdown,
 * seller — at once, in the grid's own visual language (`CatalogueLotCard`), and
 * only swaps in {@link ArenaAuctionLotHost} once the lot-scoped read leaves
 * `loading`, when bids, chain state and verdicts exist to render. The read itself
 * is unchanged: it is still opened on mount, so the swap is the read's own
 * arrival, not a second paint.
 */
export function FeaturedAuctionHost({ card, now }: FeaturedAuctionHostProps) {
	// This host's own key: the route's reopens the whole-arena read, which the
	// index does not dial, so a bid published here must reopen *this* read.
	const [refreshKey, bumpRefresh] = useReducer((key: number) => key + 1, 0)
	// The named lot, never `d: null` — the whole-arena read is what this replaces.
	const read = useArenaLotRead({ d: card.d, seller: card.seller, refreshKey })

	// Until the read reports its boundary (`loading`) there is nothing but the
	// index's aggregates to show. The summary is that card; the full panel is
	// built only from a read that has left `loading`, so no surface ever renders
	// relay-scoped facts the read has not produced.
	if (read.status === 'loading') return <FeaturedAuctionSummary card={card} now={now} />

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

/**
 * The featured lot's index summary: the card the grid is painting, plus the
 * seller identity, so the panel is never blank while its relay read runs.
 *
 * It is the grid's own card (`CatalogueLotCard`) rather than a second lot
 * presentation — the Layout A card already states the image, the title, the
 * starting/top bid (`priceLine`) and the countdown from exactly the read-model
 * this host is handed. The `status` is `settled` because the summary exists only
 * for a card the index answered with; the relay read behind the full panel is a
 * different read, and this one is not painted as if it were still arriving.
 */
function FeaturedAuctionSummary({ card, now }: { card: ArenaAuctionCardModel; now: number }) {
	return (
		<div
			className="cat"
			style={{ ...catalogueCssVars('dark'), minHeight: 0 }}
			data-slot="featured-auction-summary"
			data-state="loading"
		>
			<div className="mx-auto w-full max-w-md px-4 py-4">
				<CatalogueLotCard card={card} status="settled" now={now} href={lotHref(card.d, card.seller)} />
				<div className="mt-3 flex items-center gap-2" data-testid="featured-auction-seller">
					<span className="cat__lot">Seller</span>
					<UserCardHost pubkey={card.seller} subtitle="npub" />
				</div>
			</div>
		</div>
	)
}
