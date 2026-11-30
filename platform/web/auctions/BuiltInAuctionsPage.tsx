import { BuiltInLayoutPage } from '@platform/web/storefront/BuiltInLayoutPage'
import { AuctionsIndexScreen } from './AuctionsIndexScreen'

const screens = { AuctionBoard: () => <AuctionsIndexScreen /> }

/** `/auctions` (ADR-0062): the Auctions built-in page, from its default layout. */
export function BuiltInAuctionsPage() {
	return <BuiltInLayoutPage name="auctions" screens={screens} />
}
