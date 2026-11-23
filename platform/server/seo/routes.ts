/**
 * platform/server/seo/routes.ts — category pages, page titles, `/sitemap.xml`
 * and `/robots.txt` (ADR-0048).
 *
 * Every visitor gets the same answer: the user agent is never read. A failed
 * relay read gives a shorter list or the plain shell, never an error page.
 */
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import { categoryNameFromSlug, categoryPath, PRODUCTS_BASE_PATH } from '@sdk/commerce/products/productUrls'
import { applyServerRenderedBody } from '@sdk/commerce/products/ogTags'
import {
	applyPageMeta,
	buildCategoryBreadcrumbJsonLd,
	renderRobotsTxt,
	renderSitemapXml,
	seoPageTitle,
	type SeoPageMeta,
	type SitemapEntry,
} from '@sdk/commerce/products/seoHtml'
import { getEventHandler } from '../EventHandler'
import { RELAY_URL, getAppPublicKeyOrThrow, isEventHandlerReady } from '../runtime'
import type { BunRoutes } from '../http/types'
import { createSeoCatalog, type SeoCatalog } from './catalog'
import { instanceName, publicRelays, serverOrigins } from './instance'
import { renderPageBody, ssrPayload } from './ssr'

/** Mirrors `SSR_STREAM_SEED_MAX` in `platform/web/ssr/ssrPayload.ts`. */
const STREAM_SEED_MAX = 40

/** How long the server waits for its own shell. */
const SHELL_FETCH_TIMEOUT_MS = 2_500

type ShellFetcher = (url: URL | string, init?: RequestInit) => Promise<{ ok: boolean; text(): Promise<string> }>

let catalog: SeoCatalog | null = null

function seoCatalog(): SeoCatalog {
	catalog ??= createSeoCatalog({
		appRelay: RELAY_URL,
		publicRelays,
		// Before the blacklist has loaded nothing is known to be blacklisted;
		// the 5- and 15-minute caches pick it up on the next build.
		isBlacklisted: (pubkey) => (isEventHandlerReady() ? safe(() => getEventHandler().isBlacklisted(pubkey)) : false),
		isProductBlacklisted: (address) => (isEventHandlerReady() ? safe(() => getEventHandler().isProductBlacklisted(address)) : false),
		isLabeler: (pubkey) => {
			if (safe(() => pubkey === getAppPublicKeyOrThrow())) return true
			return isEventHandlerReady() && safe(() => getEventHandler().isAdminOrEditor(pubkey))
		},
	})
	return catalog
}

function safe(read: () => boolean): boolean {
	try {
		return read()
	} catch {
		return false
	}
}

/** Swap the catalog (tests). */
export function setSeoCatalogForTests(next: SeoCatalog | null): void {
	catalog = next
}

/** The words the browse page and the FAQ use; meta descriptions only, never page text. */
const BROWSE_BLURB = 'Pay in sats, straight to the seller. No middleman, no account needed to look around.'

/**
 * Title, description and canonical for the compiled-in pages the shell
 * answers. Null for any other path, which keeps the shell as it is.
 */
export function compiledInPageMeta(pathname: string, origin: string, siteName: string): SeoPageMeta | null {
	const path = pathname.replace(/\/+$/, '') || '/'
	switch (path) {
		case '/':
			return {
				title: seoPageTitle('/', siteName) ?? siteName,
				description: `${siteName} is a marketplace built on Nostr where people buy and sell things for Bitcoin. ${BROWSE_BLURB}`,
				canonicalUrl: `${origin}/`,
			}
		case PRODUCTS_BASE_PATH:
			return {
				title: seoPageTitle(PRODUCTS_BASE_PATH, siteName) ?? siteName,
				description: `Things people made, for sale on ${siteName}. ${BROWSE_BLURB}`,
				canonicalUrl: `${origin}${PRODUCTS_BASE_PATH}`,
			}
		case '/faqs':
			return {
				title: seoPageTitle('/faqs', siteName) ?? siteName,
				description: `New to ${siteName}? Here are quick answers about signing in, paying with Bitcoin and selling your own goods.`,
				canonicalUrl: `${origin}/faqs`,
			}
		default:
			return null
	}
}

/** The compiled-in shell with its page meta, when the path has some. */
export function withCompiledInPageMeta(html: string, pathname: string): string {
	const { publicOrigin } = serverOrigins()
	const meta = compiledInPageMeta(pathname, publicOrigin, instanceName())
	return meta ? applyPageMeta(html, meta) : html
}

function categoryPageMeta(categoryName: string, origin: string, siteName: string): SeoPageMeta {
	return {
		title: seoPageTitle(categoryPath(categoryName), siteName) ?? siteName,
		description: `${categoryName} listings on ${siteName}. ${BROWSE_BLURB}`,
		canonicalUrl: `${origin}${categoryPath(categoryName)}`,
		// The same items as the page's Products / <Category> breadcrumb.
		jsonLd: buildCategoryBreadcrumbJsonLd(categoryName, origin),
	}
}

/**
 * `/products/<category>`: the shell with the category's title, description and
 * canonical, and inside `#root` the browse page as the app renders it (tiles,
 * heading, the first listings), with the data it used for hydration. An
 * unknown category gets the plain shell, with no relay read. A failed relay
 * read or render gives the shell with the meta and an empty `#root`. Only a
 * failed shell fetch falls back to `indexShell`, as product pages do.
 */
export async function serveCategoryPage(
	slug: string,
	indexShell: unknown,
	fetchShell: ShellFetcher,
	/** The request's path; the browser hydrates only when its path matches the render's. */
	path?: string,
): Promise<Response> {
	const { shellOrigin, publicOrigin } = serverOrigins()

	let baseHtml: string | null = null
	try {
		const res = await fetchShell(new URL('/', shellOrigin), { signal: AbortSignal.timeout(SHELL_FETCH_TIMEOUT_MS) })
		if (res.ok) baseHtml = await res.text()
	} catch (error) {
		console.warn('seo: shell fetch failed, serving module shell:', error instanceof Error ? error.message : String(error))
	}
	if (baseHtml === null) return indexShell as Response

	const categoryName = categoryNameFromSlug(slug)
	if (!categoryName) return htmlResponse(baseHtml)

	try {
		const withMeta = applyPageMeta(baseHtml, categoryPageMeta(categoryName, publicOrigin, instanceName()))
		const listings = await seoCatalog().browseListings()
		if (!listings) return htmlResponse(withMeta)
		const inCategory = listings.filter((listing) => listing.event.tags.some((t) => t[0] === 't' && t[1] === categoryName))
		const body = await renderPageBody(
			ssrPayload(path ?? categoryPath(categoryName), {
				products: listings.map((listing) => listing.event),
				stream: { tag: categoryName, events: inCategory.slice(0, STREAM_SEED_MAX).map((listing) => listing.event) },
			}),
		)
		return htmlResponse(body ? applyServerRenderedBody(withMeta, body) : withMeta)
	} catch (error) {
		console.warn('seo: category page failed, serving the plain shell:', error instanceof Error ? error.message : String(error))
		return htmlResponse(baseHtml)
	}
}

function htmlResponse(html: string): Response {
	return new Response(html, { headers: { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-cache' } })
}

/** Every URL in the sitemap: home, products, FAQ, each category and up to 2,000 listings. */
export async function sitemapEntries(origin: string, source: Pick<SeoCatalog, 'sitemapListings'> = seoCatalog()): Promise<SitemapEntry[]> {
	const listings = await source.sitemapListings().catch(() => [])
	return [
		{ loc: `${origin}/` },
		{ loc: `${origin}${PRODUCTS_BASE_PATH}` },
		{ loc: `${origin}/faqs` },
		...PRODUCT_CATEGORIES.map((name) => ({ loc: `${origin}${categoryPath(name)}` })),
		...listings.map((listing) => ({ loc: `${origin}${listing.path}`, lastmod: listing.createdAt })),
	]
}

export const seoRoutes: BunRoutes = {
	'/sitemap.xml': {
		GET: async () => {
			const { publicOrigin } = serverOrigins()
			return new Response(renderSitemapXml(await sitemapEntries(publicOrigin)), {
				headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=900' },
			})
		},
	},
	'/robots.txt': {
		GET: () =>
			new Response(renderRobotsTxt(serverOrigins().publicOrigin), {
				headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
			}),
	},
}
