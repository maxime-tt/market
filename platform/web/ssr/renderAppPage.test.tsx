/**
 * ADR-0048: the server's render of a product and a category page, with the
 * app's own components. Crawlers read the first HTML response, so the
 * navigation they need must be real `<a href>`s in it: the header nav, the
 * footer, the breadcrumb (the same items as the BreadcrumbList JSON-LD), the
 * nine category tiles and the product cards.
 */
import { describe, expect, test } from 'bun:test'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import { buildOgProductMeta, type OgTagSourceEvent } from '@sdk/commerce/products/ogTags'
import { categoryPath, productPath } from '@sdk/commerce/products/productUrls'
import { buildCategoryBreadcrumbJsonLd, buildProductJsonLd } from '@sdk/commerce/products/seoHtml'
import { nip19 } from 'nostr-tools'
import { estimateNavFitMinWidth } from '@ui/appbar/nav-fit-estimate'
import { ABOVE_THE_FOLD_FONTS, fontHeadHtml } from './fontHead'
import type { RenderedAppPage } from './renderAppPage'
import { SSR_PAYLOAD_ID, type SsrRawEvent } from './ssrPayload'

const ORIGIN = 'https://market.example'

// The render runs in a fresh process (see renderAppPage.fixture.tsx).
const run = Bun.spawnSync([process.execPath, `${import.meta.dir}/renderAppPage.fixture.tsx`], {
	cwd: `${import.meta.dir}/../../..`,
	stderr: 'pipe',
})
if (run.exitCode !== 0) throw new Error(`renderAppPage.fixture.tsx failed: ${run.stderr.toString()}`)
const rendered = JSON.parse(run.stdout.toString()) as {
	sellerPk: string
	events: Record<'wallet' | 'miner' | 'painting', SsrRawEvent>
	product: RenderedAppPage
	category: RenderedAppPage
	live: RenderedAppPage
}
const { sellerPk } = rendered
const { wallet, miner, painting } = rendered.events

/** Every `href` on an `<a>` in the markup, in document order. */
function hrefs(html: string): string[] {
	return [...html.matchAll(/<a\b[^>]*?\shref="([^"]*)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&'))
}

/** The `<nav aria-label="Breadcrumb">` links: [href, text]. */
function breadcrumb(html: string): Array<[string, string]> {
	const nav = html.match(/<nav class="pp-crumbs" aria-label="Breadcrumb">([\s\S]*?)<\/nav>/)?.[1] ?? ''
	return [...nav.matchAll(/<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => [m[1]!, m[2]!.replace(/<[^>]+>/g, '').trim()])
}

function crumbsOf(jsonLd: unknown): Array<[string, string]> {
	const list = jsonLd as { itemListElement: Array<{ name: string; item: string }> }
	return list.itemListElement.map((entry) => [entry.item.replace(ORIGIN, ''), entry.name])
}

function expectChrome(links: string[]) {
	// Header nav.
	for (const path of ['/', '/products', '/auctions', '/community']) expect(links).toContain(path)
	// Footer.
	expect(links).toContain('/faqs')
	expect(links).toContain('https://plebeian.app')
}

describe('server HTML of a product page (ADR-0048)', () => {
	const path = productPath(wallet)
	const { rootHtml, payloadScript } = rendered.product
	const links = hrefs(rootHtml)

	test('renders the product itself: title, price and the seller from the kind 0', () => {
		expect(rootHtml).toContain('Hardware Wallet</h1>')
		expect(rootHtml).toContain('21,000')
		expect(rootHtml).toContain('Satoshi Stall')
	})

	test('header nav and footer links are <a href>s', () => {
		expectChrome(links)
	})

	test('the breadcrumb is Products / Bitcoin / Hardware Wallet, as links to the clean URLs, the same items as the BreadcrumbList JSON-LD', () => {
		const crumbs = breadcrumb(rootHtml)
		expect(crumbs).toEqual([
			['/products', 'Products'],
			['/products/bitcoin', 'Bitcoin'],
			[path, 'Hardware Wallet'],
		])
		const meta = buildOgProductMeta(wallet as unknown as OgTagSourceEvent)!
		const [, list] = buildProductJsonLd(meta, `${ORIGIN}${meta.canonicalPath}`, ORIGIN) as unknown[]
		expect(crumbsOf(list)).toEqual(crumbs)
	})

	test('links the seller profile', () => {
		expect(links).toContain(`/profile/${sellerPk}`)
	})

	test('the payload is in a JSON script, with no raw "<" from relay data', () => {
		expect(payloadScript.startsWith(`<script type="application/json" id="${SSR_PAYLOAD_ID}">`)).toBe(true)
		const json = payloadScript.slice(payloadScript.indexOf('>') + 1, payloadScript.lastIndexOf('</script>'))
		expect(json).not.toContain('<')
		expect(JSON.parse(json).product.event.id).toBe(wallet.id)
	})
})

describe('server HTML of a category page (ADR-0048)', () => {
	const { rootHtml, payloadScript } = rendered.category
	const links = hrefs(rootHtml)

	test('header nav and footer links are <a href>s', () => {
		expectChrome(links)
	})

	test('the breadcrumb is Products / Bitcoin, the same items as the BreadcrumbList JSON-LD', () => {
		const crumbs = breadcrumb(rootHtml)
		expect(crumbs).toEqual([
			['/products', 'Products'],
			['/products/bitcoin', 'Bitcoin'],
		])
		expect(crumbsOf(buildCategoryBreadcrumbJsonLd('Bitcoin', ORIGIN))).toEqual(crumbs)
	})

	test('a tile links every one of the nine categories (the open one goes back to all products)', () => {
		const tiles = [...rootHtml.matchAll(/<a\b[^>]*data-testid="category-tile-[^"]*"[^>]*>/g)].map((m) => m[0])
		expect(tiles).toHaveLength(PRODUCT_CATEGORIES.length)
		const tileHref = (tile: string) => tile.match(/href="([^"]*)"/)![1]
		// The open category's tile goes back to all products and is marked current; every other tile links its category.
		const open = tiles.filter((t) => t.includes('aria-current="page"'))
		expect(open).toHaveLength(1)
		expect(tileHref(open[0]!)).toBe('/products')
		expect(
			tiles
				.filter((t) => !open.includes(t))
				.map(tileHref)
				.sort(),
		).toEqual(
			PRODUCT_CATEGORIES.filter((name) => name !== 'Bitcoin')
				.map(categoryPath)
				.sort(),
		)
		// Each category's own page is linked from the page (its tile, or the breadcrumb for the open one).
		for (const name of PRODUCT_CATEGORIES) expect(links).toContain(categoryPath(name))
	})

	test('the product cards link the clean product URLs; other categories are not listed', () => {
		expect(links).toContain(productPath(wallet))
		expect(links).toContain(productPath(miner))
		expect(links).not.toContain(productPath(painting))
	})

	test('the payload carries the tiles, not the 500-listing read', () => {
		const json = JSON.parse(payloadScript.slice(payloadScript.indexOf('>') + 1, payloadScript.lastIndexOf('</script>')))
		expect(json.products).toBeUndefined()
		expect(json.tiles.find((t: { name: string }) => t.name === 'Bitcoin').count).toBe(2)
		expect(json.stream.events).toHaveLength(2)
	})
})

describe('server first paint matches the hydrated page (ADR-0048)', () => {
	test('the head links the bundled fonts and preloads the above-the-fold faces', () => {
		for (const page of [rendered.product, rendered.category]) {
			expect(page.headHtml).toBe(fontHeadHtml())
			expect(page.headHtml).toContain('<link rel="stylesheet" href="/fonts.css"')
			for (const href of ABOVE_THE_FOLD_FONTS) expect(page.headHtml).toContain(`href="${href}" as="font" type="font/woff2" crossorigin`)
		}
	})

	test('the bar carries the nav-fit estimate for the instance name, and keeps its links as <a href>s', () => {
		const bar = (html: string) => html.slice(html.indexOf('data-slot="app-bar"'), html.indexOf('</header>'))
		const estimate = (brand: string) => estimateNavFitMinWidth({ brand, hasLogo: true, labels: ['Products', 'Auctions', 'Community'] })
		expect(bar(rendered.product.rootHtml)).toContain(`max-width: ${estimate('Test Market') - 0.02}px`)
		expect(bar(rendered.live.rootHtml)).toContain(`max-width: ${estimate('Plebeian Reckless') - 0.02}px`)
		expect(bar(rendered.live.rootHtml)).toContain('data-nav-estimate')
		expect(bar(rendered.live.rootHtml)).toContain('data-slot="app-bar-menu-button"')
		// The full name, not cut by the list (the estimate hands the list to the menu instead).
		expect(rendered.live.rootHtml).toContain('Plebeian Reckless')
		for (const path of ['/products', '/auctions', '/community']) expect(hrefs(bar(rendered.live.rootHtml))).toContain(path)
	})

	test('the payload carries the estimate, so the browser seeds it', () => {
		const json = JSON.parse(
			rendered.live.payloadScript.slice(rendered.live.payloadScript.indexOf('>') + 1, rendered.live.payloadScript.lastIndexOf('</script>')),
		)
		expect(json.appBar).toEqual({
			brand: 'Plebeian Reckless',
			hasLogo: true,
			labels: ['Products', 'Auctions', 'Community'],
			minWidth: estimateNavFitMinWidth({ brand: 'Plebeian Reckless', hasLogo: true, labels: ['Products', 'Auctions', 'Community'] }),
		})
	})

	test('a seller with no kind 0 shows the shortened npub, not "Loading…"', () => {
		const npub = nip19.npubEncode(sellerPk)
		expect(rendered.live.rootHtml).not.toContain('Loading…')
		expect(rendered.live.rootHtml).toContain(`${npub.slice(0, 9)}..${npub.slice(-6)}`)
	})

	test('the hero reserves the ≈ fiat line while the rates load', () => {
		expect(rendered.product.rootHtml).toMatch(/<p class="pp-price-hero__fiat" aria-hidden="true"><span class="inline-block animate-pulse/)
	})
})
