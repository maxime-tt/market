/**
 * Where the "you won" prompt goes non-blocking: on the lot and dashboard pages
 * its CTA opens, a blocking dialog would cover the page itself.
 *
 * Kept apart from `winNotification.ts` so the always-mounted win surface does
 * not pull in that module's Cashu validation (ADR-0037).
 */
export const shouldUseNonBlockingAuctionWinPrompt = (pathname: string): boolean =>
	/^\/auctions\/[^/]+\/?$/.test(pathname) ||
	/^\/dashboard\/products\/auctions\/[^/]+\/?$/.test(pathname) ||
	/^\/dashboard\/orders\/[^/]+\/?$/.test(pathname)
