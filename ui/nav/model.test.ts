import { describe, expect, test } from 'bun:test'
import {
	ADMIN_NAV,
	DASHBOARD_NAV,
	SELLER_NAV,
	findNavEmoji,
	findNavItem,
	isFullBleedRoute,
	isEditorWorkspaceRoute,
	isWidePanelRoute,
	isNavItemActive,
	navItemLabel,
	resolveBackTarget,
	resolveBadgeCount,
	resolveNavView,
	showsPageTitle,
	isNavSectionOpen,
	navSectionsFor,
	resolveNavTabs,
	type NavSection,
	type NavSectionView,
} from './model'
import { navConfigFor } from './config'

/**
 * The original dashboard navigation was a 132-line table in
 * `src/config/dashboardNavigation.ts`, with the emoji baked into the title
 * string and four separate hardcoded path tables derived from it in
 * `platform/web/routes/_dashboard-layout.tsx`. These expectations are copied
 * from that original data so a transcription slip fails the suite instead of
 * silently changing the sidebar.
 */
type ExpectedRow = readonly [path: string, emoji: string, title: string, shown: boolean]

/**
 * The seller's menu as ADR-0041 arranges it: [path, emoji, title, shown in the
 * sidebar]. Hidden routes keep their metadata so old links and titles work.
 */
const SELLER_EXPECTED: ReadonlyArray<ExpectedRow> = [
	['/dashboard/home/sales', '💰', 'Sales', true],
	['/dashboard/home/messages', '✉️', 'Messages', true],
	['/dashboard/home/notifications', '🔔', 'Notifications', true],
	['/dashboard/home/circular-economy', '♻️', 'Circular Economy', true],
	['/dashboard/catalog/products', '📦', 'Products', true],
	['/dashboard/catalog/auctions', '🔨', 'Auctions', true],
	['/dashboard/catalog/collections', '🗂️', 'Collections', true],
	['/dashboard/catalog/lists', '📋', 'Lists', true],
	['/dashboard/catalog/shipping-options', '📫', 'Shipping Options', true],
	['/dashboard/catalog/storefront', '🎨', 'Storefront', true],
	['/dashboard/catalog/migration-tool', '🔄', 'Migration Tool', false],
	['/dashboard/account/profile', '👤', 'Profile', true],
	['/dashboard/account/receiving-payments', '💸', 'Receive Payments', true],
	['/dashboard/account/vanity-url', '✨', 'Your address', true],
	['/dashboard/account/nostr-address', '📧', 'Nostr Address', false],
	['/dashboard/account/invites', '🔗', 'Invites', true],
	['/dashboard/account/causes', '📣', 'Causes', false],
	['/dashboard/profile', '👤', 'Profile', false],
	['/dashboard/other/about', 'ℹ️', 'About', true],
	['/dashboard/other/preferences', '⚙️', 'Preferences', true],
]

/** The buyer's items, now in the browse experience (ADR-0049 item 5). */
const BROWSE_EXPECTED: ReadonlyArray<ExpectedRow> = [
	['/purchases', '🛍️', 'Your Purchases', true],
	['/bids', '🧾', 'Bids', true],
	['/notifications', '🔔', 'Notifications', true],
	['/preferences', '⚙️', 'Preferences', true],
	['/wallet', '💳', 'Wallet', true],
]

/** The admin-only surface, now under its own `/admin` prefix. */
const ADMIN_EXPECTED: ReadonlyArray<ExpectedRow> = [
	['/admin/pages/home', '🏠', 'Site homepage', true],
	['/admin/pages', '📄', 'Pages', true],
	['/admin/lists', '📋', 'Lists', true],
	['/admin/app-miscelleneous', '⚙️', 'App Miscellaneous', true],
	['/admin/team', '👥', 'Team', true],
	['/admin/relays', '📡', 'Relays', true],
	['/admin/chain', '⛓️', 'Chain', true],
	['/admin/blacklists', '🚫', 'Blacklists', true],
	['/admin/featured-items', '⭐', 'Featured Items', true],
	['/admin/plugins', '🧩', 'Plugins', true],
	['/admin/security', '🛡️', 'Security', true],
	['/admin/tip-jar', '⚡', 'Tip Jar', true],
	['/admin/fake-auctions', '🔨', 'Fake Auctions', true],
]

const EXPECTED: ReadonlyArray<ExpectedRow> = [...SELLER_EXPECTED, ...ADMIN_EXPECTED]
const allItems = DASHBOARD_NAV.flatMap((section) => section.items)

const rowsOf = (model: readonly NavSection[]) =>
	model.flatMap((section) => section.items).map((entry) => [entry.path, entry.emoji, entry.title, !entry.hiddenInSidebar] as const)

describe('SELLER_NAV shape', () => {
	test('keeps every seller route, with its emoji, title and sidebar visibility', () => {
		expect(rowsOf(SELLER_NAV)).toEqual(SELLER_EXPECTED.map((row) => [...row]))
	})

	test('section order and headings', () => {
		expect(SELLER_NAV.map((section) => section.title)).toEqual(['HOME', 'CATALOG', 'ACCOUNT', 'OTHER'])
	})

	test('every item path sits under a dashboard category prefix', () => {
		// The dashboard category prefix is part of the address now (ADR-0041):
		// HOME / CATALOG / ACCOUNT / OTHER map onto /dashboard/<slug>/. Asserting
		// it here keeps a stale prefix from silently regressing a row. The one
		// exception is `/dashboard/profile` — the seller's page-twin metadata for
		// the public profile URL, which is not renamed and belongs to no category.
		const slugs = ['home', 'catalog', 'account', 'other']
		for (const entry of SELLER_NAV.flatMap((section) => section.items)) {
			const underCategory = slugs.some((slug) => entry.path.startsWith(`/dashboard/${slug}/`))
			expect(entry.path === '/dashboard/profile' || underCategory).toBe(true)
		}
	})

	test('contains no buyer or admin-only item', () => {
		// The new `/dashboard/home/messages`, `/dashboard/home/notifications`,
		// `/dashboard/other/preferences` and `/dashboard/profile` paths are the
		// seller's own twins, distinct strings from the browse `/messages`,
		// `/notifications`, `/preferences`; `/wallet` stays a buyer path and must
		// not appear in the seller model.
		const buyerPaths = new Set(BROWSE_EXPECTED.map(([path]) => path))
		const adminPaths = new Set(ADMIN_EXPECTED.map(([path]) => path))
		expect(buyerPaths.has('/wallet')).toBe(true)
		for (const entry of SELLER_NAV.flatMap((section) => section.items)) {
			expect(buyerPaths.has(entry.path)).toBe(false)
			expect(adminPaths.has(entry.path)).toBe(false)
			expect(entry.adminOnly).toBeFalsy()
		}
	})

	test('CATALOG holds the storefront builder, moved from the old WEBSITE section', () => {
		const catalog = SELLER_NAV.find((section) => section.title === 'CATALOG')
		const storefront = catalog?.items.find((entry) => entry.title === 'Storefront')
		expect(storefront?.path).toBe('/dashboard/catalog/storefront')
		expect(storefront?.fullBleed).toBe(true)
		expect(storefront?.hidesPageTitle).toBe(true)
		expect(storefront?.adminOnly).toBeFalsy()
	})
})

describe('ADMIN_NAV shape', () => {
	test('keeps every admin route, with its emoji, title and sidebar visibility', () => {
		expect(rowsOf(ADMIN_NAV)).toEqual(ADMIN_EXPECTED.map((row) => [...row]))
	})

	test('section order and headings', () => {
		expect(ADMIN_NAV.map((section) => section.title)).toEqual(['SITE', 'APP SETTINGS', 'PLUGINS'])
	})

	test('every admin item is admin-only', () => {
		expect(ADMIN_NAV.flatMap((section) => section.items).every((entry) => entry.adminOnly === true)).toBe(true)
	})

	test('APP SETTINGS stays admin-only at section and item level', () => {
		const settings = ADMIN_NAV.find((section) => section.title === 'APP SETTINGS')
		expect(settings?.adminOnly).toBe(true)
		expect(settings?.items.every((entry) => entry.adminOnly === true)).toBe(true)
	})
})

describe('DASHBOARD_NAV metadata union', () => {
	test('concatenates the seller and admin models', () => {
		expect(DASHBOARD_NAV.map((section) => section.title)).toEqual([
			...SELLER_NAV.map((section) => section.title),
			...ADMIN_NAV.map((section) => section.title),
		])
		expect(rowsOf(DASHBOARD_NAV)).toEqual(EXPECTED.map((row) => [...row]))
	})

	test('a seller sees 20 rows or fewer, an admin 26 or fewer', () => {
		const rows = (isAdmin: boolean) =>
			resolveNavView(DASHBOARD_NAV, '/dashboard', {}, { isAdmin }).reduce((total, section) => total + section.items.length, 0)
		expect(rows(false)).toBeLessThanOrEqual(20)
		expect(rows(true)).toBeLessThanOrEqual(26)
	})

	test('has no duplicate paths', () => {
		const paths = allItems.map((entry) => entry.path)
		expect(new Set(paths).size).toBe(paths.length)
	})

	test('navItemLabel reproduces the original "emoji title" string', () => {
		const sales = allItems.find((entry) => entry.path === '/dashboard/home/sales')
		expect(sales && navItemLabel(sales)).toBe('💰 Sales')
	})
})

describe('navSectionsFor', () => {
	test('browse renders no panel model — its destinations come from navItems', () => {
		expect(navSectionsFor('browse')).toEqual([])
	})

	// The admin surface is its own experience, not a folded-in section of the
	// seller's: a seller who is not an admin sees the seller's rows and reaches
	// the admin console through its own prefix and gate (ADR-0049 §1, §2).
	test('each experience renders its own model', () => {
		expect(navSectionsFor('seller')).toBe(SELLER_NAV)
		expect(navSectionsFor('admin')).toBe(ADMIN_NAV)
		expect(navSectionsFor('seller')).not.toBe(navSectionsFor('admin'))
	})

	test('the seller model carries no admin rows', () => {
		const sellerPaths = navSectionsFor('seller').flatMap((section) => section.items.map((entry) => entry.path))
		expect(sellerPaths.some((path) => path.startsWith('/admin'))).toBe(false)
	})
})

describe('navConfigFor', () => {
	test('only browse shows the product search', () => {
		expect(navConfigFor('browse').search).toBe(true)
		expect(navConfigFor('seller').search).toBe(false)
		expect(navConfigFor('admin').search).toBe(false)
	})

	test('sections come from navSectionsFor', () => {
		expect(navConfigFor('browse').sections).toEqual([])
		expect(navConfigFor('seller').sections).toBe(navSectionsFor('seller'))
		expect(navConfigFor('admin').sections).toBe(navSectionsFor('admin'))
	})
})

describe('merged pages and folding (ADR-0041)', () => {
	const activeTitles = (pathname: string) =>
		resolveNavView(DASHBOARD_NAV, pathname, {}, { isAdmin: true })
			.flatMap((section) => section.items)
			.filter((entry) => entry.active)
			.map((entry) => entry.title)

	test('Receive Payments is its own item, and Your address stays lit on both halves', () => {
		expect(activeTitles('/dashboard/account/receiving-payments')).toEqual(['Receive Payments'])
		expect(activeTitles('/dashboard/account/vanity-url')).toEqual(['Your address'])
		expect(activeTitles('/dashboard/account/nostr-address')).toEqual(['Your address'])
	})

	test('only the most specific item is lit: Site homepage, not Pages too', () => {
		expect(activeTitles('/admin/pages/home')).toEqual(['Site homepage'])
		expect(activeTitles('/admin/pages/about-us')).toEqual(['Pages'])
		expect(activeTitles('/admin/pages')).toEqual(['Pages'])
	})

	test('Migration Tool keeps its route but leaves the sidebar; About is an OTHER row now', () => {
		const titles = resolveNavView(DASHBOARD_NAV, '/dashboard', {}, { isAdmin: true }).flatMap((section) =>
			section.items.map((entry) => entry.title),
		)
		expect(titles).not.toContain('Migration Tool')
		expect(titles).toContain('About')
		expect(findNavItem(DASHBOARD_NAV, '/dashboard/catalog/migration-tool')?.fullBleed).toBe(true)
		expect(resolveBackTarget('/dashboard/catalog/migration-tool')).toEqual({
			kind: 'route',
			path: '/dashboard/catalog/products',
			label: '📦 Products',
		})
	})

	test('tabs show on a merged page and nowhere else', () => {
		// Receive Payments is a lone item now: no tabs of its own to draw.
		expect(resolveNavTabs(DASHBOARD_NAV, '/dashboard/account/receiving-payments')).toBeNull()
		expect(resolveNavTabs(DASHBOARD_NAV, '/dashboard/account/vanity-url')?.map((tab) => tab.active)).toEqual([true, false])
		expect(resolveNavTabs(DASHBOARD_NAV, '/dashboard/account/nostr-address')?.map((tab) => tab.active)).toEqual([false, true])
		expect(resolveNavTabs(DASHBOARD_NAV, '/dashboard/home/sales')).toBeNull()
	})

	test('a folded section reopens while it holds the current page', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard/catalog/products', {}, { isAdmin: false })
		const products = view.find((section) => section.title === 'CATALOG')!
		const sales = view.find((section) => section.title === 'HOME')!
		const folded = new Set(['CATALOG', 'HOME'])
		expect(isNavSectionOpen(products, folded)).toBe(true)
		expect(isNavSectionOpen(sales, folded)).toBe(false)
		expect(isNavSectionOpen(sales, new Set())).toBe(true)
	})
})

describe('isNavItemActive', () => {
	test('matches the item itself', () => {
		expect(isNavItemActive('/dashboard/catalog/products', '/dashboard/catalog/products')).toBe(true)
	})

	test('matches descendants, the way fuzzy routing did', () => {
		expect(isNavItemActive('/dashboard/catalog/products/new', '/dashboard/catalog/products')).toBe(true)
		expect(isNavItemActive('/dashboard/catalog/products/abc123', '/dashboard/catalog/products')).toBe(true)
		expect(isNavItemActive('/messages/npub1xyz', '/messages')).toBe(true)
	})

	test('does not match a sibling that merely shares a prefix', () => {
		expect(isNavItemActive('/dashboard/catalog/auctions', '/dashboard/catalog/products')).toBe(false)
		expect(isNavItemActive('/bids', '/bidsomething')).toBe(false)
	})

	test('does not match unrelated routes', () => {
		expect(isNavItemActive('/dashboard', '/dashboard/catalog/products')).toBe(false)
	})
})

describe('resolveBadgeCount', () => {
	test('returns zero when the item declares no badge keys', () => {
		expect(resolveBadgeCount({}, { unseenOrders: 5 })).toBe(0)
		expect(resolveBadgeCount({ badgeKeys: [] }, { unseenOrders: 5 })).toBe(0)
	})

	test('sums the declared counters, matching the original auction badge', () => {
		const auctions = allItems.find((entry) => entry.path === '/dashboard/catalog/auctions')
		expect(auctions).toBeDefined()
		expect(
			resolveBadgeCount(auctions!, {
				unseenAuctionBids: 1,
				unseenAuctionLiveChatComments: 2,
				unseenAuctionThreadComments: 3,
				unseenScheduledAuctionsNowLive: 4,
				unseenAuctionSettlementBegins: 5,
			}),
		).toBe(15)
	})

	test('treats a missing counter as zero', () => {
		expect(resolveBadgeCount({ badgeKeys: ['unseenOrders', 'unseenMessages'] }, { unseenOrders: 3 })).toBe(3)
	})
})

const noCounts = {}

const adminItemsOf = (view: readonly NavSectionView[]) =>
	view.flatMap((section) => section.items).filter((entry) => entry.path.startsWith('/admin/'))

describe('resolveNavView', () => {
	test('hides admin-only sections and items from non-admins and drops empty sections', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard', noCounts, { isAdmin: false })
		expect(view.map((section) => section.title)).toEqual(['HOME', 'CATALOG', 'ACCOUNT', 'OTHER'])
		expect(view.flatMap((section) => section.items).some((entry) => entry.adminOnly)).toBe(false)
	})

	test('shows every section with visible items to admins', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard', noCounts, { isAdmin: true })
		expect(view.map((section) => section.title)).toEqual(['HOME', 'CATALOG', 'ACCOUNT', 'OTHER', 'SITE', 'APP SETTINGS', 'PLUGINS'])
	})

	test('a plugin row appears only once the site adds that plugin', () => {
		const paths = (plugins?: ReadonlySet<string>) =>
			resolveNavView(ADMIN_NAV, '/admin/plugins', noCounts, { isAdmin: true, addedPlugins: plugins })
				.flatMap((section) => section.items)
				.map((entry) => entry.path)
		expect(paths()).toContain('/admin/plugins')
		expect(paths()).not.toContain('/admin/security')
		expect(paths(new Set(['plebeian.security-audit']))).toContain('/admin/security')
		expect(paths()).not.toContain('/admin/tip-jar')
		expect(paths(new Set(['plebeian.tip-jar']))).toContain('/admin/tip-jar')
		expect(paths()).not.toContain('/admin/fake-auctions')
		expect(paths(new Set(['plebeian.fake-auctions']))).toContain('/admin/fake-auctions')
	})

	test('shows every section while the admin check is still loading', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard', noCounts, { isAdmin: false, isAdminLoading: true })
		expect(view.map((section) => section.title)).toContain('APP SETTINGS')
	})

	test('drops the admin rows for a viewer who is not an admin', () => {
		// No locked rows: the admin model is not this experience's (ADR-0049 §2).
		const view = resolveNavView(ADMIN_NAV, '/dashboard', noCounts, { isAdmin: false })
		expect(view.flatMap((section) => section.items)).toEqual([])
	})

	test('drops a gated row without lighting anything else', () => {
		const view = resolveNavView(ADMIN_NAV, '/admin/team', noCounts, { isAdmin: false })
		expect(view.flatMap((section) => section.items).filter((entry) => entry.active)).toEqual([])
	})

	test('an admin sees every admin row, active where it matches', () => {
		const view = resolveNavView(ADMIN_NAV, '/admin/team', noCounts, { isAdmin: true })
		const active = view.flatMap((section) => section.items).filter((entry) => entry.active)
		expect(active.map((entry) => entry.path)).toEqual(['/admin/team'])
	})

	test('marks exactly the owning item active for a detail route', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard/catalog/products/abc', noCounts, { isAdmin: false })
		const active = view.flatMap((section) => section.items).filter((entry) => entry.active)
		expect(active.map((entry) => entry.path)).toEqual(['/dashboard/catalog/products'])
	})

	test('resolves badges from the supplied counts', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard', { unseenOrders: 7 }, { isAdmin: false })
		const sales = view.flatMap((section) => section.items).find((entry) => entry.path === '/dashboard/home/sales')
		expect(sales?.badgeCount).toBe(7)
	})

	test('does not mutate the source model', () => {
		resolveNavView(DASHBOARD_NAV, '/dashboard/home/sales', { unseenOrders: 1 }, { isAdmin: true })
		expect(allItems.every((entry) => !('badgeCount' in entry) && !('active' in entry))).toBe(true)
	})
})

describe('findNavItem / findNavEmoji', () => {
	test('finds the owning item for a nested route', () => {
		expect(findNavItem(DASHBOARD_NAV, '/dashboard/home/messages/npub1abc')?.title).toBe('Messages')
	})

	test('answers for the seller profile twin so the layout can gate its chrome', () => {
		expect(findNavItem(DASHBOARD_NAV, '/dashboard/profile/npub1abc')?.path).toBe('/dashboard/profile')
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard/profile/npub1abc')).toBe(true)
		expect(showsPageTitle(DASHBOARD_NAV, '/dashboard/profile/npub1abc')).toBe(false)
	})

	test('returns undefined for a route no item owns', () => {
		expect(findNavItem(DASHBOARD_NAV, '/dashboard')).toBeUndefined()
		expect(findNavItem(DASHBOARD_NAV, '/checkout')).toBeUndefined()
	})

	test('returns the emoji without parsing the title', () => {
		expect(findNavEmoji(DASHBOARD_NAV, '/dashboard/catalog/auctions')).toBe('🔨')
		expect(findNavEmoji(DASHBOARD_NAV, '/dashboard')).toBeNull()
	})
})

describe('resolveBackTarget', () => {
	test('routes product edit and create pages back to the products list', () => {
		expect(resolveBackTarget('/dashboard/catalog/products/new')).toEqual({
			kind: 'route',
			path: '/dashboard/catalog/products',
			label: '📦 Products',
		})
		expect(resolveBackTarget('/dashboard/catalog/products/abc123')).toEqual({
			kind: 'route',
			path: '/dashboard/catalog/products',
			label: '📦 Products',
		})
	})

	test('gives no back control on a section root', () => {
		expect(resolveBackTarget('/dashboard/catalog/products')).toBeNull()
		expect(resolveBackTarget('/dashboard/catalog/auctions')).toBeNull()
		expect(resolveBackTarget('/messages')).toBeNull()
		expect(resolveBackTarget('/dashboard/home/messages')).toBeNull()
	})

	test('routes collection and auction details to their parents', () => {
		expect(resolveBackTarget('/dashboard/catalog/collections/c1')).toEqual({
			kind: 'route',
			path: '/dashboard/catalog/collections',
			label: '🗂️ Collections',
		})
		expect(resolveBackTarget('/dashboard/catalog/auctions/a1')).toEqual({
			kind: 'route',
			path: '/dashboard/catalog/auctions',
			label: '🔨 Auctions',
		})
		expect(resolveBackTarget('/messages/npub1abc')).toEqual({
			kind: 'route',
			path: '/messages',
			label: '✉️ Messages',
		})
		expect(resolveBackTarget('/dashboard/home/messages/npub1abc')).toEqual({
			kind: 'route',
			path: '/dashboard/home/messages',
			label: '✉️ Messages',
		})
	})

	test('uses browser history for order details, which are reachable from two places', () => {
		expect(resolveBackTarget('/dashboard/orders/o1')).toEqual({ kind: 'history', label: 'Orders' })
	})

	test('returns null for routes with no back rule', () => {
		expect(resolveBackTarget('/dashboard')).toBeNull()
		expect(resolveBackTarget('/dashboard/other/about')).toBeNull()
		expect(resolveBackTarget('/dashboard/account/profile')).toBeNull()
	})
})

describe('isFullBleedRoute', () => {
	test('is true for the routes the legacy p-0 chain listed', () => {
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard/home/sales')).toBe(true)
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard/catalog/migration-tool')).toBe(true)
		expect(isFullBleedRoute(DASHBOARD_NAV, '/admin/team')).toBe(true)
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard/other/about')).toBe(true)
	})

	test('is false for routes outside the navigation', () => {
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard')).toBe(false)
		expect(isFullBleedRoute(DASHBOARD_NAV, '/checkout')).toBe(false)
	})
})

describe('isEditorWorkspaceRoute', () => {
	test('is true for the two page builders', () => {
		expect(isEditorWorkspaceRoute('/admin/pages/home')).toBe(true)
		expect(isEditorWorkspaceRoute('/admin/pages/about-us/')).toBe(true)
		expect(isEditorWorkspaceRoute('/dashboard/catalog/storefront')).toBe(true)
	})

	test('is false for the page list and ordinary settings pages', () => {
		expect(isEditorWorkspaceRoute('/admin/pages')).toBe(false)
		expect(isEditorWorkspaceRoute('/admin/pages/')).toBe(false)
		expect(isEditorWorkspaceRoute('/admin/routes')).toBe(false)
		expect(isEditorWorkspaceRoute('/dashboard/account/profile')).toBe(false)
	})
})

describe('showsPageTitle', () => {
	test('never shows a page title on the dashboard root', () => {
		expect(showsPageTitle(DASHBOARD_NAV, '/dashboard')).toBe(false)
	})

	test('shows a title only for routes not declared to hide it', () => {
		expect(showsPageTitle(DASHBOARD_NAV, '/dashboard/catalog/products')).toBe(false)
		expect(showsPageTitle(DASHBOARD_NAV, '/dashboard/account/profile')).toBe(false)
	})

	test('suppresses the title when a back control already provides the context', () => {
		expect(showsPageTitle(DASHBOARD_NAV, '/dashboard/orders/o1', true)).toBe(false)
	})

	test('replaces the legacy condition list, which referenced a route no item defines', () => {
		// The old title lists named /dashboard/products/receiving-payments, which is
		// not a route or a nav item; the model derives the answer from real data.
		expect(findNavItem(DASHBOARD_NAV, '/dashboard/products/receiving-payments')).toBeUndefined()
	})
})

describe('isWidePanelRoute', () => {
	test('only the Pages screen itself is wide', () => {
		expect(isWidePanelRoute('/admin/pages')).toBe(true)
		expect(isWidePanelRoute('/admin/pages/')).toBe(true)
		expect(isWidePanelRoute('/admin/pages/home')).toBe(false)
		expect(isWidePanelRoute('/admin/team')).toBe(false)
	})
})
