/**
 * platform/web/layout/MobileMenu.test.tsx — the compact view of the one panel.
 *
 * `MobileMenu` no longer keeps its own list: it mounts `NavPanelHost`, the same
 * panel the seller layout draws inline, so what it shows is asserted here as the
 * panel's markup (`data-slot="sidebar-nav"`), and its rule that it renders
 * *only* when the viewport is compact is asserted against a stubbed breakpoint.
 */

import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as appSettingsQueryModule from '@platform/web/app-settings/appSettingsQuery'
import * as navBreakpointModule from '@platform/web/layout/navBreakpoint'
import * as publicConfigQueryModule from '@platform/web/config/publicConfigQuery'
import { uiActions } from '@platform/web/app/uiStore'

/** Whether the viewport is wide; each case may set it. */
let navWide = false

mock.module('@platform/web/layout/navBreakpoint', () => ({
	...navBreakpointModule,
	useIsNavWide: () => navWide,
}))
mock.module('@platform/web/config/publicConfigQuery', () => ({
	...publicConfigQueryModule,
	useConfigQuery: () => ({ data: { appPublicKey: undefined } }),
}))
mock.module('@platform/web/app-settings/appSettingsQuery', () => ({
	...appSettingsQueryModule,
	useAmIAdmin: () => ({ amIAdmin: false, amIOwner: false, isLoading: false, adminSettings: undefined, currentUserPubkey: '' }),
}))

afterAll(() => {
	mock.restore()
})

// Dynamic on purpose: the `mock.module` registrations above must be in place
// before the host's own imports resolve, and static imports are hoisted above
// them (the repository's module-boundary test pattern).
const { MobileMenu } = await import('./MobileMenu')

/** Every route the browse panel links to, so the panel's links all resolve. */
const PANEL_ROUTES = ['/purchases', '/bids', '/notifications', '/preferences', '/dashboard/about'] as const

async function renderMenu(): Promise<string> {
	const rootRoute = createRootRoute({ component: () => createElement(MobileMenu, { experience: 'browse' }) })
	rootRoute.addChildren([
		createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null }),
		...PANEL_ROUTES.map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null })),
	])
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) })
	await router.load()

	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
			createElement(RouterProvider, { router }),
		),
	)
}

beforeEach(() => {
	navWide = false
	uiActions.closeMobileMenu()
})

describe('MobileMenu', () => {
	test('closed, it mounts no overlay', async () => {
		const markup = await renderMenu()

		expect(markup).not.toContain('data-slot="mobile-menu-nav"')
		expect(markup).not.toContain('data-slot="sidebar-nav"')
	})

	test('on a compact viewport the overlay carries the one panel', async () => {
		uiActions.openMobileMenu()
		const markup = await renderMenu()

		expect(markup).toContain('id="mobile-menu"')
		expect(markup).toContain('data-slot="mobile-menu-nav"')
		// The shared panel, not a list of its own.
		expect(markup).toContain('data-slot="sidebar-nav"')
		expect(markup).toContain('Your Purchases')
		expect(markup).toContain('data-testid="sidebar-nav-footer-link"')
	})

	test('on a wide viewport the flag drives the inline panel, not this overlay', async () => {
		navWide = true
		uiActions.openMobileMenu()
		const markup = await renderMenu()

		expect(markup).not.toContain('id="mobile-menu"')
		expect(markup).not.toContain('data-slot="sidebar-nav"')
	})
})
