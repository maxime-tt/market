import { describe, expect, test } from 'bun:test'
import { buildOgProductMeta, renderProductPageHtml, type OgProductMeta } from '@sdk/commerce/products/ogTags'
import {
	applyPageMeta,
	buildProductJsonLd,
	renderCategoryFallbackHtml,
	renderRobotsTxt,
	renderSitemapXml,
	SEO_CATEGORY_MAX_ITEMS,
	seoPageTitle,
	escapeHtml,
	formatListedPrice,
	injectIntoRoot,
	productAvailability,
	renderJsonLdScript,
	renderProductFallbackHtml,
	replaceDocumentTitle,
	SEO_DESCRIPTION_MAX_CHARS,
	sellerProfile,
	serializeJsonLd,
} from '@sdk/commerce/products/seoHtml'

const ORIGIN = 'https://market.example'
const PUBKEY = 'a'.repeat(64)
const CANONICAL = `${ORIGIN}/products/bitcoin/hardware-wallet-abcdefgh`

const SHELL = `<!doctype html>
<html>
	<head>
		<title>Plebeian Market</title>
	</head>
	<body>
		<div id="root"></div>
		<script type="module" src="/frontend.js"></script>
	</body>
</html>`

function meta(overrides: Partial<OgProductMeta> = {}): OgProductMeta {
	return {
		title: 'Hardware Wallet',
		description: 'A wallet for sats.\n\nShips worldwide.',
		imageUrl: 'https://cdn.example/wallet.png',
		price: 21000,
		currency: 'SATS',
		category: 'Bitcoin',
		sellerPubkey: PUBKEY,
		stock: 3,
		visibility: 'on-sale',
		canonicalPath: '/products/bitcoin/hardware-wallet-abcdefgh',
		...overrides,
	}
}

function jsonLdBodies(html: string): unknown[] {
	return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]!))
}

describe('escapeHtml', () => {
	test('escapes the five HTML metacharacters', () => {
		expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
	})
})

describe('formatListedPrice', () => {
	test('SATS, SAT and a missing currency show sats; JSON-LD in BTC', () => {
		expect(formatListedPrice(21000, 'SATS')).toEqual({ text: '21,000 sats', offer: { price: '0.00021', priceCurrency: 'BTC' } })
		expect(formatListedPrice(1, 'sat')?.text).toBe('1 sats')
		expect(formatListedPrice(100_000_000, undefined)).toEqual({ text: '100,000,000 sats', offer: { price: '1', priceCurrency: 'BTC' } })
	})
	test('BTC listings are shown in sats', () => {
		expect(formatListedPrice(0.001, 'BTC')).toEqual({ text: '100,000 sats', offer: { price: '0.001', priceCurrency: 'BTC' } })
	})
	test('a three-letter code is passed through', () => {
		expect(formatListedPrice(25.5, 'usd')).toEqual({ text: '25.5 USD', offer: { price: '25.5', priceCurrency: 'USD' } })
	})
	test('anything else gets text but no offer price', () => {
		expect(formatListedPrice(5, 'SHITCOINZ')).toEqual({ text: '5 SHITCOINZ' })
	})
	test('missing, negative or non-finite prices give nothing', () => {
		expect(formatListedPrice(undefined, 'SATS')).toBeNull()
		expect(formatListedPrice(-1, 'SATS')).toBeNull()
		expect(formatListedPrice(Number.NaN, 'SATS')).toBeNull()
	})
})

describe('productAvailability', () => {
	test('mirrors the buy card wording', () => {
		expect(productAvailability('pre-order', 0)).toEqual({ label: 'Pre-order', schema: 'https://schema.org/PreOrder' })
		expect(productAvailability('on-sale', 4)).toEqual({ label: '4 in stock', schema: 'https://schema.org/InStock' })
		expect(productAvailability('on-sale', 0)).toEqual({ label: 'Out of stock', schema: 'https://schema.org/OutOfStock' })
		expect(productAvailability(undefined, undefined).label).toBe('Out of stock')
	})
})

describe('sellerProfile', () => {
	test('links to the npub profile', () => {
		const seller = sellerProfile(PUBKEY)!
		expect(seller.path).toMatch(/^\/profile\/npub1[0-9a-z]+$/)
		expect(seller.label).toContain('…')
	})
	test('rejects a key that is not 64-hex', () => {
		expect(sellerProfile('"><script>')).toBeNull()
		expect(sellerProfile(undefined)).toBeNull()
	})
})

describe('renderProductFallbackHtml', () => {
	test('has the breadcrumb, h1, price, availability, image, description and seller', () => {
		const html = renderProductFallbackHtml(meta(), ORIGIN)
		expect(html).toStartWith('<div class="arena-chrome pp-seo-shell" data-seo-fallback="product"><main class="pp-page">')
		expect(html).toEndWith('</main></div>')
		expect(html).toContain('<nav class="pp-crumbs" aria-label="Breadcrumb"><a href="/products">Products</a>')
		expect(html).toContain('<a href="/products/bitcoin">Bitcoin</a>')
		expect(html).toContain('<span class="pp-crumbs__here" aria-current="page">Hardware Wallet</span>')
		expect(html.match(/<h1/g)).toHaveLength(1)
		expect(html).toContain('<h1 class="pp-title">Hardware Wallet</h1>')
		expect(html).toContain('<p>21,000 sats</p>')
		expect(html).toContain('<p>3 in stock</p>')
		expect(html).toContain('<img class="pp-seo__image" src="https://cdn.example/wallet.png" alt="Hardware Wallet" />')
		expect(html).toContain('<p>A wallet for sats.</p><p>Ships worldwide.</p>')
		expect(html).toMatch(/Sold by: <a href="\/profile\/npub1[0-9a-z]+">/)
		expect(html).not.toMatch(/crypto/i)
	})
	test('omits what the listing does not have', () => {
		const html = renderProductFallbackHtml(
			meta({ imageUrl: undefined, price: undefined, category: undefined, sellerPubkey: undefined, description: '' }),
			ORIGIN,
		)
		expect(html).not.toContain('<img')
		expect(html).not.toContain('sats')
		expect(html).not.toContain('Sold by')
		expect(html).not.toContain('Description')
		expect(html).toContain('<a href="/products">Products</a> <span aria-hidden="true">/</span> <span class="pp-crumbs__here"')
	})
	test('relative images are absolutized; javascript: and data: images are dropped', () => {
		expect(renderProductFallbackHtml(meta({ imageUrl: '/images/a.png' }), ORIGIN)).toContain(`src="${ORIGIN}/images/a.png"`)
		expect(renderProductFallbackHtml(meta({ imageUrl: 'javascript:alert(1)' }), ORIGIN)).not.toContain('<img')
		expect(renderProductFallbackHtml(meta({ imageUrl: 'data:image/svg+xml,<svg onload=alert(1)>' }), ORIGIN)).not.toContain('<img')
		expect(renderProductFallbackHtml(meta({ imageUrl: '//evil.example/a.png' }), ORIGIN)).not.toContain('<img')
	})
	test('hostile titles, descriptions, categories and image URLs are escaped', () => {
		const hostile = `</title></main><script>alert(1)</script><img src=x onerror=alert(2)>`
		const html = renderProductFallbackHtml(
			meta({
				title: hostile,
				description: `${hostile}\n\n<iframe src="javascript:alert(3)">`,
				category: `"><script>alert(4)</script>`,
				imageUrl: `https://cdn.example/a.png" onerror="alert(5)`,
			}),
			ORIGIN,
		)
		expect(html).not.toContain('<script')
		expect(html).not.toContain('<iframe')
		expect(html).not.toContain('<img src=x')
		expect(html).not.toContain('" onerror="')
		expect(html).toContain('&lt;/title&gt;&lt;/main&gt;&lt;script&gt;alert(1)&lt;/script&gt;')
		expect(html.match(/<\/main>/g)).toHaveLength(1)
	})
	test('the description is capped', () => {
		const html = renderProductFallbackHtml(meta({ description: 'x'.repeat(SEO_DESCRIPTION_MAX_CHARS + 500) }), ORIGIN)
		expect(html).toContain(`<p>${'x'.repeat(SEO_DESCRIPTION_MAX_CHARS)}</p>`)
		expect(html).not.toContain('x'.repeat(SEO_DESCRIPTION_MAX_CHARS + 1))
	})
})

describe('buildProductJsonLd', () => {
	test('Product + Offer + BreadcrumbList from what the page shows', () => {
		const [product, breadcrumb] = buildProductJsonLd(meta(), CANONICAL, ORIGIN) as Array<Record<string, any>>
		expect(product).toEqual({
			'@context': 'https://schema.org',
			'@type': 'Product',
			name: 'Hardware Wallet',
			url: CANONICAL,
			description: 'A wallet for sats.\n\nShips worldwide.',
			image: ['https://cdn.example/wallet.png'],
			offers: {
				'@type': 'Offer',
				url: CANONICAL,
				price: '0.00021',
				priceCurrency: 'BTC',
				availability: 'https://schema.org/InStock',
			},
		})
		expect(breadcrumb!['@type']).toBe('BreadcrumbList')
		expect(breadcrumb!.itemListElement).toEqual([
			{ '@type': 'ListItem', position: 1, name: 'Products', item: `${ORIGIN}/products` },
			{ '@type': 'ListItem', position: 2, name: 'Bitcoin', item: `${ORIGIN}/products/bitcoin` },
			{ '@type': 'ListItem', position: 3, name: 'Hardware Wallet', item: CANONICAL },
		])
		expect(JSON.stringify(product)).not.toContain('seller')
	})
	test('no Offer when the price cannot be written as one', () => {
		const [noPrice] = buildProductJsonLd(meta({ price: undefined }), CANONICAL, ORIGIN) as Array<Record<string, unknown>>
		expect(noPrice!.offers).toBeUndefined()
		const [odd] = buildProductJsonLd(meta({ currency: 'WEIRDCOIN' }), CANONICAL, ORIGIN) as Array<Record<string, unknown>>
		expect(odd!.offers).toBeUndefined()
	})
})

describe('serializeJsonLd', () => {
	test('a value cannot close the script or open a comment', () => {
		const out = serializeJsonLd({ name: '</script><script>alert(1)</script><!-- & \u2028\u2029' })
		expect(out).not.toContain('<')
		expect(out).not.toContain('>')
		expect(out).not.toContain('&')
		expect(out).not.toContain('\u2028')
		expect(out).not.toContain('\u2029')
		expect(JSON.parse(out)).toEqual({ name: '</script><script>alert(1)</script><!-- & \u2028\u2029' })
	})
	test('renderJsonLdScript tags the script for removal', () => {
		expect(renderJsonLdScript({ a: 1 }, 'product')).toBe('<script type="application/ld+json" data-seo="product">{"a":1}</script>')
	})
})

describe('injectIntoRoot and replaceDocumentTitle', () => {
	test('fills an empty root, leaves others alone', () => {
		expect(injectIntoRoot(SHELL, '<p>x</p>')).toContain('<div id="root"><p>x</p></div>')
		expect(injectIntoRoot('<div id="root"><b>ssr</b></div>', '<p>x</p>')).toBe('<div id="root"><b>ssr</b></div>')
		expect(injectIntoRoot('<body></body>', '<p>x</p>')).toBe('<body></body>')
	})
	test('$ patterns in the fragment are inserted literally', () => {
		expect(injectIntoRoot(SHELL, "$& $' $`")).toContain('<div id="root">$& $\' $`</div>')
	})
	test('replaces and escapes the title', () => {
		expect(replaceDocumentTitle(SHELL, '<b>A</b> | Site')).toContain('<title>&lt;b&gt;A&lt;/b&gt; | Site</title>')
		expect(replaceDocumentTitle('<head></head>', 'A')).toBe('<head></head>')
	})
})

describe('renderProductPageHtml (ADR-0048)', () => {
	const event = {
		pubkey: PUBKEY,
		content: 'Keeps your sats offline.',
		tags: [
			['d', 'wallet'],
			['title', 'Hardware </title><script>alert(1)</script>'],
			['price', '21000', 'SATS'],
			['t', 'gadgets'],
			['t', 'Bitcoin'],
			['stock', '2'],
			['visibility', 'on-sale'],
			['image', 'https://cdn.example/w.png'],
		],
	}

	test('buildOgProductMeta picks the known category, seller, stock and visibility', () => {
		const m = buildOgProductMeta(event)!
		expect(m.category).toBe('Bitcoin')
		expect(m.sellerPubkey).toBe(PUBKEY)
		expect(m.stock).toBe(2)
		expect(m.visibility).toBe('on-sale')
	})

	test('one page: og tags, JSON-LD, the title and the fallback', () => {
		const m = buildOgProductMeta(event)!
		const url = `${ORIGIN}${m.canonicalPath}`
		const html = renderProductPageHtml(SHELL, m, url, ORIGIN, 'Plebeian Reckless')
		expect(html).toContain('<title>Hardware &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; | Plebeian Reckless</title>')
		expect(html.match(/<title>/g)).toHaveLength(1)
		expect(html).toContain('<meta property="og:site_name" content="Plebeian Reckless" />')
		expect(html).toContain('<div id="root"><div class="arena-chrome pp-seo-shell" data-seo-fallback="product"><main class="pp-page">')
		// The only scripts are the JSON-LD and the app bundle.
		expect(html.match(/<script/g)).toHaveLength(2)
		const [product] = jsonLdBodies(html)[0] as Array<Record<string, unknown>>
		expect(product!.name).toBe('Hardware </title><script>alert(1)</script>')
		expect(product!.url).toBe(url)
	})

	test('without a site name the shell title stays', () => {
		const html = renderProductPageHtml(SHELL, meta(), CANONICAL, ORIGIN)
		expect(html).toContain('<title>Plebeian Market</title>')
		expect(html).toContain('data-seo-fallback="product"')
	})

	test('NSFW listings get no fallback and no JSON-LD', () => {
		const nsfw = { ...event, tags: [...event.tags, ['content-warning', 'nsfw']] }
		const m = buildOgProductMeta(nsfw)
		expect(m).toBeNull()
		expect(renderProductPageHtml(SHELL, m, CANONICAL, ORIGIN, 'Plebeian Reckless')).toBe(SHELL)
	})
})

describe('category fallback (ADR-0048 §3)', () => {
	const items = (n: number) =>
		Array.from({ length: n }, (_, i) => ({ title: `Item ${i}`, path: `/products/bitcoin/item-${i}`, priceText: '1,000 sats' }))

	test('uses the browse page words, links every category and lists the items', () => {
		const html = renderCategoryFallbackHtml('Bitcoin', items(2))
		expect(html).toContain('data-seo-fallback="category"')
		expect(html).toContain('Things people <em>made.</em>')
		expect(html).toContain('Pay in sats, straight to the seller.')
		expect(html).toContain('<a href="/products/food-and-drink">Food &amp; Drink</a>')
		expect(html).toContain('<em>Bitcoin</em>')
		expect(html).toContain('<li><a href="/products/bitcoin/item-0">Item 0</a> <span>1,000 sats</span></li>')
	})

	test('caps the list at 50 links', () => {
		const html = renderCategoryFallbackHtml('Bitcoin', items(80))
		expect(html.match(/<li>/g)).toHaveLength(SEO_CATEGORY_MAX_ITEMS)
		expect(SEO_CATEGORY_MAX_ITEMS).toBe(50)
	})

	test('escapes titles and prices and drops links that are not product paths', () => {
		const html = renderCategoryFallbackHtml('Art', [
			{ title: '<img src=x onerror=alert(1)>', path: '/products/art/x-1', priceText: '"><script>' },
			{ title: 'Evil', path: 'javascript:alert(1)' },
			{ title: 'Elsewhere', path: 'https://evil.example/products/x' },
		])
		expect(html).not.toContain('<img')
		expect(html).not.toContain('<script')
		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
		expect(html).not.toContain('javascript:')
		expect(html).not.toContain('evil.example')
	})

	test('no list when there are no items', () => {
		expect(renderCategoryFallbackHtml('Art', [])).not.toContain('<ul')
	})
})

describe('page meta, sitemap and robots (ADR-0048 §4–§5)', () => {
	const shell = '<html><head><title>Plebeian Market</title></head><body><div id="root"></div></body></html>'

	test('applyPageMeta sets the title, description and canonical, escaped', () => {
		const html = applyPageMeta(shell, { title: 'FAQ | A&B', description: 'Say "hi" <b>', canonicalUrl: 'https://x.test/faqs' })
		expect(html).toContain('<title>FAQ | A&amp;B</title>')
		expect(html).toContain('<meta name="description" content="Say &quot;hi&quot; &lt;b&gt;" data-seo="page" />')
		expect(html).toContain('<link rel="canonical" href="https://x.test/faqs" data-seo="page" />')
		expect(html.indexOf('rel="canonical"')).toBeLessThan(html.indexOf('</head>'))
	})

	test('sitemap escapes locations and writes lastmod as a date', () => {
		const xml = renderSitemapXml([
			{ loc: 'https://x.test/' },
			{ loc: "https://x.test/products/a?b=1&c='2'<", lastmod: 1_700_000_000 },
			{ loc: 'https://x.test/products/bad', lastmod: Number.NaN },
		])
		expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
		expect(xml).toContain('<loc>https://x.test/products/a?b=1&amp;c=&apos;2&apos;&lt;</loc><lastmod>2023-11-14</lastmod>')
		expect(xml).toContain('<url><loc>https://x.test/products/bad</loc></url>')
		expect(xml.match(/<url>/g)).toHaveLength(3)
	})

	test('robots allows everything and points at the sitemap', () => {
		expect(renderRobotsTxt('https://x.test')).toBe('User-agent: *\nAllow: /\n\nSitemap: https://x.test/sitemap.xml\n')
	})

	test('seoPageTitle is the same title the server writes', () => {
		expect(seoPageTitle('/', 'M')).toBe('M')
		expect(seoPageTitle('/faqs/', 'M')).toBe('FAQ | M')
		expect(seoPageTitle('/products', 'M')).toBe('Products | M')
		expect(seoPageTitle('/products/food-and-drink', 'M')).toBe('Food & Drink | M')
		expect(seoPageTitle('/products/nope', 'M')).toBe('M')
		expect(seoPageTitle('/products/bitcoin/item-abcd1234', 'M')).toBeNull()
		expect(seoPageTitle('/dashboard', 'M')).toBe('M')
	})
})
