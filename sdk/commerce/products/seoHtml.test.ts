import { describe, expect, test } from 'bun:test'
import { applyServerRenderedBody, buildOgProductMeta, renderProductPageHtml, type OgProductMeta } from '@sdk/commerce/products/ogTags'
import {
	applyPageMeta,
	buildBreadcrumbJsonLd,
	buildCategoryBreadcrumbJsonLd,
	buildProductJsonLd,
	renderRobotsTxt,
	renderSitemapXml,
	seoPageTitle,
	escapeHtml,
	formatListedPrice,
	injectIntoRoot,
	productAvailability,
	renderJsonLdScript,
	replaceDocumentTitle,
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
		expect(formatListedPrice(5, 'WEIRDCOIN')).toEqual({ text: '5 WEIRDCOIN' })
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
		expect(productAvailability(undefined, undefined)).toEqual({ label: 'Stock not stated' })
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

describe('breadcrumb JSON-LD (the same items as the page breadcrumb links)', () => {
	test('positions follow the order of the crumbs', () => {
		expect(
			buildBreadcrumbJsonLd([
				{ name: 'A', item: 'https://x.test/a' },
				{ name: 'B', item: 'https://x.test/b' },
			]),
		).toEqual({
			'@context': 'https://schema.org',
			'@type': 'BreadcrumbList',
			itemListElement: [
				{ '@type': 'ListItem', position: 1, name: 'A', item: 'https://x.test/a' },
				{ '@type': 'ListItem', position: 2, name: 'B', item: 'https://x.test/b' },
			],
		})
	})
	test('a category page: Products / <Category>, at the clean URLs', () => {
		const list = buildCategoryBreadcrumbJsonLd('Food & Drink', ORIGIN) as { itemListElement: unknown[] }
		expect(list.itemListElement).toEqual([
			{ '@type': 'ListItem', position: 1, name: 'Products', item: `${ORIGIN}/products` },
			{ '@type': 'ListItem', position: 2, name: 'Food & Drink', item: `${ORIGIN}/products/food-and-drink` },
		])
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

	test('one page: og tags, JSON-LD and the title; #root is left for the app render', () => {
		const m = buildOgProductMeta(event)!
		const url = `${ORIGIN}${m.canonicalPath}`
		const html = renderProductPageHtml(SHELL, m, url, ORIGIN, 'Plebeian Reckless')
		expect(html).toContain('<title>Hardware &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; | Plebeian Reckless</title>')
		expect(html.match(/<title>/g)).toHaveLength(1)
		expect(html).toContain('<meta property="og:site_name" content="Plebeian Reckless" />')
		// No hand-written body: the server's React render goes in later (applyServerRenderedBody).
		expect(html).toContain('<div id="root"></div>')
		expect(html).not.toContain('data-seo-fallback')
		// The only scripts are the JSON-LD and the app bundle.
		expect(html.match(/<script/g)).toHaveLength(2)
		const [product, breadcrumb] = jsonLdBodies(html)[0] as Array<Record<string, unknown>>
		expect(product!.name).toBe('Hardware </title><script>alert(1)</script>')
		expect(product!.url).toBe(url)
		expect(breadcrumb!['@type']).toBe('BreadcrumbList')
	})

	test('without a site name the shell title stays', () => {
		const html = renderProductPageHtml(SHELL, meta(), CANONICAL, ORIGIN)
		expect(html).toContain('<title>Plebeian Market</title>')
		expect(html).toContain('<div id="root"></div>')
	})

	test('NSFW listings get no meta and no JSON-LD', () => {
		const nsfw = { ...event, tags: [...event.tags, ['content-warning', 'nsfw']] }
		const m = buildOgProductMeta(nsfw)
		expect(m).toBeNull()
		expect(renderProductPageHtml(SHELL, m, CANONICAL, ORIGIN, 'Plebeian Reckless')).toBe(SHELL)
	})
})

describe('applyServerRenderedBody (ADR-0048)', () => {
	const body = {
		rootHtml: '<main><a href="/products">Products</a></main>',
		bodyEndHtml: '<script type="application/json" id="__AR_SSR__">{}</script>',
	}

	test('the render goes inside the empty #root and its payload just before </body>, after the app bundle', () => {
		const html = applyServerRenderedBody(SHELL, body)
		expect(html).toContain('<div id="root"><main><a href="/products">Products</a></main></div>')
		const payload = html.indexOf('id="__AR_SSR__"')
		expect(payload).toBeGreaterThan(html.indexOf('/frontend.js'))
		expect(payload).toBeLessThan(html.lastIndexOf('</body>'))
	})

	test('head tags go in <head> before its first <link> or <script>, so the shell scripts see them', () => {
		const shell =
			'<html><head><meta charset="UTF-8" /><title>T</title><script>x()</script><link rel="icon" href="/i" /></head><body><div id="root"></div></body></html>'
		const tags = '<link rel="stylesheet" href="/fonts.css" />'
		const html = applyServerRenderedBody(shell, { ...body, headHtml: tags })
		expect(html.indexOf(tags)).toBeGreaterThan(html.indexOf('<title>'))
		expect(html.indexOf(tags)).toBeLessThan(html.indexOf('<script>x()'))
		expect(html.split(tags).length).toBe(2)
	})

	test('without head tags the head is untouched', () => {
		const html = applyServerRenderedBody(SHELL, body)
		expect(html.slice(0, html.indexOf('</head>'))).toBe(SHELL.slice(0, SHELL.indexOf('</head>')))
	})

	test('a shell without an empty #root is left alone (no payload without its markup)', () => {
		const filled = SHELL.replace('<div id="root"></div>', '<div id="root"><p>x</p></div>')
		expect(applyServerRenderedBody(filled, body)).toBe(filled)
	})
})

describe('page meta, sitemap and robots (ADR-0048 §4–§5)', () => {
	const shell = '<html><head><title>Plebeian Market</title></head><body><div id="root"></div></body></html>'

	test('applyPageMeta writes page JSON-LD into the head, marked data-seo="page"', () => {
		const html = applyPageMeta(shell, {
			title: 'Art | M',
			description: 'd',
			canonicalUrl: 'https://x.test/products/art',
			jsonLd: buildCategoryBreadcrumbJsonLd('Art', 'https://x.test'),
		})
		expect(html).toContain('<script type="application/ld+json" data-seo="page">')
		expect(html.indexOf('application/ld+json')).toBeLessThan(html.indexOf('</head>'))
		expect(jsonLdBodies(html)[0]).toEqual(buildCategoryBreadcrumbJsonLd('Art', 'https://x.test'))
		expect(applyPageMeta(shell, { title: 'A', description: 'd', canonicalUrl: 'https://x.test/' })).not.toContain('ld+json')
	})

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
