/**
 * platform/web/layout/AppBar.test.tsx — the frame's bar.
 *
 * What the host owns, and therefore what is asserted here: the identity read
 * (instance name + `config.picture`), the one nav list (built-ins and the
 * operator's pins), one search field at the nav size, and the account slot. The
 * layout itself is covered by `ui/appbar/app-bar-view.test.tsx`.
 *
 * The bar reads the router (`useLocation`, `useNavigate`, `Link`), so it is
 * mounted inside a real memory router here rather than stubbed: a fake router
 * would let the one thing that can break — a destination the tree does not have
 * — pass. Note what that means for the pinned cases below: the router has no
 * route for the operator's path, and a pin still renders, because a pin is a
 * document-load anchor rather than a router link.
 */

import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as appSettingsQueryModule from '@platform/web/app-settings/appSettingsQuery'
import * as sellerQueryModule from '@platform/web/seller/sellerQuery'
import { uiActions } from '@platform/web/app/uiStore'
import { SearchPresenceContext } from '@ui/browse/search-presence'
import type { NavBinding } from './navItems'

/** The instance config the bar reads; each case may change the gated settings. */
let configData: { displayName?: string; name?: string; picture?: string; appSettings: { showNostrLink: boolean } } = {
	displayName: 'Test Market',
	name: 'test-market',
	picture: '/logo.svg',
	appSettings: { showNostrLink: false },
}

/** The routing table the bar reads (`GET /api/routes`); each case may pin — or malform — a binding. */
let bindings: NavBinding[] = []

/** The capability flags the bar's experience read consumes (`resolveExperience`); each case may set them. */
let amIAdmin = false
let amISeller = false

// Registered before `./AppBar` is imported below, so the host pulls in the
// stubs rather than the browser-bound originals.
mock.module('@platform/web/config/publicConfigQuery', () => ({ useConfigQuery: () => ({ data: configData }) }))
mock.module('@platform/web/config/instanceName', () => ({ useInstanceName: () => 'Test Market' }))
mock.module('@platform/web/routes-authoring/routeTableQuery', () => ({ useRouteTable: () => ({ data: { bindings } }) }))
mock.module('@platform/web/app-settings/appSettingsQuery', () => ({
	...appSettingsQueryModule,
	useAmIAdmin: () => ({ amIAdmin, amIOwner: false, isLoading: false, adminSettings: undefined, currentUserPubkey: '' }),
}))
mock.module('@platform/web/seller/sellerQuery', () => ({ ...sellerQueryModule, useAmISeller: () => ({ amISeller, isLoading: false }) }))

afterAll(() => {
	mock.restore()
})

// Dynamic on purpose: the `mock.module` registrations above must be in place
// before the host's own imports resolve, and static imports are hoisted above
// them. This is the repository's established module-boundary test pattern (see
// `appChrome.test.tsx`).
const { AppBar } = await import('./AppBar')

/** Renders the bar inside a router that has every destination it links to. */
async function renderBar(path = '/', pageSearchFieldCount = 0): Promise<string> {
	const rootRoute = createRootRoute({ component: () => createElement(AppBar) })
	rootRoute.addChildren([
		createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/products', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/auctions', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/community', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/nostr', component: () => null }),
		// The seller and admin prefixes, and every route the browse panel links
		// to, so a render that mounts the panel resolves all of its links.
		createRoute({ getParentRoute: () => rootRoute, path: '/dashboard', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/admin/team', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/purchases', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/bids', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/notifications', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/preferences', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/messages', component: () => null }),
		createRoute({ getParentRoute: () => rootRoute, path: '/dashboard/about', component: () => null }),
	])
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: [path] }) })
	await router.load()

	// The bar's search is a `SearchPreview`, which owns a browse-search query, so
	// the frame's read needs a query client; the presence count is stated rather
	// than mounted, since a registration is an effect and a server render runs none.
	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
			createElement(
				SearchPresenceContext.Provider,
				{ value: { count: pageSearchFieldCount, register: () => () => {} } },
				createElement(RouterProvider, { router }),
			),
		),
	)
}

beforeEach(() => {
	configData = { displayName: 'Test Market', name: 'test-market', picture: '/logo.svg', appSettings: { showNostrLink: false } }
	bindings = []
	amIAdmin = false
	amISeller = false
})

describe('AppBar identity', () => {
	test('renders the instance name as the wordmark and links it home', async () => {
		const markup = await renderBar('/products')

		expect(markup).toContain('data-testid="home-link"')
		expect(markup).toContain('href="/"')
		expect(markup).toContain('Test Market')
	})

	test('renders the logo from config.picture', async () => {
		const markup = await renderBar('/products')

		expect(markup).toContain('<img src="/logo.svg"')
		expect(markup).toContain('alt="Test Market"')
	})

	test('falls back to the title alone when the instance has no logo', async () => {
		configData = { displayName: 'Test Market', name: 'test-market', appSettings: { showNostrLink: false } }
		const markup = await renderBar('/products')

		expect(markup).not.toContain('<img')
		expect(markup).toContain('Test Market')
	})
})

describe('AppBar nav', () => {
	test('renders the built-in destinations', async () => {
		const markup = await renderBar('/products')

		expect(markup).toContain('href="/products"')
		expect(markup).toContain('href="/auctions"')
		expect(markup).toContain('href="/community"')
		// `Nostr` is instance-gated and this instance turned it off.
		expect(markup).not.toContain('href="/nostr"')
	})

	test('adds Nostr when the instance enables the link', async () => {
		configData = { displayName: 'Test Market', name: 'test-market', appSettings: { showNostrLink: true } }
		const markup = await renderBar('/products')

		expect(markup).toContain('href="/nostr"')
	})

	test('marks the current destination and only it', async () => {
		const markup = await renderBar('/products')

		expect(markup).toContain('aria-current="page"')
		expect(markup.split('aria-current="page"').length - 1).toBe(1)
	})
})

describe('AppBar pinned nav', () => {
	test('renders an operator pin after the built-in destinations', async () => {
		bindings = [{ path: 'featured', nav: { label: 'Featured', order: 1 } }]
		const markup = await renderBar('/products')

		expect(markup).toContain('>Featured<')
		expect(markup).toContain('href="/featured"')
		expect(markup.indexOf('href="/community"')).toBeLessThan(markup.indexOf('href="/featured"'))
	})

	test('orders pins by nav.order, then by path', async () => {
		bindings = [
			{ path: 'zeta', nav: { label: 'Zeta', order: 9 } },
			{ path: 'beta', nav: { label: 'Beta', order: 2 } },
			{ path: 'alpha', nav: { label: 'Alpha', order: 2 } },
		]
		const markup = await renderBar('/products')

		expect(markup.indexOf('href="/community"')).toBeLessThan(markup.indexOf('href="/alpha"'))
		expect(markup.indexOf('href="/alpha"')).toBeLessThan(markup.indexOf('href="/beta"'))
		expect(markup.indexOf('href="/beta"')).toBeLessThan(markup.indexOf('href="/zeta"'))
	})

	test('ignores a binding whose nav is malformed, and renders the well-formed ones', async () => {
		bindings = [
			{ path: 'no-nav' },
			{ path: 'label-not-a-string', nav: { label: 7 as unknown as string, order: 1 } },
			{ path: 'order-nan', nav: { label: 'Order NaN', order: Number.NaN } },
			{ path: 'order-string', nav: { label: 'Order string', order: '1' as unknown as number } },
			{ path: 'pinned', nav: { label: 'Pinned', order: 1 } },
		]
		const markup = await renderBar('/products')

		expect(markup).toContain('href="/pinned"')
		for (const path of ['/no-nav', '/label-not-a-string', '/order-nan', '/order-string']) {
			expect(markup).not.toContain(`href="${path}"`)
		}
	})
})

describe('AppBar search', () => {
	test('mounts exactly one search field, at the nav size', async () => {
		const markup = await renderBar('/products')

		expect(markup.split('data-testid="widget-search-field"').length - 1).toBe(1)
		expect(markup).toContain('data-size="nav"')
		expect(markup).toContain('data-slot="search-slot"')
	})

	test('mirrors the ?q= the page is showing', async () => {
		// The bar and the page are one search: arriving at a results URL must not
		// leave the field claiming nothing is being searched.
		const markup = await renderBar('/?q=ceramic')

		expect(markup).toContain('value="ceramic"')
	})

	test('starts empty off the browse route', async () => {
		const markup = await renderBar('/products?q=ceramic')

		expect(markup).not.toContain('value="ceramic"')
	})

	test('withdraws its field when a page field is registered', async () => {
		// The CMS `Search` block and the browse idle hero announce themselves, so
		// the bar draws no second search: no field, and no middle track either
		// (which is also what collapses the phone bar's second row).
		const markup = await renderBar('/', 1)

		expect(markup).not.toContain('data-testid="widget-search-field"')
		expect(markup).not.toContain('data-slot="search-slot"')
	})

	test('draws its own field when no page field is registered', async () => {
		const markup = await renderBar('/', 0)

		expect(markup.split('data-testid="widget-search-field"').length - 1).toBe(1)
		expect(markup).toContain('data-slot="search-slot"')
	})
})

describe('AppBar account slot', () => {
	test('renders the real account menu on the right', async () => {
		// Not stubbed: the slot's contract is that the bar alone mounts the account surface, so the
		// assertion is about the components meeting, not about a marker.
		const markup = await renderBar('/products')

		expect(markup).toContain('data-slot="account-slot"')
		expect(markup).toContain('data-testid="account-menu-trigger"')
	})
})

describe('AppBar by experience', () => {
	test('browse renders the nav list and the product search', async () => {
		const markup = await renderBar('/products')

		expect(markup).toContain('data-slot="app-bar-nav"')
		expect(markup).toContain('data-testid="widget-search-field"')
		expect(markup).toContain('data-slot="search-slot"')
	})

	test('the seller experience renders neither the nav list nor the search', async () => {
		amISeller = true
		const markup = await renderBar('/dashboard')

		expect(markup).not.toContain('data-slot="app-bar-nav"')
		expect(markup).not.toContain('data-testid="widget-search-field"')
		expect(markup).not.toContain('data-slot="search-slot"')
		// The brand, the account cluster and the panel trigger all stay.
		expect(markup).toContain('data-testid="home-link"')
		expect(markup).toContain('data-testid="account-menu-trigger"')
		expect(markup).toContain('data-testid="mobile-menu-button"')
	})

	test('the admin experience renders neither the nav list nor the search', async () => {
		amISeller = true
		amIAdmin = true
		const markup = await renderBar('/admin/team')

		expect(markup).not.toContain('data-slot="app-bar-nav"')
		expect(markup).not.toContain('data-testid="widget-search-field"')
		expect(markup).toContain('data-testid="mobile-menu-button"')
	})

	test('a seller path without the capability falls back to the browse bar', async () => {
		// ADR-0049 §2: the route decides the experience, the role gates the door;
		// a prefixed path without its role renders browse until the gate redirects.
		const markup = await renderBar('/dashboard')

		expect(markup).toContain('data-slot="app-bar-nav"')
		expect(markup).toContain('data-testid="widget-search-field"')
	})
})

describe('AppBar and the mobile menu', () => {
	test('offers the trigger, and mounts no overlay while the panel is closed', async () => {
		const markup = await renderBar('/products')

		expect(markup).toContain('data-testid="mobile-menu-button"')
		expect(markup).toContain('aria-controls="mobile-menu"')
		expect(markup).not.toContain('data-slot="mobile-menu-nav"')
		// The one currency surface left is the account menu's submenu, and it is not this.
		expect(markup).not.toContain('currency-dropdown-button')
	})

	test('opens the shared panel — the overlay carries the panel, not a second list', async () => {
		uiActions.openMobileMenu()
		try {
			const markup = await renderBar('/')

			expect(markup).toContain('data-slot="mobile-menu-nav"')
			// One panel implementation, mounted here at its compact depth.
			expect(markup.split('data-slot="sidebar-nav"').length - 1).toBe(1)
			expect(markup).toContain('Your Purchases')
			// The bar's own list is a different surface, still drawn in browse.
			expect(markup).toContain('data-slot="app-bar-nav"')
		} finally {
			uiActions.closeMobileMenu()
		}
	})
})
