/**
 * The dashboard navigation model.
 *
 * This module is the single source of truth for the dashboard's sections, items,
 * labels, icons, admin gating, badge keys and back targets. It is **data plus
 * pure functions only** — no React, no router, no store, no I/O — so it can be
 * unit-tested directly and consumed by any renderer.
 *
 * It replaces five hardcoded per-path tables that used to live in
 * `platform/web/routes/_dashboard-layout.tsx`:
 *
 * 1. `backButtonRoutes` + `getBackButtonInfo` (18-branch prefix walk)
 * 2. `handleBackToSidebar` (a second, divergent copy of the same branch logic)
 * 3. `getCurrentEmoji` (regex-parsed the emoji back out of the item title)
 * 4. `getNotificationCount` (an 11-argument path→count switch)
 * 5. the `p-0 lg:p-0` chain plus the twice-duplicated 22-branch title condition
 *
 * Those tables disagreed with each other: `handleBackToSidebar` sent order
 * details to `/dashboard/sales/sales` while `handleBackToParent` used browser
 * history, and the title lists referenced `/dashboard/products/receiving-payments`,
 * which no route or nav item defines.
 */

import type { Experience } from './experience'

/** A notification counter the host can supply for a nav item's badge. */
export type NavBadgeKey =
	| 'unseenOrders'
	| 'unseenMessages'
	| 'unseenPurchases'
	| 'unseenProductThreadComments'
	| 'unseenBidUpdates'
	| 'unseenAuctionBids'
	| 'unseenAuctionLiveChatComments'
	| 'unseenAuctionThreadComments'
	| 'unseenScheduledAuctionsNowLive'
	| 'unseenAuctionSettlementBegins'

/** Counts keyed by {@link NavBadgeKey}; a missing key counts as zero. */
export type NavBadgeCounts = Partial<Record<NavBadgeKey, number>>

export interface NavItem {
	/** Route path; also the item's stable identity. */
	path: string
	/** Visible label without the leading emoji. */
	title: string
	/** Leading emoji, kept as data so no renderer has to parse it out of `title`. */
	emoji: string
	/** Restricts the item to admins. */
	adminOnly?: boolean
	/** Counters summed into the item's badge. */
	badgeKeys?: readonly NavBadgeKey[]
	/** Renders the route's content edge-to-edge instead of inside the padded panel. */
	fullBleed?: boolean
	/** Hides the duplicated in-page title heading when the item already shows one. */
	hidesPageTitle?: boolean
	/**
	 * Keeps the route's metadata (title, full-bleed, back rules) in the model
	 * but leaves it out of the sidebar: a tab of another item, or a rarely
	 * used page reached from a button elsewhere (ADR-0041).
	 */
	hiddenInSidebar?: boolean
	/** Other paths that count as this item for the sidebar's active state. */
	alsoActiveOn?: readonly string[]
	/** Sibling pages shown as tabs above the content when any of them is open. */
	tabs?: readonly NavTab[]
}

/** A tab in a merged page: its route and visible label. */
export interface NavTab {
	path: string
	title: string
}

/** A tab resolved for the current route. */
export interface NavTabView extends NavTab {
	active: boolean
}

export interface NavSection {
	/** Visible section heading. */
	title: string
	items: readonly NavItem[]
	/** Restricts the whole section to admins. */
	adminOnly?: boolean
}

/** A nav item with its badge already resolved to a number. */
export interface NavItemWithBadge extends NavItem {
	badgeCount: number
	active: boolean
	/** Non-null when the viewer cannot open this item; the string is the reason. */
	lockedReason?: string
}

/** A section with resolved items; empty sections are dropped by the projection. */
export interface NavSectionView {
	title: string
	items: NavItemWithBadge[]
}

/** Where a back control should go. */
export type NavBackTarget = { kind: 'route'; path: string; label: string } | { kind: 'history'; label: string }

interface NavBackRule {
	/** Path prefix this rule matches. */
	prefix: string
	/** A path equal to this value matches (used for the `/new` pages). */
	exact?: string
	/** Section root that must NOT match, so the root itself has no back control. */
	notExact?: string
	/** Parent path, or `null` to fall back to browser history. */
	parentPath: string | null
	/** Label shown on the back control. */
	label: string
}

const item = (path: string, emoji: string, title: string, extra: Omit<NavItem, 'path' | 'emoji' | 'title'> = {}): NavItem => ({
	path,
	emoji,
	title,
	...extra,
})

const PAYMENT_TABS: readonly NavTab[] = [
	{ path: '/dashboard/account/making-payments', title: 'Make payments' },
	{ path: '/dashboard/account/receiving-payments', title: 'Receive payments' },
]

const ADDRESS_TABS: readonly NavTab[] = [
	{ path: '/dashboard/account/vanity-url', title: 'Web address' },
	{ path: '/dashboard/account/nostr-address', title: 'Nostr address' },
]

const INVITE_TABS: readonly NavTab[] = [
	{ path: '/dashboard/account/invites', title: 'Invites' },
	{ path: '/dashboard/account/causes', title: 'Causes' },
]

/** The site's own home page in the page editor (`HOME_PAGE_D_TAG`). */
export const SITE_HOMEPAGE_PATH = '/admin/pages/home'

/**
 * The seller's sections, in render order (ADR-0041).
 *
 * Paired pages show as one item with tabs, and rarely used pages keep their
 * routes but leave the sidebar (`hiddenInSidebar`): Migration Tool is a button
 * on Products and About is a small link under the menu. No buyer or admin-only
 * item belongs here.
 */
export const SELLER_NAV: readonly NavSection[] = [
	{
		title: 'SALES',
		items: [
			item('/dashboard/sales/sales', '💰', 'Sales', { badgeKeys: ['unseenOrders'], fullBleed: true, hidesPageTitle: true }),
			// Messages is a shared buyer/seller screen (ADR-0049 §5): it lives in
			// the browse experience and the seller panel links to it rather than
			// owning a second copy.
			item('/messages', '✉️', 'Messages', {
				badgeKeys: ['unseenMessages'],
				fullBleed: true,
				hidesPageTitle: true,
			}),
			item('/dashboard/sales/circular-economy', '♻️', 'Circular Economy', { fullBleed: true, hidesPageTitle: true }),
		],
	},
	{
		title: 'PRODUCTS',
		items: [
			item('/dashboard/products/products', '📦', 'Products', {
				badgeKeys: ['unseenProductThreadComments'],
				fullBleed: true,
				hidesPageTitle: true,
			}),
			item('/dashboard/products/auctions', '🔨', 'Auctions', {
				badgeKeys: [
					'unseenAuctionBids',
					'unseenAuctionLiveChatComments',
					'unseenAuctionThreadComments',
					'unseenScheduledAuctionsNowLive',
					'unseenAuctionSettlementBegins',
				],
				fullBleed: true,
				hidesPageTitle: true,
			}),
			item('/dashboard/products/collections', '🗂️', 'Collections', { fullBleed: true, hidesPageTitle: true }),
			item('/dashboard/products/shipping-options', '📫', 'Shipping Options', { fullBleed: true, hidesPageTitle: true }),
			// Reached from the Products page's "Import from another market" button.
			item('/dashboard/products/migration-tool', '🔄', 'Migration Tool', { fullBleed: true, hidesPageTitle: true, hiddenInSidebar: true }),
		],
	},
	{
		title: 'ACCOUNT',
		items: [
			item('/dashboard/account/profile', '👤', 'Profile', { fullBleed: true, hidesPageTitle: true }),
			item('/dashboard/account/making-payments', '💳', 'Payments', {
				fullBleed: true,
				hidesPageTitle: true,
				alsoActiveOn: ['/dashboard/account/receiving-payments'],
				tabs: PAYMENT_TABS,
			}),
			item('/dashboard/account/receiving-payments', '💸', 'Receive Payments', {
				fullBleed: true,
				hidesPageTitle: true,
				hiddenInSidebar: true,
				tabs: PAYMENT_TABS,
			}),
			item('/dashboard/account/vanity-url', '✨', 'Your address', {
				alsoActiveOn: ['/dashboard/account/nostr-address'],
				tabs: ADDRESS_TABS,
			}),
			item('/dashboard/account/nostr-address', '📧', 'Nostr Address', { hiddenInSidebar: true, tabs: ADDRESS_TABS }),
			// Invite links, causes and the web of influence (ADR-0042).
			item('/dashboard/account/invites', '🔗', 'Invites', { alsoActiveOn: ['/dashboard/account/causes'], tabs: INVITE_TABS }),
			item('/dashboard/account/causes', '📣', 'Causes', { hiddenInSidebar: true, tabs: INVITE_TABS }),
		],
	},
	{
		// The storefront page builder (CMS port, ADR-0006 use case 1). Full-bleed
		// like the other editors: the Puck chrome owns the panel edge to edge.
		// `isNavItemActive`'s trailing-slash boundary keeps this item distinct
		// from the plain `/dashboard/account/profile` item.
		title: 'WEBSITE',
		items: [item('/dashboard/account/profile-page', '🎨', 'My page', { fullBleed: true, hidesPageTitle: true })],
	},
	{
		// Shown as a small link under the menu, not as a section. It stays in the
		// seller model so DASHBOARD_NAV keeps its metadata until item 5 moves it.
		title: 'INFO',
		items: [item('/dashboard/about', 'ℹ️', 'About', { fullBleed: true, hidesPageTitle: true, hiddenInSidebar: true })],
	},
]

/**
 * The buyer's items (ADR-0049 §6). They live in the browse experience, reached
 * from the account menu as well as the browse panel. Preferences absorbed the
 * old Network screen, so there is one preferences item and one screen.
 */
export const BROWSE_NAV: readonly NavSection[] = [
	{
		title: 'YOU',
		items: [
			item('/purchases', '🛍️', 'Your Purchases', {
				badgeKeys: ['unseenPurchases'],
				fullBleed: true,
				hidesPageTitle: true,
			}),
			item('/bids', '🧾', 'Bids', { badgeKeys: ['unseenBidUpdates'], fullBleed: true, hidesPageTitle: true }),
			// The notifications screen (ADR-0049 item 6): a destination, not an orphan. Its panel
			// lives in the account menu; the item surfaces the ledger the sidebar badges already read.
			item('/notifications', '🔔', 'Notifications', { fullBleed: true, hidesPageTitle: true }),
			item('/preferences', '⚙️', 'Preferences', { fullBleed: true, hidesPageTitle: true }),
		],
	},
]

/**
 * The admin-only surface (ADR-0049 §3). Every item is admin-only, and the
 * APP SETTINGS section is admin-only as well. SITE stays a plain section so
 * its individual items carry the lock and can explain themselves.
 */
export const ADMIN_NAV: readonly NavSection[] = [
	{
		// Each page in Pages sets its own address and menu entry (ADR-0046), so
		// the full Routes table keeps its route but leaves the sidebar.
		title: 'SITE',
		items: [
			item(SITE_HOMEPAGE_PATH, '🏠', 'Site homepage', { adminOnly: true, fullBleed: true, hidesPageTitle: true }),
			item('/admin/pages', '📄', 'Pages', {
				adminOnly: true,
				fullBleed: true,
				hidesPageTitle: true,
				alsoActiveOn: ['/admin/routes'],
			}),
			// Reached from the "All addresses" link at the foot of Pages (ADR-0046).
			item('/admin/routes', '🧭', 'Routes', {
				adminOnly: true,
				fullBleed: true,
				hidesPageTitle: true,
				hiddenInSidebar: true,
			}),
		],
	},
	{
		title: 'APP SETTINGS',
		adminOnly: true,
		items: [
			item('/admin/app-miscelleneous', '⚙️', 'App Miscellaneous', {
				adminOnly: true,
				fullBleed: true,
				hidesPageTitle: true,
			}),
			item('/admin/team', '👥', 'Team', { adminOnly: true, fullBleed: true, hidesPageTitle: true }),
			// Measured relay performance and how public read relays are picked (ADR-0035).
			item('/admin/relays', '📡', 'Relays', { adminOnly: true, fullBleed: true, hidesPageTitle: true }),
			item('/admin/blacklists', '🚫', 'Blacklists', { adminOnly: true, fullBleed: true, hidesPageTitle: true }),
			item('/admin/featured-items', '⭐', 'Featured Items', {
				adminOnly: true,
				fullBleed: true,
				hidesPageTitle: true,
			}),
		],
	},
]

/**
 * The metadata union: every route the layout's lookups must still see (back
 * rules, titles, full-bleed, tabs). Render one audience's model instead.
 */
export const DASHBOARD_NAV: readonly NavSection[] = [...SELLER_NAV, ...BROWSE_NAV, ...ADMIN_NAV]

/**
 * The seller and admin configurations share the same sections on purpose: the
 * admin surface is part of the seller's configuration so a seller who is not an
 * admin sees it and *why* it is out of reach, instead of it vanishing silently.
 */
const SELLER_AND_ADMIN_NAV: readonly NavSection[] = [...SELLER_NAV, ...ADMIN_NAV]

/** The model an experience's navigation renders. */
export function navSectionsFor(experience: Experience): readonly NavSection[] {
	if (experience === 'browse') return BROWSE_NAV
	return SELLER_AND_ADMIN_NAV
}

/** The small links under the sidebar's sections. */
export const DASHBOARD_FOOTER_LINKS: readonly NavTab[] = [{ path: '/dashboard/about', title: 'About' }]

/**
 * Back-navigation rules, in match order. `notExact` keeps a section root from
 * matching its own detail-route rule.
 */
export const DASHBOARD_BACK_RULES: readonly NavBackRule[] = [
	{
		prefix: '/dashboard/products/products/',
		exact: '/dashboard/products/products/new',
		parentPath: '/dashboard/products/products',
		label: '📦 Products',
	},
	{
		prefix: '/dashboard/products/products/',
		notExact: '/dashboard/products/products',
		parentPath: '/dashboard/products/products',
		label: '📦 Products',
	},
	{
		prefix: '/dashboard/products/collections/',
		exact: '/dashboard/products/collections/new',
		parentPath: '/dashboard/products/collections',
		label: '🗂️ Collections',
	},
	{
		prefix: '/dashboard/products/collections/',
		notExact: '/dashboard/products/collections',
		parentPath: '/dashboard/products/collections',
		label: '🗂️ Collections',
	},
	{
		prefix: '/dashboard/products/auctions/',
		notExact: '/dashboard/products/auctions',
		parentPath: '/dashboard/products/auctions',
		label: '🔨 Auctions',
	},
	// Migration Tool is opened from Products, so it goes back there (ADR-0041).
	{
		prefix: '/dashboard/products/migration-tool',
		parentPath: '/dashboard/products/products',
		label: '📦 Products',
	},
	{ prefix: '/dashboard/orders/', notExact: '/dashboard/orders', parentPath: null, label: 'Orders' },
	{
		prefix: '/messages/',
		notExact: '/messages',
		parentPath: '/messages',
		label: '✉️ Messages',
	},
]

/** Joins an item's emoji and label into the single visible string renderers show. */
export function navItemLabel(entry: Pick<NavItem, 'emoji' | 'title'>): string {
	return `${entry.emoji} ${entry.title}`
}

/**
 * Whether `pathname` belongs to `itemPath`. Mirrors TanStack Router's
 * `fuzzy: true` match, which the layout relied on: the item's own path and any
 * of its descendants are active, but a longer sibling path is not.
 */
export function isNavItemActive(pathname: string, itemPath: string): boolean {
	if (pathname === itemPath) return true
	return pathname.startsWith(itemPath.endsWith('/') ? itemPath : `${itemPath}/`)
}

/** Sums the counters an item declares. Unknown or missing keys count as zero. */
export function resolveBadgeCount(item: Pick<NavItem, 'badgeKeys'>, counts: NavBadgeCounts): number {
	if (!item.badgeKeys?.length) return 0
	return item.badgeKeys.reduce((total, key) => total + (counts[key] ?? 0), 0)
}

/** The reason shown for an item the viewer's role cannot open. */
const ADMIN_LOCK_REASON = 'Admin only'

/**
 * Filters the model for the viewer and resolves badges and active state.
 *
 * `isAdminLoading` reproduces the original behaviour of showing every section
 * while the admin check is still in flight, so the sidebar does not flicker.
 *
 * `keepUnavailable` keeps role-gated items that the viewer cannot open and
 * marks them with `lockedReason`, so the sidebar can explain their absence.
 * It defaults to `false`, preserving the original drop behaviour for callers
 * that have nowhere to render the explanation.
 */
export function resolveNavView(
	model: readonly NavSection[],
	pathname: string,
	counts: NavBadgeCounts,
	options: { isAdmin: boolean; isAdminLoading?: boolean; keepUnavailable?: boolean },
): NavSectionView[] {
	const { isAdmin, isAdminLoading = false, keepUnavailable = false } = options

	// Only the most specific match is active, so "Site homepage" and "Pages"
	// are not both lit on the home page's editor. Locked rows never become active.
	let activePath: string | null = null
	let best = -1
	for (const section of model) {
		if (!(isAdminLoading || !section.adminOnly || isAdmin || keepUnavailable)) continue
		for (const entry of section.items) {
			const locked = !isAdminLoading && !isAdmin && (!!entry.adminOnly || !!section.adminOnly)
			if (entry.hiddenInSidebar || locked) continue
			const length = navItemMatchLength(pathname, entry)
			if (length > best) {
				best = length
				activePath = entry.path
			}
		}
	}

	return model
		.filter((section) => isAdminLoading || !section.adminOnly || isAdmin || keepUnavailable)
		.map((section) => ({
			title: section.title,
			items: section.items
				.filter((entry) => {
					const locked = !isAdminLoading && !isAdmin && (!!entry.adminOnly || !!section.adminOnly)
					return !entry.hiddenInSidebar && (!locked || keepUnavailable)
				})
				.map((entry) => {
					const locked = !isAdminLoading && !isAdmin && (!!entry.adminOnly || !!section.adminOnly)
					return {
						...entry,
						badgeCount: resolveBadgeCount(entry, counts),
						active: !locked && best >= 0 && entry.path === activePath,
						...(locked ? { lockedReason: ADMIN_LOCK_REASON } : {}),
					}
				}),
		}))
		.filter((section) => section.items.length > 0)
}

/** How specifically `entry` matches `pathname`: the longest matching path, or -1. */
export function navItemMatchLength(pathname: string, entry: Pick<NavItem, 'path' | 'alsoActiveOn'>): number {
	let best = -1
	for (const candidate of [entry.path, ...(entry.alsoActiveOn ?? [])]) {
		if (isNavItemActive(pathname, candidate) && candidate.length > best) best = candidate.length
	}
	return best
}

/**
 * The tabs to show above the content for `pathname`, or `null` when the
 * route is not part of a merged page.
 */
export function resolveNavTabs(model: readonly NavSection[], pathname: string): NavTabView[] | null {
	const owner = findNavItem(model, pathname)
	if (!owner?.tabs?.length) return null
	return owner.tabs.map((tab) => ({ ...tab, active: isNavItemActive(pathname, tab.path) }))
}

/**
 * Whether a section stays open: folded sections open again while they hold
 * the current page, so you never lose your place.
 */
export function isNavSectionOpen(section: Pick<NavSectionView, 'title' | 'items'>, collapsed: ReadonlySet<string>): boolean {
	if (!collapsed.has(section.title)) return true
	return section.items.some((entry) => entry.active)
}

/** Finds the nav item that owns `pathname`, if any: the most specific match. */
export function findNavItem(model: readonly NavSection[], pathname: string): NavItem | undefined {
	let found: NavItem | undefined
	let best = -1
	for (const section of model) {
		for (const entry of section.items) {
			if (!isNavItemActive(pathname, entry.path)) continue
			if (entry.path.length > best) {
				best = entry.path.length
				found = entry
			}
		}
	}
	return found
}

/** The emoji for the current route, used by the mobile header. */
export function findNavEmoji(model: readonly NavSection[], pathname: string): string | null {
	return findNavItem(model, pathname)?.emoji ?? null
}

/**
 * Resolves the back control for `pathname`, or `null` when the route has none.
 *
 * `null` return means "no back control"; a `{ kind: 'history' }` target means
 * "go back in browser history", which is what order details need because they
 * are reachable from either sales or purchases.
 */
export function resolveBackTarget(pathname: string, rules: readonly NavBackRule[] = DASHBOARD_BACK_RULES): NavBackTarget | null {
	for (const rule of rules) {
		const matchesPrefix = pathname.startsWith(rule.prefix)
		const matchesExact = rule.exact !== undefined && pathname === rule.exact
		if (!matchesPrefix && !matchesExact) continue
		if (rule.notExact !== undefined && pathname === rule.notExact) continue
		if (rule.parentPath === null) return { kind: 'history', label: rule.label }
		return { kind: 'route', path: rule.parentPath, label: rule.label }
	}
	return null
}

/**
 * Whether the route is a full-page editor workspace (the Puck page builders).
 *
 * These need every pixel for the three editor columns plus the live preview,
 * so on desktop the shell folds the dashboard menu away and drops the content
 * panel's max width. The page list itself (`/admin/pages`)
 * is an ordinary settings page and keeps the menu.
 */
export function isEditorWorkspaceRoute(pathname: string): boolean {
	if (pathname === '/dashboard/account/profile-page') return true
	return /^\/admin\/pages\/[^/]+\/?$/.test(pathname)
}

/** Whether the route's content renders edge-to-edge instead of inside the padded panel. */
export function isFullBleedRoute(model: readonly NavSection[], pathname: string): boolean {
	return findNavItem(model, pathname)?.fullBleed ?? false
}

/**
 * Whether the shell should render its own page-title heading for this route.
 *
 * Replaces the twice-duplicated 22-branch condition list: routes that already
 * render their own heading declare `hidesPageTitle`. The dashboard root shows
 * the "Dashboard" heading instead.
 */
export function showsPageTitle(model: readonly NavSection[], pathname: string, hideWhenBackButton = false): boolean {
	if (pathname === '/dashboard') return false
	if (hideWhenBackButton && resolveBackTarget(pathname) !== null) return false
	const entry = findNavItem(model, pathname)
	return !(entry?.hidesPageTitle ?? false)
}
