/**
 * Route names: the grammar a path may use, the names the URL space already
 * owns, and the split between those two kinds of "owned".
 *
 * This module is the single copy of a list that had been copy-pasted into
 * `sdk/config/vanity.ts` and `platform/server/VanityManager.ts` (37 names
 * each, identical). Keeping a third copy in the routing file's validator
 * would make four, so both existing modules import from here instead.
 *
 * It imports nothing: it is read by the browser bundle and by the Bun server.
 */

/**
 * The app's name grammar — identical to the one both live vanity copies used
 * (`sdk/config/vanity.ts:171-175` before this module existed). A name is
 * 3–30 characters, starts and ends alphanumeric, and may contain `_` or `-`.
 */
export const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/

export function isValidRouteName(value: unknown): value is string {
	return typeof value === 'string' && NAME_PATTERN.test(value)
}

/**
 * Names the app reserves. Order is preserved from the two existing copies so
 * this extraction is a move, not an edit.
 */
export const RESERVED_NAMES: readonly string[] = [
	'admin',
	'api',
	'dashboard',
	'products',
	'product',
	'profile',
	'checkout',
	'setup',
	'community',
	'posts',
	'post',
	'nostr',
	'search',
	'collection',
	'collections',
	// The buyer's own screens, in the browse experience (ADR-0049 §1/§6). The
	// app owns these one-segment URLs, so no operator may bind them as a page
	// address.
	'bids',
	'messages',
	'notifications',
	'preferences',
	'purchases',
	'wallet',
	// The user-lists screen (ADR-0053): `/lists`, the buyer's own lists.
	'lists',
	'settings',
	'support',
	'help',
	'about',
	'terms',
	'privacy',
	'login',
	'logout',
	'register',
	'signup',
	'signin',
	'account',
	'user',
	'users',
	'app',
	'static',
	'assets',
	'images',
	'public',
	'favicon',
	'robots',
	'sitemap',
	// Blossom media server paths, routed to the instance's own server
	'upload',
	'media',
	'mirror',
	'report',
	'list',
	'seed-media',
	// The invite-link prefix (ADR-0042), reserved so nobody can register it.
	'join',
	// The plugin and app marketplace (ADR-0060).
	'workshop',
	// The public Tip Jar page (ADR-0061).
	'tip',
]

/**
 * The top-level segments this build compiles in, derived from
 * `platform/web/routeTree.gen.ts` at the time of writing: of the 9 static
 * one-segment paths, `/new` is nested under the dashboard route and is not a
 * top-level segment, leaving 8; `/faqs` (the footer's FAQ page) was added
 * later, making these 9. ADR-0049 added the buyer's own screens — `/bids`,
 * `/messages`, `/notifications`, `/preferences` and `/purchases` — and the
 * full-screen `/wallet`, for 15. The admin console's `/admin` index — the
 * landing page of the experience that left the `/dashboard` prefix in ADR-0049
 * item 5 — makes these 16. ADR-0053 added `/lists` (the user-lists screen, the
 * seller's `/dashboard/catalog/lists` and the admin's `/admin/lists` being
 * prefix-served), for 17. ADR-0060 added `/workshop`, the plugin and app
 * marketplace, for 18. ADR-0061 added `/tip`, the Tip Jar page, for 19.
 *
 * Increment 2 replaces this hand-kept list with a generated artefact and a
 * drift test (`sdk/config/compiledInSegments.ts`). Until then the split logic
 * — which is what the validator needs — is already the final shape.
 */
export const COMPILED_IN_NAMES: readonly string[] = [
	'admin',
	'auctions',
	'bids',
	'checkout',
	'community',
	'dashboard',
	'faqs',
	'lists',
	'messages',
	'nostr',
	'notifications',
	'posts',
	'preferences',
	'products',
	'purchases',
	'setup',
	'tip',
	'wallet',
	'workshop',
]

/**
 * Reserved names that are NOT compiled-in routes (`api`, `images`, …). These
 * are the URL space itself and may never become a binding: a routing file
 * naming one is broken, not merely surprising.
 */
export const URL_SPACE_NAMES: readonly string[] = RESERVED_NAMES.filter((name) => !COMPILED_IN_NAMES.includes(name))

export function isCompiledInName(name: string): boolean {
	return COMPILED_IN_NAMES.includes(name)
}

export function isUrlSpaceName(name: string): boolean {
	return URL_SPACE_NAMES.includes(name)
}
