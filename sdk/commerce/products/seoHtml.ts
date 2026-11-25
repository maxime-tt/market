// Type-only: ogTags imports this module to compose the page, so no runtime import back.
import type { OgProductMeta } from '@sdk/commerce/products/ogTags'
import { PRODUCTS_BASE_PATH, categoryNameFromSlug, categoryPath, parseProductsPath } from '@sdk/commerce/products/productUrls'

/**
 * Head meta, JSON-LD, sitemap and robots for server-rendered pages (ADR-0048).
 *
 * Pure string builders: no DOM, no network. Every value that came from a
 * relay (titles, descriptions, tags, image URLs) is untrusted and is escaped
 * here, at the point it enters HTML or JSON-LD. The page body itself is the
 * app's own render (`platform/web/ssr/renderAppPage.tsx`), not built here.
 *
 * No cloaking: JSON-LD states only what the product page shows, and every
 * visitor gets the same HTML.
 */

/** Longest description written into JSON-LD; the page shows it all. */
export const SEO_DESCRIPTION_MAX_CHARS = 5_000

/** An absolute http(s) URL for an image, or undefined (same rule as og:image). */
function absolutizeImageUrl(raw: string | undefined, origin: string): string | undefined {
	if (!raw) return undefined
	if (/^https?:\/\//i.test(raw)) return raw
	if (raw.startsWith('/') && !raw.startsWith('//')) return `${origin}${raw}`
	return undefined
}

/** Escape text for an HTML text node or a double-quoted attribute. */
export function escapeHtml(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/**
 * JSON for a `<script type="application/ld+json">` body. `<`, `>` and `&` are
 * written as `\u` escapes so no value can close the script or open a comment,
 * and U+2028/U+2029 so the JSON stays valid in every parser.
 */
export function serializeJsonLd(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, '\\u003c')
		.replace(/>/g, '\\u003e')
		.replace(/&/g, '\\u0026')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029')
}

export interface ListedPrice {
	/** The listed price as text, e.g. "21,000 sats" or "25 USD". */
	text: string
	/** schema.org Offer price, when the currency can be written as one. */
	offer?: { price: string; priceCurrency: string }
}

const SATS_PER_BTC = 100_000_000

function btcAmount(sats: number): string {
	return (sats / SATS_PER_BTC).toFixed(8).replace(/\.?0+$/, '')
}

/**
 * The listed price. The product page treats a missing currency as SATS. SATS
 * and BTC listings show sats; other currencies show the listed amount and
 * code (the page's fiat conversion needs live rates, which the server lacks).
 */
export function formatListedPrice(price: number | undefined, currency: string | undefined): ListedPrice | null {
	if (price === undefined || !Number.isFinite(price) || price < 0) return null
	const code = (currency || 'SATS').trim().toUpperCase()
	if (code === 'SATS' || code === 'SAT') {
		const sats = Math.round(price)
		return { text: `${sats.toLocaleString('en-US')} sats`, offer: { price: btcAmount(sats), priceCurrency: 'BTC' } }
	}
	if (code === 'BTC') {
		const sats = Math.round(price * SATS_PER_BTC)
		return { text: `${sats.toLocaleString('en-US')} sats`, offer: { price: btcAmount(sats), priceCurrency: 'BTC' } }
	}
	const amount = price.toLocaleString('en-US', { maximumFractionDigits: 8 })
	if (/^[A-Z]{3}$/.test(code)) return { text: `${amount} ${code}`, offer: { price: String(price), priceCurrency: code } }
	return { text: `${amount} ${code.slice(0, 12)}` }
}

export type SchemaAvailability = 'https://schema.org/PreOrder' | 'https://schema.org/InStock' | 'https://schema.org/OutOfStock'

/** The buy card's wording (`ui/products/product-page-views.tsx`) and its schema.org value. */
export function productAvailability(
	visibility: string | undefined,
	stock: number | undefined,
): { label: string; schema?: SchemaAvailability } {
	if (visibility === 'pre-order') return { label: 'Pre-order', schema: 'https://schema.org/PreOrder' }
	// No stock data is not a sold-out claim: state the absence and leave the
	// schema.org availability out rather than asserting OutOfStock.
	if (stock === undefined) return { label: 'Stock not stated' }
	if (stock > 0) return { label: `${stock} in stock`, schema: 'https://schema.org/InStock' }
	return { label: 'Out of stock', schema: 'https://schema.org/OutOfStock' }
}

/** schema.org Product + Offer and BreadcrumbList, with only what the page shows. */
export function buildProductJsonLd(meta: OgProductMeta, canonicalUrl: string, origin: string): unknown[] {
	const imageUrl = absolutizeImageUrl(meta.imageUrl, origin)
	const price = formatListedPrice(meta.price, meta.currency)
	const availability = productAvailability(meta.visibility, meta.stock)
	const description = Array.from(meta.description).slice(0, SEO_DESCRIPTION_MAX_CHARS).join('').trim()

	const product: Record<string, unknown> = {
		'@context': 'https://schema.org',
		'@type': 'Product',
		name: meta.title,
		url: canonicalUrl,
		...(description ? { description } : {}),
		...(imageUrl ? { image: [imageUrl] } : {}),
	}
	if (price?.offer) {
		product.offers = {
			'@type': 'Offer',
			url: canonicalUrl,
			price: price.offer.price,
			priceCurrency: price.offer.priceCurrency,
			...(availability.schema ? { availability: availability.schema } : {}),
		}
	}

	const crumbs: Array<{ name: string; item: string }> = [{ name: 'Products', item: `${origin}${PRODUCTS_BASE_PATH}` }]
	if (meta.category) crumbs.push({ name: meta.category, item: `${origin}${categoryPath(meta.category)}` })
	crumbs.push({ name: meta.title, item: canonicalUrl })
	return [product, buildBreadcrumbJsonLd(crumbs)]
}

/** schema.org BreadcrumbList for the items the page's breadcrumb links, in order. */
export function buildBreadcrumbJsonLd(crumbs: ReadonlyArray<{ name: string; item: string }>): unknown {
	return {
		'@context': 'https://schema.org',
		'@type': 'BreadcrumbList',
		itemListElement: crumbs.map((crumb, index) => ({ '@type': 'ListItem', position: index + 1, name: crumb.name, item: crumb.item })),
	}
}

/** A category page's breadcrumb, Products / <Category>, as BreadcrumbList. */
export function buildCategoryBreadcrumbJsonLd(categoryName: string, origin: string): unknown {
	return buildBreadcrumbJsonLd([
		{ name: 'Products', item: `${origin}${PRODUCTS_BASE_PATH}` },
		{ name: categoryName, item: `${origin}${categoryPath(categoryName)}` },
	])
}

/** Marks the server's JSON-LD so the product route can remove it on unmount. */
export const SEO_JSON_LD_SELECTOR = 'script[type="application/ld+json"][data-seo]'

export function renderJsonLdScript(data: unknown, kind: string): string {
	return `<script type="application/ld+json" data-seo="${escapeHtml(kind)}">${serializeJsonLd(data)}</script>`
}

/** Put `fragment` inside an empty `<div id="root"></div>`; unchanged when there is none. */
export function injectIntoRoot(html: string, fragment: string): string {
	const match = /<div id="root">\s*<\/div>/.exec(html)
	if (!match) return html
	return `${html.slice(0, match.index)}<div id="root">${fragment}</div>${html.slice(match.index + match[0].length)}`
}

/** Replace the document's first `<title>`; unchanged when there is none. */
export function replaceDocumentTitle(html: string, title: string): string {
	const match = /<title>[\s\S]*?<\/title>/.exec(html)
	if (!match) return html
	return `${html.slice(0, match.index)}<title>${escapeHtml(title)}</title>${html.slice(match.index + match[0].length)}`
}

// --- Category pages, page meta, sitemap and robots (ADR-0048 §3–§5) -------

/** Most product URLs in `/sitemap.xml`. */
export const SEO_SITEMAP_MAX_PRODUCTS = 2_000

/** Title, description and canonical for a page the server answers with the shell. */
export interface SeoPageMeta {
	title: string
	description: string
	canonicalUrl: string
	/** JSON-LD for the page, marked `data-seo="page"` like the rest, so it goes on navigation. */
	jsonLd?: unknown
}

/**
 * The page's description and canonical link, marked `data-seo="page"` so the
 * client can drop them when it navigates to another page.
 */
export function renderPageMetaHtml(meta: SeoPageMeta): string {
	return [
		`\t\t<meta name="description" content="${escapeHtml(meta.description)}" data-seo="page" />`,
		`\t\t<link rel="canonical" href="${escapeHtml(meta.canonicalUrl)}" data-seo="page" />`,
		'',
	].join('\n')
}

/** Put the page's title, description, canonical and any JSON-LD into a shell. */
export function applyPageMeta(html: string, meta: SeoPageMeta): string {
	const titled = replaceDocumentTitle(html, meta.title)
	const close = titled.indexOf('</head>')
	if (close === -1) return titled
	const jsonLd = meta.jsonLd ? `\t\t${renderJsonLdScript(meta.jsonLd, 'page')}\n` : ''
	return `${titled.slice(0, close)}${renderPageMetaHtml(meta)}${jsonLd}${titled.slice(close)}`
}

/** Selector for the server's page meta, removed by the client on navigation. */
export const SEO_PAGE_META_SELECTOR = '[data-seo="page"]'

function escapeXml(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

/** One sitemap entry; `lastmod` is a Unix time in seconds. */
export interface SitemapEntry {
	loc: string
	lastmod?: number
}

/** A sitemaps.org `urlset`. Entries past the protocol's 50,000 cap are dropped. */
export function renderSitemapXml(entries: readonly SitemapEntry[]): string {
	const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
	for (const entry of entries.slice(0, 50_000)) {
		const lastmod =
			entry.lastmod !== undefined && Number.isFinite(entry.lastmod) && entry.lastmod > 0
				? `<lastmod>${new Date(entry.lastmod * 1000).toISOString().slice(0, 10)}</lastmod>`
				: ''
		lines.push(`<url><loc>${escapeXml(entry.loc)}</loc>${lastmod}</url>`)
	}
	lines.push('</urlset>', '')
	return lines.join('\n')
}

/** Allow everything and point at the sitemap. */
export function renderRobotsTxt(origin: string): string {
	return `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`
}

/**
 * The document title for a path, shared by the server's HTML and the client
 * (ADR-0048 §5), so both show the same title. Null for product pages, whose
 * route sets `<title> | <instance name>` once the listing loads.
 */
export function seoPageTitle(pathname: string, siteName: string): string | null {
	const path = pathname.replace(/\/+$/, '') || '/'
	if (path === '/faqs') return `FAQ | ${siteName}`
	const ref = parseProductsPath(path)
	if (ref.type === 'index') return `Products | ${siteName}`
	if (ref.type === 'category') {
		const name = categoryNameFromSlug(ref.slug)
		return name ? `${name} | ${siteName}` : siteName
	}
	if (ref.type === 'product' || ref.type === 'legacy') return null
	return siteName
}
