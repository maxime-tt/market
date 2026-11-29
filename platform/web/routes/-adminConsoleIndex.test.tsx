/**
 * `platform/web/routes/-adminConsoleIndex.test.tsx` — the admin console's index URL contract.
 *
 * The console's landing page is `/admin`, and its tile grid links to every
 * destination in `ADMIN_NAV` (ADR-0049 §3). The first half loads the REAL route
 * tree, so it fails if the index route is missing again — the defect this change
 * fixed: without `_admin-layout/admin/index.tsx` a one-segment `/admin` matched
 * no route at all and fell through to the server's 404 — or if a tile points at
 * a path no route owns. The second half renders the page's own component and
 * asserts the tiles it shows.
 *
 * The `-` prefix keeps TanStack Router's generator from reading this file as a
 * route (see `tsr.config.json`).
 */

import { describe, expect, test } from 'bun:test'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ADMIN_NAV } from '@ui/nav/model'
import { routeTree } from '../routeTree.gen'

/**
 * The console index file route, read through the generated route tree. Importing
 * `./_admin-layout/admin/index` directly would break the route-composition guard
 * (`platform/web/app/routeComposition.test.ts`): only `routeTree.gen` may be
 * imported across the route tree.
 */
const AdminIndexRoute = createRouter({ routeTree }).routesById['/_admin-layout/admin/']

/** Every destination the console index must offer, in `ADMIN_NAV`'s order. */
const DESTINATIONS = ADMIN_NAV.flatMap((section) => section.items.map((entry) => entry))
/** The tiles on a site with no Workshop plugins added: a plugin's page waits for its plugin (ADR-0060). */
const TILES = DESTINATIONS.filter((entry) => !entry.plugin)

/** The route ids a path matches, as the app's own router resolves them. */
async function matchIds(path: string): Promise<string[]> {
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: [path] }),
	})
	await router.load()
	return router.state.matches.map((match) => match.routeId)
}

describe('the admin console index route and the tiles it renders', () => {
	test('/admin resolves to the admin console index', async () => {
		expect((await matchIds('/admin')).at(-1)).toBe('/_admin-layout/admin/')
	})

	test('every ADMIN_NAV destination resolves inside the admin console', async () => {
		// Non-empty and free of duplicates: every tile is its own destination.
		expect(DESTINATIONS.length).toBeGreaterThan(0)
		expect(new Set(DESTINATIONS.map((entry) => entry.path)).size).toBe(DESTINATIONS.length)

		for (const entry of DESTINATIONS) {
			// An unmatched path falls through to the `/$vanityName` catch-all, so
			// the last match is the check that a real admin route owns the path.
			expect([entry.path, (await matchIds(entry.path)).at(-1)]).toEqual([entry.path, expect.stringContaining('/_admin-layout/admin')])
		}
	})
})

describe('the admin console index page', () => {
	/**
	 * The file route's own component, mounted in a memory router that owns a route
	 * for every destination a tile links to (a `Link` to an unregistered path
	 * throws). `Route.options.component` is the repository's established way to
	 * render a file route's component without mounting the whole console shell.
	 */
	async function renderPage(): Promise<string> {
		const rootRoute = createRootRoute({ component: () => createElement(AdminIndexRoute.options.component!) })
		rootRoute.addChildren(
			DESTINATIONS.map((entry) => createRoute({ getParentRoute: () => rootRoute, path: entry.path, component: () => null })),
		)
		const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) })
		await router.load()
		const queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
		return renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(RouterProvider, { router })))
	}

	test('lists one tile per destination, in ADMIN_NAV order, each with its title; plugin pages wait for their plugin', async () => {
		const markup = await renderPage()

		expect(markup.split('data-testid="admin-index-tile"').length - 1).toBe(TILES.length)
		// The tiles are the only links in the card, so their hrefs are the order.
		expect([...markup.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual(TILES.map((entry) => entry.path))
		for (const entry of TILES) expect(markup).toContain(entry.title)
		expect(markup).not.toContain('href="/admin/security"')
	})

	test('carries the page heading and a description on the destinations that need explaining', async () => {
		const markup = await renderPage()

		expect(markup).toContain('Admin')
		// Routes is retired (ADR-0061): Pages lists every page, so it has no tile.
		expect(markup).toContain('Every page on your site')
		expect(markup).not.toContain('href="/admin/routes"')
		expect(markup).toContain('Manage administrators and editors')
	})
})
