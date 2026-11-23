/**
 * platform/web/ssr/renderAppPage.tsx — server render of a product or category
 * page (ADR-0048).
 *
 * Runs in the Bun server process. It renders the same `AppTree`, router and
 * route components the browser runs, from a query cache seeded with the
 * payload, so the browser can hydrate the HTML instead of replacing it.
 * `platform/server` never imports this module: the Bun entry
 * (`platform/web/app/entry.tsx`) hands it to `buildServer` as `renderAppPage`.
 */
import { renderToString } from 'react-dom/server'
import { createMemoryHistory } from '@tanstack/react-router'
import { createQueryClient } from '@platform/web/queryClient'
import { createAppRouter } from '@platform/web/app/appRouter'
import { AppTree } from '@platform/web/app/AppTree'
import { configActions } from '@sdk/config/app-config'
import { buildCategoryTiles } from '@platform/web/products/ProductsBrowsePage'
import { seedQueryClient, ssrPayloadScript, type SsrPayload } from './ssrPayload'

export interface RenderedAppPage {
	/** The markup for inside `#root`. */
	rootHtml: string
	/** The payload script, for the end of `<body>`. */
	payloadScript: string
}

export type RenderAppPage = (payload: SsrPayload) => Promise<RenderedAppPage>

export const renderAppPage: RenderAppPage = async (input) => {
	// The tiles from the listings, then the listings go: the page carries only what it shows.
	const { products, ...rest } = input
	const payload: SsrPayload = products ? { ...rest, tiles: buildCategoryTiles(products) } : rest
	const queryClient = createQueryClient()
	try {
		seedQueryClient(queryClient, payload)
		// The instance config is the same for every request on this server, so
		// the module-level config store may hold it (the browser sets it at boot).
		configActions.setConfig(payload.config)
		const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [payload.path] }))
		await router.load()
		const rootHtml = renderToString(<AppTree queryClient={queryClient} router={router} />)
		return { rootHtml, payloadScript: ssrPayloadScript(payload) }
	} finally {
		queryClient.clear()
	}
}
