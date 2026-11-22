import { describe, expect, test } from 'bun:test'
import {
	DASHBOARD_NAV,
	findNavEmoji,
	findNavItem,
	isFullBleedRoute,
	isEditorWorkspaceRoute,
	isNavItemActive,
	navItemLabel,
	resolveBackTarget,
	resolveBadgeCount,
	resolveNavView,
	shouldShowSidebarOnMobile,
	showsPageTitle,
	DASHBOARD_FOOTER_LINKS,
	isNavSectionOpen,
	resolveNavTabs,
} from './model'

/**
 * The original dashboard navigation was a 132-line table in
 * `src/config/dashboardNavigation.ts`, with the emoji baked into the title
 * string and four separate hardcoded path tables derived from it in
 * `platform/web/routes/_dashboard-layout.tsx`. These expectations are copied
 * from that original data so a transcription slip fails the suite instead of
 * silently changing the sidebar.
 */
/**
 * The menu as ADR-0041 arranges it: [path, emoji, title, shown in the sidebar].
 * Every original route is still here (hidden ones keep their metadata), so
 * old links, titles and full-bleed layout keep working.
 */
const EXPECTED: ReadonlyArray<readonly [path: string, emoji: string, title: string, shown: boolean]> = [
	['/dashboard/sales/sales', '💰', 'Sales', true],
	['/dashboard/sales/messages', '✉️', 'Messages', true],
	['/dashboard/sales/circular-economy', '♻️', 'Circular Economy', true],
	['/dashboard/products/products', '📦', 'Products', true],
	['/dashboard/products/auctions', '🔨', 'Auctions', true],
	['/dashboard/products/bids', '🧾', 'Bids', true],
	['/dashboard/products/collections', '🗂️', 'Collections', true],
	['/dashboard/products/shipping-options', '📫', 'Shipping Options', true],
	['/dashboard/products/migration-tool', '🔄', 'Migration Tool', false],
	['/dashboard/account/profile', '👤', 'Profile', true],
	['/dashboard/account/making-payments', '💳', 'Payments', true],
	['/dashboard/account/receiving-payments', '💸', 'Receive Payments', false],
	['/dashboard/account/vanity-url', '✨', 'Your address', true],
	['/dashboard/account/nostr-address', '📧', 'Nostr Address', false],
	['/dashboard/account/invites', '🔗', 'Invites', true],
	['/dashboard/account/causes', '📣', 'Causes', false],
	['/dashboard/account/your-purchases', '🛍️', 'Your Purchases', true],
	['/dashboard/account/network', '🌐', 'Network', true],
	['/dashboard/account/preferences', '⚙️', 'Preferences', true],
	['/dashboard/account/profile-page', '🎨', 'My page', true],
	['/dashboard/app-settings/pages/home', '🏠', 'Site homepage', true],
	['/dashboard/app-settings/pages', '📄', 'Pages', true],
	['/dashboard/app-settings/routes', '🧭', 'Routes', false],
	['/dashboard/app-settings/app-miscelleneous', '⚙️', 'App Miscellaneous', true],
	['/dashboard/app-settings/team', '👥', 'Team', true],
	['/dashboard/app-settings/relays', '📡', 'Relays', true],
	['/dashboard/app-settings/blacklists', '🚫', 'Blacklists', true],
	['/dashboard/app-settings/featured-items', '⭐', 'Featured Items', true],
	['/dashboard/about', 'ℹ️', 'About', false],
]

const allItems = DASHBOARD_NAV.flatMap((section) => section.items)

describe('DASHBOARD_NAV shape (ADR-0041)', () => {
	test('keeps every route, with its emoji, title and sidebar visibility', () => {
		expect(allItems.map((entry) => [entry.path, entry.emoji, entry.title, !entry.hiddenInSidebar])).toEqual(EXPECTED.map((row) => [...row]))
	})

	test('section order and headings', () => {
		expect(DASHBOARD_NAV.map((section) => section.title)).toEqual(['SALES', 'PRODUCTS', 'ACCOUNT', 'WEBSITE', 'APP SETTINGS', 'INFO'])
	})

	test('APP SETTINGS stays admin-only at section and item level', () => {
		const settings = DASHBOARD_NAV.find((section) => section.title === 'APP SETTINGS')
		expect(settings?.adminOnly).toBe(true)
		expect(settings?.items.every((entry) => entry.adminOnly === true)).toBe(true)
	})

	test('WEBSITE shows sellers their own page and keeps the site pages admin-only', () => {
		const website = DASHBOARD_NAV.find((section) => section.title === 'WEBSITE')
		expect(website?.adminOnly).toBeFalsy()
		expect(website?.items.map((entry) => [entry.title, !!entry.adminOnly])).toEqual([
			['My page', false],
			['Site homepage', true],
			['Pages', true],
			['Routes', true],
		])
	})

	test('a seller sees 20 rows or fewer, an admin 24 or fewer', () => {
		const rows = (isAdmin: boolean) =>
			resolveNavView(DASHBOARD_NAV, '/dashboard', {}, { isAdmin }).reduce((total, section) => total + section.items.length, 0)
		expect(rows(false)).toBeLessThanOrEqual(20)
		expect(rows(true)).toBeLessThanOrEqual(24)
	})

	test('has no duplicate paths', () => {
		const paths = allItems.map((entry) => entry.path)
		expect(new Set(paths).size).toBe(paths.length)
	})

	test('navItemLabel reproduces the original "emoji title" string', () => {
		const sales = allItems.find((entry) => entry.path === '/dashboard/sales/sales')
		expect(sales && navItemLabel(sales)).toBe('💰 Sales')
	})
})

describe('merged pages and folding (ADR-0041)', () => {
	const activeTitles = (pathname: string) =>
		resolveNavView(DASHBOARD_NAV, pathname, {}, { isAdmin: true })
			.flatMap((section) => section.items)
			.filter((entry) => entry.active)
			.map((entry) => entry.title)

	test('Payments stays lit on either tab, and so does Your address', () => {
		expect(activeTitles('/dashboard/account/making-payments')).toEqual(['Payments'])
		expect(activeTitles('/dashboard/account/receiving-payments')).toEqual(['Payments'])
		expect(activeTitles('/dashboard/account/vanity-url')).toEqual(['Your address'])
		expect(activeTitles('/dashboard/account/nostr-address')).toEqual(['Your address'])
	})

	test('only the most specific item is lit: Site homepage, not Pages too', () => {
		expect(activeTitles('/dashboard/app-settings/pages/home')).toEqual(['Site homepage'])
		expect(activeTitles('/dashboard/app-settings/pages/about-us')).toEqual(['Pages'])
		expect(activeTitles('/dashboard/app-settings/pages')).toEqual(['Pages'])
	})

	test('Migration Tool and About keep their routes but leave the sidebar', () => {
		const titles = resolveNavView(DASHBOARD_NAV, '/dashboard', {}, { isAdmin: true }).flatMap((section) =>
			section.items.map((entry) => entry.title),
		)
		expect(titles).not.toContain('Migration Tool')
		expect(titles).not.toContain('About')
		expect(findNavItem(DASHBOARD_NAV, '/dashboard/products/migration-tool')?.fullBleed).toBe(true)
		expect(DASHBOARD_FOOTER_LINKS.map((link) => link.path)).toEqual(['/dashboard/about'])
		expect(resolveBackTarget('/dashboard/products/migration-tool')).toEqual({
			kind: 'route',
			path: '/dashboard/products/products',
			label: '📦 Products',
		})
	})

	test('tabs show on both halves of a merged page and nowhere else', () => {
		expect(resolveNavTabs(DASHBOARD_NAV, '/dashboard/account/receiving-payments')).toEqual([
			{ path: '/dashboard/account/making-payments', title: 'Make payments', active: false },
			{ path: '/dashboard/account/receiving-payments', title: 'Receive payments', active: true },
		])
		expect(resolveNavTabs(DASHBOARD_NAV, '/dashboard/account/nostr-address')?.map((tab) => tab.active)).toEqual([false, true])
		expect(resolveNavTabs(DASHBOARD_NAV, '/dashboard/sales/sales')).toBeNull()
	})

	test('a folded section reopens while it holds the current page', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard/products/bids', {}, { isAdmin: false })
		const products = view.find((section) => section.title === 'PRODUCTS')!
		const sales = view.find((section) => section.title === 'SALES')!
		const folded = new Set(['PRODUCTS', 'SALES'])
		expect(isNavSectionOpen(products, folded)).toBe(true)
		expect(isNavSectionOpen(sales, folded)).toBe(false)
		expect(isNavSectionOpen(sales, new Set())).toBe(true)
	})
})

describe('isNavItemActive', () => {
	test('matches the item itself', () => {
		expect(isNavItemActive('/dashboard/products/products', '/dashboard/products/products')).toBe(true)
	})

	test('matches descendants, the way fuzzy routing did', () => {
		expect(isNavItemActive('/dashboard/products/products/new', '/dashboard/products/products')).toBe(true)
		expect(isNavItemActive('/dashboard/products/products/abc123', '/dashboard/products/products')).toBe(true)
		expect(isNavItemActive('/dashboard/sales/messages/npub1xyz', '/dashboard/sales/messages')).toBe(true)
	})

	test('does not match a sibling that merely shares a prefix', () => {
		expect(isNavItemActive('/dashboard/products/auctions', '/dashboard/products/products')).toBe(false)
		expect(isNavItemActive('/dashboard/products/bids', '/dashboard/products/bidsomething')).toBe(false)
	})

	test('does not match unrelated routes', () => {
		expect(isNavItemActive('/dashboard', '/dashboard/products/products')).toBe(false)
	})
})

describe('resolveBadgeCount', () => {
	test('returns zero when the item declares no badge keys', () => {
		expect(resolveBadgeCount({}, { unseenOrders: 5 })).toBe(0)
		expect(resolveBadgeCount({ badgeKeys: [] }, { unseenOrders: 5 })).toBe(0)
	})

	test('sums the declared counters, matching the original auction badge', () => {
		const auctions = allItems.find((entry) => entry.path === '/dashboard/products/auctions')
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

describe('resolveNavView', () => {
	test('hides admin-only sections and items from non-admins and drops empty sections', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard', noCounts, { isAdmin: false })
		expect(view.map((section) => section.title)).toEqual(['SALES', 'PRODUCTS', 'ACCOUNT', 'WEBSITE'])
		expect(view.flatMap((section) => section.items).some((entry) => entry.adminOnly)).toBe(false)
	})

	test('shows every section with visible items to admins (INFO now lives in the footer)', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard', noCounts, { isAdmin: true })
		expect(view.map((section) => section.title)).toEqual(['SALES', 'PRODUCTS', 'ACCOUNT', 'WEBSITE', 'APP SETTINGS'])
	})

	test('shows every section while the admin check is still loading', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard', noCounts, { isAdmin: false, isAdminLoading: true })
		expect(view.map((section) => section.title)).toContain('APP SETTINGS')
	})

	test('marks exactly the owning item active for a detail route', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard/products/products/abc', noCounts, { isAdmin: false })
		const active = view.flatMap((section) => section.items).filter((entry) => entry.active)
		expect(active.map((entry) => entry.path)).toEqual(['/dashboard/products/products'])
	})

	test('resolves badges from the supplied counts', () => {
		const view = resolveNavView(DASHBOARD_NAV, '/dashboard', { unseenOrders: 7 }, { isAdmin: false })
		const sales = view.flatMap((section) => section.items).find((entry) => entry.path === '/dashboard/sales/sales')
		expect(sales?.badgeCount).toBe(7)
	})

	test('does not mutate the source model', () => {
		resolveNavView(DASHBOARD_NAV, '/dashboard/sales/sales', { unseenOrders: 1 }, { isAdmin: true })
		expect(allItems.every((entry) => !('badgeCount' in entry) && !('active' in entry))).toBe(true)
	})
})

describe('findNavItem / findNavEmoji', () => {
	test('finds the owning item for a nested route', () => {
		expect(findNavItem(DASHBOARD_NAV, '/dashboard/sales/messages/npub1abc')?.title).toBe('Messages')
	})

	test('returns undefined for a route no item owns', () => {
		expect(findNavItem(DASHBOARD_NAV, '/dashboard')).toBeUndefined()
		expect(findNavItem(DASHBOARD_NAV, '/checkout')).toBeUndefined()
	})

	test('returns the emoji without parsing the title', () => {
		expect(findNavEmoji(DASHBOARD_NAV, '/dashboard/products/bids')).toBe('🧾')
		expect(findNavEmoji(DASHBOARD_NAV, '/dashboard')).toBeNull()
	})
})

describe('resolveBackTarget', () => {
	test('routes product edit and create pages back to the products list', () => {
		expect(resolveBackTarget('/dashboard/products/products/new')).toEqual({
			kind: 'route',
			path: '/dashboard/products/products',
			label: '📦 Products',
		})
		expect(resolveBackTarget('/dashboard/products/products/abc123')).toEqual({
			kind: 'route',
			path: '/dashboard/products/products',
			label: '📦 Products',
		})
	})

	test('gives no back control on a section root', () => {
		expect(resolveBackTarget('/dashboard/products/products')).toBeNull()
		expect(resolveBackTarget('/dashboard/products/auctions')).toBeNull()
		expect(resolveBackTarget('/dashboard/sales/messages')).toBeNull()
	})

	test('routes collection and auction details to their parents', () => {
		expect(resolveBackTarget('/dashboard/products/collections/c1')).toEqual({
			kind: 'route',
			path: '/dashboard/products/collections',
			label: '🗂️ Collections',
		})
		expect(resolveBackTarget('/dashboard/products/auctions/a1')).toEqual({
			kind: 'route',
			path: '/dashboard/products/auctions',
			label: '🔨 Auctions',
		})
		expect(resolveBackTarget('/dashboard/sales/messages/npub1abc')).toEqual({
			kind: 'route',
			path: '/dashboard/sales/messages',
			label: '✉️ Messages',
		})
	})

	test('uses browser history for order details, which are reachable from two places', () => {
		expect(resolveBackTarget('/dashboard/orders/o1')).toEqual({ kind: 'history', label: 'Orders' })
	})

	test('returns null for routes with no back rule', () => {
		expect(resolveBackTarget('/dashboard')).toBeNull()
		expect(resolveBackTarget('/dashboard/about')).toBeNull()
		expect(resolveBackTarget('/dashboard/account/profile')).toBeNull()
	})
})

describe('isFullBleedRoute', () => {
	test('is true for the routes the legacy p-0 chain listed', () => {
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard/sales/sales')).toBe(true)
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard/products/migration-tool')).toBe(true)
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard/app-settings/team')).toBe(true)
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard/about')).toBe(true)
	})

	test('is false for routes outside the navigation', () => {
		expect(isFullBleedRoute(DASHBOARD_NAV, '/dashboard')).toBe(false)
		expect(isFullBleedRoute(DASHBOARD_NAV, '/checkout')).toBe(false)
	})
})

describe('isEditorWorkspaceRoute', () => {
	test('is true for the two page builders', () => {
		expect(isEditorWorkspaceRoute('/dashboard/app-settings/pages/home')).toBe(true)
		expect(isEditorWorkspaceRoute('/dashboard/app-settings/pages/about-us/')).toBe(true)
		expect(isEditorWorkspaceRoute('/dashboard/account/profile-page')).toBe(true)
	})

	test('is false for the page list and ordinary settings pages', () => {
		expect(isEditorWorkspaceRoute('/dashboard/app-settings/pages')).toBe(false)
		expect(isEditorWorkspaceRoute('/dashboard/app-settings/pages/')).toBe(false)
		expect(isEditorWorkspaceRoute('/dashboard/app-settings/routes')).toBe(false)
		expect(isEditorWorkspaceRoute('/dashboard/account/profile')).toBe(false)
	})
})

describe('showsPageTitle', () => {
	test('never shows a page title on the dashboard root', () => {
		expect(showsPageTitle(DASHBOARD_NAV, '/dashboard')).toBe(false)
	})

	test('shows a title only for routes not declared to hide it', () => {
		expect(showsPageTitle(DASHBOARD_NAV, '/dashboard/products/products')).toBe(false)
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

describe('shouldShowSidebarOnMobile', () => {
	test('shows the sidebar only on the dashboard root', () => {
		expect(shouldShowSidebarOnMobile('/dashboard')).toBe(true)
		expect(shouldShowSidebarOnMobile('/dashboard/products/products')).toBe(false)
		expect(shouldShowSidebarOnMobile('/dashboard/sales/messages/npub1abc')).toBe(false)
	})
})
