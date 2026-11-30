/**
 * platform/web/browse/AuctionLotsHost.tsx — the auction-lots row's host.
 *
 * Surfaces the server-side lots index (`platform/web/browse/auctionSearchQuery.ts`)
 * as a row of cards on the browse surfaces, next to the kind-30402 products the
 * same pages already render. Each lot is mapped onto the ONE product card
 * (`@ui/browse/product-card`), so an auction tile is the app's own tile — the
 * same shot, identity cluster and price line — with the lot's own facts in the
 * badge and the notice line.
 *
 * The provider gate is a real early return, not a disabled query: with the index
 * off (the default, `AUCTION_INDEX_PROVIDER` unset) there is no route mounted and
 * no source to read, so this renders nothing AND reads nothing — `AuctionLotsRead`
 * is never mounted, so its `useQuery` never runs. That is the default-off
 * guarantee: an instance that has not wired the index behaves exactly as before.
 *
 * The read is one index query, keyed by the read's whole signature (the provider
 * included), so switching the index on cannot hand a reader the other provider's
 * rows and switching it off cannot leave stale ones behind.
 */

import { useQuery } from '@tanstack/react-query'
import { ProductCard } from '@ui/browse/product-card'
import { AuctionLotsRow } from '@ui/browse/auction-lots'
import { ProductCardIdentityHost } from '@platform/web/products/ProductCardIdentityHost'
import { ProductCardPriceHost } from '@platform/web/products/ProductCardPriceHost'
import { formatAuctionTimeLeft } from '@sdk/commerce/auctions/countdownLabels'
import { materialForPubkey } from './browseProductMap'
import { auctionSearchQueryOptions, getAuctionSearchProvider } from './auctionSearchQuery'
import type { AuctionSummary } from './rabbitholeAuctionsClient'

/** How many lots a browse row draws — two rows of the four-column grid. */
export const AUCTION_LOTS_LIMIT = 8

/** The auctions index, the row's `See all →` destination. */
const AUCTIONS_INDEX_HREF = '/auctions'

// ---------------------------------------------------------------------------
// The lot → card mapping — pure, so it is testable without a render
// ---------------------------------------------------------------------------

/**
 * The lot's own page. The route param is the auction's `d` tag, not a 30408
 * event id (`platform/web/routes/auctions.$auctionId.tsx`), and a bare `d` can
 * name more than one seller's lot — so the read is disambiguated with the
 * seller the index stated (`?seller=<pubkey>`).
 *
 * The coordinate is `1440:<seller>:<d>`; the `d` is everything after the second
 * separator, kept verbatim (an addressable `d` may itself carry a colon).
 */
export function auctionLotHref(lot: AuctionSummary): string {
	const d = lot.coordinate.split(':').slice(2).join(':') || lot.coordinate
	const seller = lot.seller ? `?seller=${encodeURIComponent(lot.seller)}` : ''
	return `/auctions/${encodeURIComponent(d)}${seller}`
}

/**
 * The amount a lot states: its top bid once one exists, else its starting bid.
 * `undefined` when the index stated neither — the card then renders no price
 * line rather than an invented zero.
 */
export function auctionLotBid(lot: AuctionSummary): number | undefined {
	return lot.topBidTotal ?? lot.startingBid ?? undefined
}

/**
 * When the lot's clock runs out: the committed end the index states, else the
 * end derived from the create event. `null` when the index stated neither.
 */
export function auctionLotEndsAt(lot: AuctionSummary): number | null {
	return lot.endsAt ?? lot.createDerivedEndsAt
}

/** The lot's own line: how many bids it has taken, and how long is left. */
export function auctionLotNotice(lot: AuctionSummary, nowSeconds: number): string {
	const bids = `${lot.bidCount} bid${lot.bidCount === 1 ? '' : 's'}`
	const endsAt = auctionLotEndsAt(lot)
	if (endsAt === null) return bids
	return `${bids} · ${formatAuctionTimeLeft(endsAt - nowSeconds)}`
}

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

/**
 * One lot as the app's product card. The seller identity and the price line
 * come from the same seams a product card uses, so a lot's card is wired the
 * same way as a listing's; the badge and the notice line carry what is
 * auction-specific (live/ended, the bid count and the time left).
 */
function AuctionLotCard({ lot }: { lot: AuctionSummary }) {
	const nowSeconds = Math.floor(Date.now() / 1000)
	const endsAt = auctionLotEndsAt(lot)
	const ended = endsAt !== null && endsAt <= nowSeconds

	return (
		<ProductCard
			id={lot.coordinate}
			title={lot.title || 'Auction lot'}
			href={auctionLotHref(lot)}
			image={lot.imageUrl ?? undefined}
			material={materialForPubkey(lot.seller)}
			badge={ended ? 'Ended' : 'Live'}
			identity={<ProductCardIdentityHost pubkey={lot.seller} sellerHref={`/profile/${encodeURIComponent(lot.seller)}`} />}
			price={<ProductCardPriceHost priceValue={auctionLotBid(lot)} originalCurrency="SATS" />}
			notice={
				<span data-slot="auction-lot-notice" className="px-[14px] pb-[14px] text-xs text-text-mid">
					{auctionLotNotice(lot, nowSeconds)}
				</span>
			}
		/>
	)
}

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

interface AuctionLotsReadProps {
	q: string
	limit: number
	title: string
	className?: string
}

/**
 * The mounted read. Kept apart from {@link AuctionLotsHost} so the provider gate
 * can be an early return above it: with the index off this component never
 * mounts, so its query never runs and no QueryClient is needed to render the
 * host.
 *
 * A read that has not answered yet, or that matched nothing, renders nothing:
 * the row is the index's own page, and a headed empty section would claim a
 * population the read never stated. A read that FAILED is the one state that
 * does render — a line saying so, because the index has no local counterpart to
 * fall back to.
 */
function AuctionLotsRead({ q, limit, title, className }: AuctionLotsReadProps) {
	const query = useQuery(auctionSearchQueryOptions({ q, limit }))
	const auctions = query.data?.auctions ?? []

	// The lots index has no local counterpart, so a failed read is REPORTED, not
	// papered over with another source's answer (see the transport's own note).
	// A read that has not answered yet states nothing — the row is an addition to
	// the page, never a blocker for it.
	if (query.isError) {
		return (
			<section data-slot="auction-lots-error" data-testid="widget-auction-lots-error" className={className}>
				<p className="py-4 text-sm text-text-mid">Auction lots could not be loaded — the lots index did not answer.</p>
			</section>
		)
	}

	if (auctions.length === 0) return null

	return (
		<AuctionLotsRow title={title} count={query.data?.count} seeAllHref={AUCTIONS_INDEX_HREF} className={className}>
			{auctions.map((lot) => (
				<AuctionLotCard key={lot.coordinate} lot={lot} />
			))}
		</AuctionLotsRow>
	)
}

// ---------------------------------------------------------------------------
// The host
// ---------------------------------------------------------------------------

/** Props for the auction-lots row host. */
export interface AuctionLotsHostProps {
	/** The free-text query the lots are matched against; empty browses the open lots. */
	q: string
	/** Page size. Defaults to {@link AUCTION_LOTS_LIMIT}. */
	limit?: number
	/** The row's `h2`. Defaults to `Auction lots`. */
	title?: string
	/** Extra classes for the row root. */
	className?: string
}

/**
 * The auction-lots row, gated on the lots-index provider. With the index off
 * (the default) this is a no-op: no read, no DOM.
 */
export function AuctionLotsHost({ q, limit = AUCTION_LOTS_LIMIT, title = 'Auction lots', className }: AuctionLotsHostProps) {
	if (getAuctionSearchProvider() !== 'rabbithole') return null
	return <AuctionLotsRead q={q} limit={limit} title={title} className={className} />
}
