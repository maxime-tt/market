import { BuiltInAuctionsPage } from '@platform/web/auctions/BuiltInAuctionsPage'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/auctions` — the auctions index. A built-in page rendered from its default
 * layout (ADR-0062): one All auctions block, which is the screen in
 * `platform/web/auctions/AuctionsIndexScreen.tsx`.
 */
export const Route = createFileRoute('/auctions/')({
	component: BuiltInAuctionsPage,
})
