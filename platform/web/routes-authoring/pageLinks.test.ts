import { describe, expect, test } from 'bun:test'
import type { StorefrontPage } from '@sdk/commerce/storefront/storefrontPage'
import { NO_LINKS, extractPageLinks, sitePathOf } from './pageLinks'

const ORIGIN = 'https://shop.example'
const page = (content: { type: string; props: Record<string, unknown> }[]) => ({ content }) as unknown as StorefrontPage

describe('sitePathOf (ADR-0061 §8)', () => {
	test('keeps site paths, without query, hash or trailing slash', () => {
		expect(sitePathOf('/about')).toBe('/about')
		expect(sitePathOf('/products/?q=hat#top')).toBe('/products')
		expect(sitePathOf('/')).toBe('/')
		expect(sitePathOf(`${ORIGIN}/faqs/`, ORIGIN)).toBe('/faqs')
	})

	test('drops links that leave the site', () => {
		expect(sitePathOf('//evil.example/x')).toBeNull()
		expect(sitePathOf('https://other.example/about', ORIGIN)).toBeNull()
		expect(sitePathOf('https://shop.example/about')).toBeNull()
		expect(sitePathOf('mailto:hi@shop.example')).toBeNull()
		expect(sitePathOf('about')).toBeNull()
		expect(sitePathOf('  ')).toBeNull()
	})
})

describe('extractPageLinks (ADR-0061 §8)', () => {
	test('no page, no links', () => {
		expect(extractPageLinks(null)).toEqual(NO_LINKS)
	})

	test('finds button, card and link-list links, once each', () => {
		const links = extractPageLinks(
			page([
				{ type: 'Hero', props: { ctaHref: '/products' } },
				{ type: 'Card', props: { linkHref: `${ORIGIN}/about`, title: 'x' } },
				{
					type: 'LinkList',
					props: {
						links: [
							{ label: 'a', href: '/faqs' },
							{ label: 'b', href: '/products' },
							{ label: 'c', href: 'https://x.example' },
						],
					},
				},
			]),
			ORIGIN,
		)
		expect(links.paths).toEqual(['/products', '/about', '/faqs'])
	})

	test('finds links written in text', () => {
		const links = extractPageLinks(
			page([{ type: 'Text', props: { markdown: 'See [our story](/story) and [elsewhere](https://x.example).' } }]),
		)
		expect(links.paths).toEqual(['/story'])
	})

	test('product and auction blocks link to their item pages', () => {
		expect(extractPageLinks(page([{ type: 'ProductGrid', props: {} }]))).toMatchObject({ showsProducts: true, showsAuctions: false })
		expect(extractPageLinks(page([{ type: 'AuctionList', props: {} }]))).toMatchObject({ showsProducts: false, showsAuctions: true })
	})
})
