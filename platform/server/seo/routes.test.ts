import { afterEach, describe, expect, test } from 'bun:test'
import { compiledInPageMeta, serveCategoryPage, setSeoCatalogForTests, sitemapEntries, withCompiledInPageMeta } from './routes'
import type { SeoCatalog } from './catalog'

const SHELL = '<html><head><title>Plebeian Market</title></head><body><div id="root"></div></body></html>'
const okShell = async () => ({ ok: true, text: async () => SHELL })
const indexShell = new Response('INDEX')

function fakeCatalog(items: Awaited<ReturnType<SeoCatalog['categoryListings']>>): SeoCatalog & { asked: string[] } {
	const asked: string[] = []
	return {
		asked,
		categoryListings: async (slug) => {
			asked.push(slug)
			return items
		},
		sitemapListings: async () => [],
	}
}

afterEach(() => setSeoCatalogForTests(null))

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

describe('category pages', () => {
	test('a known category gets meta and its product links', async () => {
		setSeoCatalogForTests(fakeCatalog([{ title: 'Wallet <b>', path: '/products/bitcoin/wallet-abcd1234', priceText: '5 sats' }]))
		const res = await serveCategoryPage('bitcoin', indexShell, okShell)
		const html = await res.text()
		expect(html).toContain('<title>Bitcoin | ')
		expect(html).toContain('/products/bitcoin" data-seo="page"')
		expect(html).toContain('<a href="/products/bitcoin/wallet-abcd1234">Wallet &lt;b&gt;</a>')
	})

	test('no relay answer: the page without the list', async () => {
		setSeoCatalogForTests(fakeCatalog(null))
		const html = await (await serveCategoryPage('art', indexShell, okShell)).text()
		expect(html).toContain('data-seo-fallback="category"')
		expect(html).not.toContain('<ul')
	})

	test('an unknown category gives the plain shell, without a relay read; a failed shell gives indexShell', async () => {
		const catalog = fakeCatalog([])
		setSeoCatalogForTests(catalog)
		expect(await (await serveCategoryPage('nope', indexShell, okShell)).text()).toBe(SHELL)
		expect(await serveCategoryPage('art', indexShell, async () => ({ ok: false, text: async () => '' }))).toBe(indexShell)
		expect(await serveCategoryPage('art', indexShell, () => Promise.reject(new Error('down')))).toBe(indexShell)
		expect(catalog.asked).toEqual([])
	})

	test('a failed relay read or render gives the plain shell, never an error', async () => {
		setSeoCatalogForTests({ categoryListings: () => Promise.reject(new Error('boom')), sitemapListings: async () => [] })
		const res = await serveCategoryPage('art', indexShell, okShell)
		expect(res.status).toBe(200)
		expect(await res.text()).toBe(SHELL)
	})
})

describe('sitemap entries', () => {
	test('fixed pages, every category, then listings with lastmod', async () => {
		const entries = await sitemapEntries('https://x.test', {
			sitemapListings: async () => [
				{ title: 'W', path: '/products/bitcoin/w-abcd1234', address: '30402:pk:w', createdAt: 1_700_000_000, inStock: true },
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
