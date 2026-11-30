import { describe, expect, test } from 'bun:test'
import { validateStorefrontPageForPublish, wholeScreenBlockErrors } from '@sdk/commerce/storefront/storefrontPage'
import { BUILT_IN_PAGE_LAYOUTS, builtInLayoutBlocks, builtInLayoutPage, hasBuiltInLayout } from './builtInPageLayouts'
import { isCompiledInName } from '@sdk/config/routeNames'

describe('built-in page layouts (ADR-0062)', () => {
	test('every layout belongs to a compiled-in page', () => {
		for (const name of Object.keys(BUILT_IN_PAGE_LAYOUTS)) expect(isCompiledInName(name)).toBe(true)
	})

	test('every default layout is a publishable page', () => {
		for (const name of Object.keys(BUILT_IN_PAGE_LAYOUTS)) {
			const result = validateStorefrontPageForPublish(builtInLayoutPage(name))
			expect(result.ok).toBe(true)
		}
	})

	test('FAQs is one FAQ list block', () => {
		expect(builtInLayoutBlocks('faqs')?.map((block) => block.type)).toEqual(['FaqList'])
	})

	test('Products is one product browser block', () => {
		expect(builtInLayoutBlocks('products')?.map((block) => block.type)).toEqual(['ProductBrowser'])
	})

	test('Auctions is one all auctions block', () => {
		expect(builtInLayoutBlocks('auctions')?.map((block) => block.type)).toEqual(['AuctionBoard'])
	})

	test('Community is one community feed block', () => {
		expect(builtInLayoutBlocks('community')?.map((block) => block.type)).toEqual(['CommunityFeed'])
	})

	test('Posts is one posts feed block', () => {
		expect(builtInLayoutBlocks('posts')?.map((block) => block.type)).toEqual(['PostsFeed'])
	})

	test('Lists is one lists block', () => {
		expect(builtInLayoutBlocks('lists')?.map((block) => block.type)).toEqual(['ListsBrowser'])
	})

	test('Workshop is one workshop catalogue block', () => {
		expect(builtInLayoutBlocks('workshop')?.map((block) => block.type)).toEqual(['WorkshopCatalogue'])
	})

	test('a name without a layout has none', () => {
		expect(hasBuiltInLayout('nostr')).toBe(false)
		expect(builtInLayoutPage('nostr')).toBeNull()
	})

	test('each call hands out a fresh copy', () => {
		const first = builtInLayoutBlocks('faqs')!
		first[0].props.id = 'changed'
		expect(builtInLayoutBlocks('faqs')![0].props.id).toBe('built-in-faqs-faq-list')
	})

	test('the start look is kept, the title is not', () => {
		const page = builtInLayoutPage('faqs', { theme: 'default', title: 'Home' })!
		expect(page.root.props.theme).toBe('default')
		expect(page.root.props.title).toBe('')
	})
})

describe('whole-screen blocks are once per page', () => {
	test('two FAQ lists are refused with a plain message', () => {
		expect(wholeScreenBlockErrors([{ type: 'FaqList' }, { type: 'Text' }, { type: 'FaqList' }])).toEqual([
			'FAQ list can only be used once on a page. This page has 2.',
		])
		const page = builtInLayoutPage('faqs')!
		const doubled = { ...page, content: [...page.content, { type: 'FaqList', props: { id: 'second' } }] }
		const result = validateStorefrontPageForPublish(doubled)
		expect(result.ok).toBe(false)
	})

	test('one is fine', () => {
		expect(wholeScreenBlockErrors([{ type: 'FaqList' }])).toEqual([])
	})
})
