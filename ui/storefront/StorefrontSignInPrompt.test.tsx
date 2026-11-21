import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StorefrontProvider } from './StorefrontContext'
import { StorefrontSignInPrompt } from './StorefrontSignInPrompt'
import { ProductGridBlock } from './blocks/ProductGridBlock'

describe('StorefrontSignInPrompt', () => {
	test('names the builder and its three steps', () => {
		const html = renderToStaticMarkup(createElement(StorefrontSignInPrompt, { onSignIn: () => {} }))
		expect(html).toContain('Make your own page')
		for (const step of ['Choose layout', 'Choose colours', 'Make it yours']) expect(html).toContain(step)
		expect(html).toContain('Sign in to start')
	})
})

describe('ProductGridBlock empty state (ADR-0040)', () => {
	const props = {
		title: '',
		source: 'all' as const,
		collectionDTag: '',
		limit: 12,
		columns: 3 as const,
		emptyMessage: 'Nothing listed here yet.',
		products: [],
		isLoading: false,
		isError: false,
		renderProduct: () => null,
	}

	test('in the editor it links to adding a first product', () => {
		const html = renderToStaticMarkup(
			createElement(StorefrontProvider, {
				value: { pubkey: 'p', isEditing: true, addProductHref: '/dashboard/products/products/new' },
				children: createElement(ProductGridBlock, props),
			}),
		)
		expect(html).toContain('Add your first product')
		expect(html).toContain('href="/dashboard/products/products/new"')
		expect(html).not.toContain('Nothing listed here yet.')
	})

	test('on the published page it shows the author’s message, with no editor link', () => {
		const html = renderToStaticMarkup(
			createElement(StorefrontProvider, { value: { pubkey: 'p', isEditing: false }, children: createElement(ProductGridBlock, props) }),
		)
		expect(html).toContain('Nothing listed here yet.')
		expect(html).not.toContain('Add your first product')
	})
})
