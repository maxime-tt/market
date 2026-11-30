import { ArenaAuctionsListHost, type ArenaListSort } from '@platform/web/auctions/relay/ArenaAuctionsListHost'
import { ArenaAuctionLotHost, useArenaLotRead } from '@platform/web/auctions/relay/ArenaAuctionLotHost'
import { FeaturedAuctionHost } from '@platform/web/auctions/relay/FeaturedAuctionHost'
import { auctionHitsToCards, isAuctionIndexEnabled, useAuctionIndexRead } from '@platform/web/auctions/relay/arenaIndexRead'
import { uiActions } from '@platform/web/app/uiStore'
import { authStore } from '@platform/web/auth/authStore'
import { createFileRoute } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { useEffect, useReducer, useState } from 'react'

/**
 * `/auctions` — the auctions index, read from the arena 1440 series.
 *
 * The route is an assembler: it owns the read and the filter state, and it
 * renders the one host that shows the lots
 * (`platform/web/auctions/relay/ArenaAuctionsListHost.tsx`). The retired 30408
 * pipeline (the card/grid hosts, the category chips, the test-listing toggle,
 * the featured-auction carousel) is deleted, not merely unmounted: nothing in
 * the tree reads a 30408 feed, and the page renders no second, dual-sourced
 * list.
 *
 * ## Two sources, one grid
 *
 * When the host has selected the lots index (`AUCTION_INDEX_PROVIDER=rabbithole`,
 * surfaced to the browser as the `auctionsSearch` block of `/api/config`), the
 * **grid** is projected from the index's summary frame
 * (`platform/web/auctions/relay/arenaIndexRead.ts`) and paints on the index's
 * answer. The index frame carries only aggregates, so the **featured lot** panel
 * below the grid still reads relays — but for **its own lot**, not the whole
 * arena: it opens a lot-scoped live read (`FeaturedAuctionHost`), the same fast
 * path `/auctions/<d>` uses, and the route's whole-arena read is not dialled at
 * all (`useArenaLotRead({ …, enabled: !indexEnabled })`). With the provider off,
 * both the grid and the featured panel come from the route's relay read, exactly
 * as before.
 */
export const Route = createFileRoute('/auctions/')({
	component: AuctionsRoute,
})

function AuctionsRoute() {
	// Reopenable read: a bid placed on the featured lot bumps the key so the
	// page shows it once a relay serves it.
	const [refreshKey, bumpRefresh] = useReducer((key: number) => key + 1, 0)
	// The lots index, when the host selected it. The hook is called
	// unconditionally (rules of hooks) and dials nothing while the provider is
	// `local`; `indexCards` below is `undefined` then, which is what tells the host
	// to keep the relay read.
	const indexEnabled = isAuctionIndexEnabled()
	const indexRead = useAuctionIndexRead()
	// The whole arena (`d: null`): the index lists every lot, so it must not ask
	// for one lot's filters. When the index is the grid's source this read is
	// **not dialled** — the grid comes from the index frame, and the featured
	// panel opens its own lot-scoped read (`FeaturedAuctionHost`), so nothing on
	// the page renders this read.
	const read = useArenaLotRead({ d: null, seller: null, refreshKey, enabled: !indexEnabled })
	const { isAuthenticated } = useStore(authStore)
	const [sort, setSort] = useState<ArenaListSort>('newest')
	const [hideEnded, setHideEnded] = useState(false)

	// One ticking clock for the page: the featured lot's ring and the cards'
	// phases read the same instant. Projection input only; it never reopens the read.
	const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
	useEffect(() => {
		const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
		return () => clearInterval(id)
	}, [])

	// `null` is the index still reading; an array is its answer. `undefined` (the
	// provider is `local`) is what keeps the relay read as the grid's source.
	const indexCards = indexEnabled ? (indexRead.hits === null ? null : auctionHitsToCards(indexRead.hits, now)) : undefined

	const handleCreateAuction = () => {
		if (isAuthenticated) {
			uiActions.openDrawer('createAuction')
		} else {
			uiActions.openDialog('login')
		}
	}

	return (
		<ArenaAuctionsListHost
			snapshot={indexEnabled ? null : read.snapshot}
			status={indexEnabled ? indexRead.status : read.status}
			relayHealth={indexEnabled ? indexRead.relayHealth : read.relayHealth}
			indexCards={indexCards}
			now={now}
			sort={sort}
			hideEnded={hideEnded}
			onSortChange={(value) => setSort(value as ArenaListSort)}
			onToggleHideEnded={() => setHideEnded((prev) => !prev)}
			onReset={() => {
				setSort('newest')
				setHideEnded(false)
			}}
			onCreate={handleCreateAuction}
			renderFeatured={(card) =>
				indexEnabled ? (
					// The index is the grid's source; the featured panel opens its own
					// lot-scoped read so it does not wait on the whole-arena firehose.
					<FeaturedAuctionHost card={card} now={now} />
				) : (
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
		/>
	)
}
