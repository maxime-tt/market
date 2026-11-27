/**
 * `/auctions/$auctionId` — one 1440 auction lot, read from relays.
 *
 * The route param is the auction's **`d` tag**, not a 30408 event id: that is
 * the address the storefront's `AuctionList` block builds
 * (`StorefrontBlockSlots.tsx:238-241`) and the one `getAuctionId` reads. A `d`
 * is scoped to its seller, so a bare `d` can name more than one lot; the reader
 * can disambiguate with `?seller=<pubkey>` (`arenaLotRead.ts`).
 *
 * The route itself is an assembler and nothing else (`ui/auction/auction-detail-views.tsx:9-12`):
 * it owns the URL, the one clock the page ticks, and the reopen key a published
 * bid bumps. All reading, projection, and the view composition live in
 * `ArenaAuctionLotHost`; the 30408 pipeline this route used to drive
 * (`auctionQueryOptions`, streaming bids, verdicts, settlements, path
 * releases, `30408:` coordinates) is gone.
 */

import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useReducer, useState } from 'react'
import { z } from 'zod'
import { ArenaAuctionLotHost, useArenaLotRead } from '@platform/web/auctions/relay/ArenaAuctionLotHost'
import { subscribeToAuthIdentity } from '@platform/web/auth/authStore'

const auctionDetailSearchSchema = z.object({
	/** Optional seller pubkey, to disambiguate a `d` that more than one seller published. */
	seller: z.string().optional(),
})

export const Route = createFileRoute('/auctions/$auctionId')({
	validateSearch: auctionDetailSearchSchema,
	component: AuctionDetailRoute,
})

function AuctionDetailRoute() {
	const { auctionId } = Route.useParams()
	const { seller } = Route.useSearch()

	// One clock for the whole page: the detail's phase, the bid panel's end
	// check and every projection read the same instant.
	const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
	useEffect(() => {
		const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
		return () => clearInterval(id)
	}, [])

	// The read is **live and lot-scoped** (`arenaLotFilters`): it stays subscribed
	// to this lot, not the whole-arena firehose, for as long as the page is open
	// (`useArenaLotRead`), so a later bid, a chain extension or an admission
	// arrives without a reload. This key is the deliberate **reopen** on top of
	// that: a bid the app published exists, for this page, only once a relay
	// serves it, so a successful publish bumps it — and the bid panel polls the
	// same bump while the chain has not settled a published bid
	// (`AuctionBidHost.tsx` `ARENA_BID_SETTLE_POLL_MS`), because a read that has
	// stood still could only ever turn its own staleness into a claim about the
	// chain. A reopen continues the read's own state, so it never blanks the page.
	const [refreshKey, bumpRefresh] = useReducer((key: number) => key + 1, 0)

	// A signed-in identity transition — login, logout, a switch to another user —
	// reopens the read. The lot itself is public (the same data for every viewer),
	// but the panel it feeds is not: the bid controller's `resetKey` is the
	// viewer's pubkey, and this bump re-reads under the new identity instead of
	// leaving the page on what the previous one read. A login that adds relays is
	// already handled by the read's own relay key.
	useEffect(() => {
		let initial = true
		return subscribeToAuthIdentity(() => {
			if (initial) {
				initial = false
				return
			}
			bumpRefresh()
		})
	}, [])

	const read = useArenaLotRead({ d: auctionId, seller: seller ?? null, refreshKey })

	return (
		<ArenaAuctionLotHost
			d={auctionId}
			seller={seller ?? null}
			now={now}
			read={read}
			onPublished={() => bumpRefresh()}
			onRefresh={() => bumpRefresh()}
		/>
	)
}
