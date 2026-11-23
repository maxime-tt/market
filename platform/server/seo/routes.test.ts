import { afterEach, describe, expect, mock, test } from 'bun:test'

// The payload's config is what `/api/config` serves; that needs the app key, which tests have not got.
mock.module('../http/config', () => ({ buildPublicConfig: () => ({ appPublicKey: 'c'.repeat(64) }) }))
import { compiledInPageMeta, serveCategoryPage, setSeoCatalogForTests, sitemapEntries, withCompiledInPageMeta } from './routes'
import type { CatalogListing, SeoCatalog } from './catalog'
import { renderPageBody, setServerRenderer, type ServerRenderAppPage, type ServerSsrPayload } from './ssr'

const SHELL = '<html><head><title>Plebeian Market</title></head><body><div id="root"></div></body></html>'
const okShell = async () => ({ ok: true, text: async () => SHELL })
const indexShell = new Response('INDEX')

function listing(d: string, category: string): CatalogListing {
	const event = {
		id: d.padEnd(64, '0'),
		kind: 30402,
		pubkey: 'a'.repeat(64),
		created_at: 1,
		content: '',
		sig: 'b'.repeat(128),
		tags: [
			['d', d],
			['title', `Item ${d}`],
			['t', category],
		],
	}
	return {
		title: `Item ${d}`,
		path: `/products/${category.toLowerCase()}/item-${d}`,
		address: `30402:${event.pubkey}:${d}`,
		createdAt: 1,
		event,
		purchasable: true,
	}
}

function fakeCatalog(items: CatalogListing[] | null): SeoCatalog & { asked: number } {
	const catalog = {
		asked: 0,
		browseListings: async () => {
			catalog.asked++
			return items
		},
		sitemapListings: async () => [],
	}
	return catalog
}

/** A renderer that records its payloads and renders a marker the tests can find. */
function fakeRenderer(render?: ServerRenderAppPage) {
	const payloads: ServerSsrPayload[] = []
	setServerRenderer(async (payload) => {
		payloads.push(payload)
		if (render) return render(payload)
		return {
			rootHtml: `<main data-test="rendered"><a href="/products">Products</a></main>`,
			payloadScript: '<script type="application/json" id="__AR_SSR__">{}</script>',
		}
	})
	return payloads
}

afterEach(() => {
	setSeoCatalogForTests(null)
	setServerRenderer(null)
})

describe('compiled-in page meta', () => {
	test('home, products and FAQ get a title, description and canonical', () => {
		const home = compiledInPageMeta('/', 'https://x.test', 'M')!
		expect(home.title).toBe('M')
		expect(home.canonicalUrl).toBe('https://x.test/')
		expect(home.description).toContain('for Bitcoin')
		expect(compiledInPageMeta('/products/', 'https://x.test', 'M')!.canonicalUrl).toBe('https://x.test/products')
		expect(compiledInPageMeta('/faqs', 'https://x.test', 'M')!.title).toBe('FAQ | M')
	})

	test('other paths keep the shell as it is', () => {
		expect(compiledInPageMeta('/dashboard', 'https://x.test', 'M')).toBeNull()
		expect(withCompiledInPageMeta(SHELL, '/dashboard')).toBe(SHELL)
		expect(withCompiledInPageMeta(SHELL, '/faqs')).toContain('rel="canonical"')
	})
})

describe('category pages (ADR-0048: the app renders them)', () => {
	test('a known category: meta, BreadcrumbList JSON-LD, the rendered page inside #root and its payload at the end of body', async () => {
		setSeoCatalogForTests(fakeCatalog([listing('w1', 'Bitcoin'), listing('a1', 'Art'), listing('w2', 'Bitcoin')]))
		const payloads = fakeRenderer()
		const html = await (await serveCategoryPage('bitcoin', indexShell, okShell, '/products/bitcoin')).text()
		expect(html).toContain('<title>Bitcoin | ')
		expect(html).toContain('/products/bitcoin" data-seo="page"')
		expect(html).toContain('"@type":"BreadcrumbList"')
		expect(html).toContain('<div id="root"><main data-test="rendered"><a href="/products">Products</a></main></div>')
		expect(html.indexOf('id="__AR_SSR__"')).toBeLessThan(html.indexOf('</body>'))
		expect(html.indexOf('id="__AR_SSR__"')).toBeGreaterThan(html.indexOf('</div>'))

		// Every listing for the tiles; only this category's for the list, under the request's path.
		expect(payloads).toHaveLength(1)
		expect(payloads[0]!.path).toBe('/products/bitcoin')
		expect(payloads[0]!.products!.map((e) => e.tags[0]![1])).toEqual(['w1', 'a1', 'w2'])
		expect(payloads[0]!.stream).toEqual({ tag: 'Bitcoin', events: [listing('w1', 'Bitcoin').event, listing('w2', 'Bitcoin').event] })
	})

	test('no relay answer: the meta, an empty #root and no render', async () => {
		setSeoCatalogForTests(fakeCatalog(null))
		const payloads = fakeRenderer()
		const html = await (await serveCategoryPage('art', indexShell, okShell)).text()
		expect(html).toContain('<title>Art | ')
		expect(html).toContain('<div id="root"></div>')
		expect(payloads).toHaveLength(0)
	})

	test('a renderer that throws: the meta and an empty #root, never an error', async () => {
		setSeoCatalogForTests(fakeCatalog([listing('w1', 'Bitcoin')]))
		fakeRenderer(() => Promise.reject(new Error('render exploded')))
		const res = await serveCategoryPage('bitcoin', indexShell, okShell)
		expect(res.status).toBe(200)
		const html = await res.text()
		expect(html).toContain('<title>Bitcoin | ')
		expect(html).toContain('<div id="root"></div>')
		expect(html).not.toContain('__AR_SSR__')
	})

	test('an unknown category gives the plain shell, without a relay read; a failed shell gives indexShell', async () => {
		const catalog = fakeCatalog([])
		setSeoCatalogForTests(catalog)
		expect(await (await serveCategoryPage('nope', indexShell, okShell)).text()).toBe(SHELL)
		expect(await serveCategoryPage('art', indexShell, async () => ({ ok: false, text: async () => '' }))).toBe(indexShell)
		expect(await serveCategoryPage('art', indexShell, () => Promise.reject(new Error('down')))).toBe(indexShell)
		expect(catalog.asked).toBe(0)
	})

	test('a failed relay read gives the plain shell, never an error', async () => {
		setSeoCatalogForTests({ browseListings: () => Promise.reject(new Error('boom')), sitemapListings: async () => [] })
		const res = await serveCategoryPage('art', indexShell, okShell)
		expect(res.status).toBe(200)
		expect(await res.text()).toBe(SHELL)
	})
})

describe('renderPageBody deadline', () => {
	test('no renderer, or one that misses the deadline, gives null (the shell)', async () => {
		const payload = { v: 1 as const, path: '/products/art', config: {} as ServerSsrPayload['config'] }
		expect(await renderPageBody(payload, 50)).toBeNull()
		setServerRenderer(() => new Promise(() => {}))
		const started = Date.now()
		expect(await renderPageBody(payload, 50)).toBeNull()
		expect(Date.now() - started).toBeLessThan(500)
		setServerRenderer(async () => ({ rootHtml: '<p>ok</p>', payloadScript: '<script></script>' }))
		expect(await renderPageBody(payload, 50)).toEqual({ rootHtml: '<p>ok</p>', bodyEndHtml: '<script></script>' })
	})
})

describe('sitemap entries', () => {
	test('fixed pages, every category, then listings with lastmod', async () => {
		const entries = await sitemapEntries('https://x.test', {
			sitemapListings: async () => [
				{
					title: 'W',
					path: '/products/bitcoin/w-abcd1234',
					address: '30402:pk:w',
					createdAt: 1_700_000_000,
					event: { id: 'e', pubkey: 'pk', kind: 30402, created_at: 1_700_000_000, tags: [], content: '', sig: 's' },
					purchasable: true,
				},
			],
		})
		expect(entries.slice(0, 3).map((e) => e.loc)).toEqual(['https://x.test/', 'https://x.test/products', 'https://x.test/faqs'])
		expect(entries.some((e) => e.loc === 'https://x.test/products/food-and-drink')).toBe(true)
		expect(entries.at(-1)).toEqual({ loc: 'https://x.test/products/bitcoin/w-abcd1234', lastmod: 1_700_000_000 })
	})

	test('a failed scan still lists the fixed pages', async () => {
		const entries = await sitemapEntries('https://x.test', { sitemapListings: () => Promise.reject(new Error('x')) })
		expect(entries.length).toBeGreaterThan(3)
		expect(entries.every((e) => e.lastmod === undefined)).toBe(true)
	})
})
