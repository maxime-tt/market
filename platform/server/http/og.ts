import { serveProductPageWithOg, type OgProductMeta } from '@sdk/commerce/products/ogTags'
import { parseProductsPath } from '@sdk/commerce/products/productUrls'
import { getProductOgMeta, type RelayEvent } from '../ogMeta'
import { renderPageBody, ssrPayload } from '../seo/ssr'
import { PORT, RELAY_URL } from '../runtime'
import { instanceName, publicRelays, serverOrigins } from '../seo/instance'
import { serveCategoryPage } from '../seo/routes'
import { SHELL_PATH } from '../routes/shell'
import type { BunRoutes } from './types'

/**
 * Serve the SPA shell for `/products/:productId` and
 * `/products/:category/:slug` (ADR-0047) with og: meta tags injected
 * into the initial HTML, so crawlers and link unfurlers see the product's
 * title/description/image without executing JavaScript (issue #459).
 *
 * The shell is obtained by fetching from a SERVER-CONTROLLED origin
 * (`APP_SHELL_ORIGIN` / fixed loopback — never the request Host) at that
 * origin's shell path (`/`, or this process's `SHELL_PATH` since increment 3
 * made `/` the default binding's page), which runs it through Bun's HTML import
 * pipeline (asset rewrites, dev scripts) — so
 * the injected page stays byte-identical to the catch-all shell apart from
 * the extra `<meta>` tags. `og:url` / `og:image` use `APP_PUBLIC_ORIGIN`. On
 * any shell-fetch or lookup failure — unknown id, relay timeout, NSFW
 * product, rejected lookup, or render error — the untouched module shell is
 * served with HTTP 200: an SEO-only enrichment failure never reduces
 * product-page availability.
 *
 * `indexShell` is the same build artefact the entrypoint hands to
 * `buildServer` for the `'/*'` catch-all (Bun's `HTMLBundle`); it is the
 * fallback served whenever enrichment cannot run.
 */
export function ogRoutes(indexShell: unknown): BunRoutes {
	return {
		// Must beat the catch-all so the crawler response carries the tags.
		'/products/:productId': {
			GET: ({ params }) => {
				const productId = params?.productId ?? ''
				// ADR-0048: `/products/<category>` is a category page, not a product.
				const ref = parseProductsPath(`/products/${productId}`)
				if (ref.type === 'category') return serveCategoryPage(ref.slug, indexShell, shellFetcher, `/products/${productId}`)
				return productPageWithOg(productId, indexShell)
			},
		},
		// ADR-0047 clean product URLs: `/products/<category>/<title>-<code>`.
		'/products/:category/:slug': {
			GET: ({ params }) => productPageWithOg(`${params?.category ?? ''}/${params?.slug ?? ''}`, indexShell),
		},
	}
}

function productPageWithOg(productId: string, indexShell: unknown): Promise<Response> {
	const { shellOrigin, publicOrigin } = serverOrigins()
	return serveProductPageWithOg(
		productId,
		{
			shellOrigin,
			publicOrigin,
			relayUrl: RELAY_URL,
			indexShell: indexShell as object,
			// ADR-0048: the same precedence as the client's resolveInstanceName.
			siteName: instanceName(),
			// A listing only on public relays still gets a preview: the same relays browsers read.
			getProductOgMeta: (relayUrl, productRef) => getProductOgMeta(relayUrl, productRef, publicRelays()),
			renderBody: renderProductBody,
		},
		shellFetcher,
	) as Promise<Response>
}

/**
 * ADR-0048: the product page itself, rendered by the app's own components
 * from the event the meta came from. Clean URLs only: a legacy path
 * redirects to the clean one in the browser, so it keeps the meta-only shell.
 */
async function renderProductBody(meta: OgProductMeta, productRef: string) {
	const path = `/products/${productRef}`
	const ref = parseProductsPath(path)
	const event = meta.sourceEvent as RelayEvent | undefined
	if (ref.type !== 'product' || !event?.id || !event.sig) return null
	const sellerProfile = meta.sellerProfileEvent as RelayEvent | undefined
	const profile = sellerProfile?.kind === 0 && sellerProfile.pubkey === event.pubkey ? sellerProfile : undefined
	return renderPageBody(ssrPayload(path, { product: { code: ref.code, event, ...(profile ? { sellerProfile: profile } : {}) } }))
}

/**
 * The shell fetch, re-pointed at `SHELL_PATH` when the shell origin is **this**
 * process.
 *
 * `serveProductPageWithOg` asks for `/` at a server-controlled origin, which
 * was the shell until increment 3: `/` is now the default binding's page
 * (`ARCHITECTURE.md` §3.5 R4), so on this process the shell is at
 * `SHELL_PATH` (`routes/shell.ts`). A separately served shell origin
 * (`APP_SHELL_ORIGIN`) still answers `/` and is left alone. Only the *path* is
 * chosen here — the origin still comes from `resolveServerOrigins`, so a
 * hostile `Host` header cannot move the destination.
 */
export const shellFetcher = (url: URL | string, init?: RequestInit): Promise<{ ok: boolean; text(): Promise<string> }> => {
	const target = new URL(String(url))
	if (target.origin === `http://localhost:${PORT}` || target.origin === `http://127.0.0.1:${PORT}`) target.pathname = SHELL_PATH
	return fetch(target, init)
}
