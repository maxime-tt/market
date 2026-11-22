import { safeNpubEncode } from '@sdk/core/utils/utils'
// Type-only: ogTags imports this module to compose the page, so no runtime import back.
import type { OgProductMeta } from '@sdk/commerce/products/ogTags'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import { PRODUCTS_BASE_PATH, categoryNameFromSlug, categoryPath, parseProductsPath } from '@sdk/commerce/products/productUrls'

/**
 * Server-included page content for crawlers and first paint (ADR-0048).
 *
 * Pure string builders: no DOM, no network. Every value that came from a
 * relay (titles, descriptions, tags, image URLs) is untrusted and is escaped
 * here, at the point it enters HTML or JSON-LD.
 *
 * No cloaking: the fallback shows only what the product page shows, in the
 * same words, and is the same for every visitor.
 */

/** Longest description included in the fallback; the page shows it all, the fallback a bounded prefix. */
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
	/** What the fallback shows, e.g. "21,000 sats" or "25 USD". */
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
): { label: string; schema: SchemaAvailability } {
	if (visibility === 'pre-order') return { label: 'Pre-order', schema: 'https://schema.org/PreOrder' }
	if (stock !== undefined && stock > 0) return { label: `${stock} in stock`, schema: 'https://schema.org/InStock' }
	return { label: 'Out of stock', schema: 'https://schema.org/OutOfStock' }
}

/** `/profile/<npub>` and a short label, or null for a key that is not 64-hex. */
export function sellerProfile(pubkey: string | undefined): { path: string; label: string } | null {
	const npub = pubkey ? safeNpubEncode(pubkey) : null
	if (!npub) return null
	return { path: `/profile/${npub}`, label: `${npub.slice(0, 12)}…${npub.slice(-6)}` }
}

function descriptionParagraphs(description: string): string[] {
	const text = Array.from(description).slice(0, SEO_DESCRIPTION_MAX_CHARS).join('')
	return text
		.split(/\n\s*\n/)
		.map((part) => part.trim())
		.filter(Boolean)
}

/**
 * The product page as plain HTML, for inside `#root`. Uses the page's own
 * classes and the Arena colour scope so first paint resembles the real page; `createRoot` replaces it on
 * the client's first commit.
 */
export function renderProductFallbackHtml(meta: OgProductMeta, origin: string): string {
	const title = escapeHtml(meta.title)
	const price = formatListedPrice(meta.price, meta.currency)
	const availability = productAvailability(meta.visibility, meta.stock)
	const imageUrl = absolutizeImageUrl(meta.imageUrl, origin)
	const seller = sellerProfile(meta.sellerPubkey)

	const crumbs = [`<a href="${PRODUCTS_BASE_PATH}">Products</a>`]
	if (meta.category) crumbs.push(`<a href="${escapeHtml(categoryPath(meta.category))}">${escapeHtml(meta.category)}</a>`)
	crumbs.push(`<span class="pp-crumbs__here" aria-current="page">${title}</span>`)

	const parts: string[] = [
		`<div class="arena-chrome pp-seo-shell" data-seo-fallback="product"><main class="pp-page">`,
		`<nav class="pp-crumbs" aria-label="Breadcrumb">${crumbs.join(' <span aria-hidden="true">/</span> ')}</nav>`,
		`<article class="pp-seo">`,
	]
	if (imageUrl) parts.push(`<img class="pp-seo__image" src="${escapeHtml(imageUrl)}" alt="${title}" />`)
	parts.push(`<h1 class="pp-title">${title}</h1>`)
	if (price) parts.push(`<p>${escapeHtml(price.text)}</p>`)
	parts.push(`<p>${escapeHtml(availability.label)}</p>`)
	const paragraphs = descriptionParagraphs(meta.description)
	if (paragraphs.length > 0) {
		parts.push(
			`<section><h2>Description</h2>${paragraphs.map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br />')}</p>`).join('')}</section>`,
		)
	}
	if (seller) parts.push(`<p>Sold by: <a href="${escapeHtml(seller.path)}">${escapeHtml(seller.label)}</a></p>`)
	parts.push(`</article>`, `</main></div>`)
	return parts.join('')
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
			availability: availability.schema,
		}
	}

	const crumbs: Array<{ name: string; item: string }> = [{ name: 'Products', item: `${origin}${PRODUCTS_BASE_PATH}` }]
	if (meta.category) crumbs.push({ name: meta.category, item: `${origin}${categoryPath(meta.category)}` })
	crumbs.push({ name: meta.title, item: canonicalUrl })
	const breadcrumb = {
		'@context': 'https://schema.org',
		'@type': 'BreadcrumbList',
		itemListElement: crumbs.map((crumb, index) => ({ '@type': 'ListItem', position: index + 1, name: crumb.name, item: crumb.item })),
	}
	return [product, breadcrumb]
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

/** Most product links a category page lists in its HTML. */
export const SEO_CATEGORY_MAX_ITEMS = 50
/** Most product URLs in `/sitemap.xml`. */
export const SEO_SITEMAP_MAX_PRODUCTS = 2_000

/** One product link on a category page. */
export interface SeoProductLink {
	title: string
	/** A clean product path (`/products/<category>/<title>-<code>`). */
	path: string
	/** The listed price, as {@link formatListedPrice} writes it. */
	priceText?: string
}

/**
 * The browse page for one category as plain HTML: the hero, the category
 * tiles as links, the "Category" heading and up to {@link SEO_CATEGORY_MAX_ITEMS} product links, with the
 * words the page itself uses (`ui/products/category-tiles.tsx`,
 * `platform/web/products/ProductsBrowsePage.tsx`).
 */
export function renderCategoryFallbackHtml(
	categoryName: string,
	items: readonly SeoProductLink[],
	categories: readonly string[] = PRODUCT_CATEGORIES,
): string {
	const name = escapeHtml(categoryName)
	const parts: string[] = [
		`<div class="arena-chrome pp-seo-shell" data-seo-fallback="category"><main class="pp-page">`,
		`<header class="pp-hero"><div><p class="pp-kicker">Marketplace</p><h1 class="pp-hero__title">Things people <em>made.</em></h1>`,
		`<p class="pp-hero__blurb">Pay in sats, straight to the seller. No middleman, no account needed to look around.</p></div></header>`,
		// The page's category tiles, as links.
		`<nav class="pp-seo-tiles" aria-label="Categories">${categories.map((c) => `<a href="${escapeHtml(categoryPath(c))}">${escapeHtml(c)}</a>`).join(' ')}</nav>`,
		`<div class="pp-section"><div><p class="pp-kicker">Category</p><h2 class="pp-section__title"><em>${name}</em></h2></div></div>`,
	]
	const links = items.slice(0, SEO_CATEGORY_MAX_ITEMS).filter((item) => item.path.startsWith(`${PRODUCTS_BASE_PATH}/`))
	if (links.length > 0) {
		parts.push(`<ul class="pp-seo-list">`)
		for (const item of links) {
			const price = item.priceText ? ` <span>${escapeHtml(item.priceText)}</span>` : ''
			parts.push(`<li><a href="${escapeHtml(item.path)}">${escapeHtml(item.title)}</a>${price}</li>`)
		}
		parts.push(`</ul>`)
	}
	parts.push(`</main></div>`)
	return parts.join('')
}

/** Title, description and canonical for a page the server answers with the shell. */
export interface SeoPageMeta {
	title: string
	description: string
	canonicalUrl: string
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

/** Put the page's title, description and canonical into a shell. */
export function applyPageMeta(html: string, meta: SeoPageMeta): string {
	const titled = replaceDocumentTitle(html, meta.title)
	const close = titled.indexOf('</head>')
	if (close === -1) return titled
	return `${titled.slice(0, close)}${renderPageMetaHtml(meta)}${titled.slice(close)}`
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
