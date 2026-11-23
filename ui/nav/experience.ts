/**
 * ui/nav/experience.ts — which of the three experiences a path belongs to
 * (ADR-0049, decision 2: the route decides, the role gates).
 *
 * Browse, seller and admin are three experiences over one navigation component.
 * The prefix alone decides which one a path renders in; a capability only
 * decides whether the person may enter it. Keeping those two questions here, as
 * data plus pure functions — no React, no router, no store, no I/O — lets the
 * frame (`usesArenaChrome`), the root gate (`useRootRedirects`) and the future
 * sidebar share one mapping instead of each spelling out its own prefixes.
 */

/** The three experiences ADR-0049 describes. */
export type Experience = 'browse' | 'seller' | 'admin'

/** What the person is allowed to enter. */
export interface ExperienceCapabilities {
	/** Onboarded as a seller on this instance (ADR-0049 item 1's predicate). */
	isSeller: boolean
	/** This instance's admin. */
	isAdmin: boolean
}

/** The experience an unclaimed path renders in. */
export const BROWSE_EXPERIENCE = 'browse'

/** The seller experience lives under this prefix. */
export const SELLER_PREFIX = '/dashboard'

/** The admin experience lives under this prefix. */
export const ADMIN_PREFIX = '/admin'

/** The onboarding route is the door into the seller experience. */
export const SELLER_DOOR_PATH = '/dashboard/onboarding'

const SELLER_DOOR_PREFIX = SELLER_DOOR_PATH

/**
 * Prefix match on a segment boundary: the prefix itself (with or without its
 * trailing slash) or a descendant. `/dashboardx` is not `/dashboard`.
 */
function matchesPrefix(pathname: string, prefix: string): boolean {
	return pathname === prefix || pathname === `${prefix}/` || pathname.startsWith(`${prefix}/`)
}

/**
 * The experience a path belongs to, ignoring capabilities.
 *
 * `/admin` and its descendants are admin, `/dashboard` and its descendants are
 * seller, and everything else is browse.
 */
export function experienceForPath(pathname: string): Experience {
	if (matchesPrefix(pathname, ADMIN_PREFIX)) return 'admin'
	if (matchesPrefix(pathname, SELLER_PREFIX)) return 'seller'
	return BROWSE_EXPERIENCE
}

/**
 * The experience a path renders in for a person with these capabilities.
 *
 * The path decides the experience, then the role gates the door: an admin path
 * without `isAdmin`, or a seller path without `isSeller`, falls back to browse
 * rather than to a wall. Browse is never gated.
 */
export function resolveExperience(pathname: string, capabilities: ExperienceCapabilities): Experience {
	const experience = experienceForPath(pathname)
	if (experience === 'admin') return capabilities.isAdmin ? 'admin' : BROWSE_EXPERIENCE
	if (experience === 'seller') return capabilities.isSeller ? 'seller' : BROWSE_EXPERIENCE
	return experience
}

/**
 * Whether `pathname` is the door into the seller experience: the onboarding
 * route and its descendants, reachable before the seller flag exists, which is
 * exactly why the root gate must exempt it.
 */
export function isSellerDoor(pathname: string): boolean {
	return matchesPrefix(pathname, SELLER_DOOR_PREFIX)
}
