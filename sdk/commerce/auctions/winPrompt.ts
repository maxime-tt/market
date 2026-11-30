/**
 * Where the "you won" prompt goes non-blocking: on the lot and dashboard pages
 * its CTA opens, a blocking dialog would cover the page itself.
 *
 * Deliberately its own module with no imports: the always-mounted win surface
 * must not pull Cashu validation into the entry bundle (ADR-0037). The retired
 * 30408 win-derivation module (`winNotification.ts`) left with the pipeline.
 */
export const shouldUseNonBlockingAuctionWinPrompt = (pathname: string): boolean =>
	/^\/auctions\/[^/]+\/?$/.test(pathname) ||
	/^\/dashboard\/catalog\/auctions\/[^/]+\/?$/.test(pathname) ||
	/^\/dashboard\/orders\/[^/]+\/?$/.test(pathname)
