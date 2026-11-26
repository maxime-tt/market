/**
 * ui/browse/scope-preview.test.tsx — the preview tile inside a search scope card.
 *
 * A preview is deliberately smaller and simpler than the results grid's product
 * card: a fixed compact width (well under the grid's 320px track), a square
 * shot, a two-line title and — only when the listing states one — a muted price.
 * No seller line, no tools, no stock note.
 */

import { describe, expect, test } from 'bun:test'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ScopePreview } from './scope-preview'
import { UiProvider } from '../provider/UiProvider'

describe('ScopePreview', () => {
	test('links the whole tile to the listing, at a fixed compact width', () => {
		const markup = renderToStaticMarkup(createElement(ScopePreview, { href: '/products/pottery/mug-abcd1234', title: 'Speckled Tumbler' }))
		expect(markup).toContain('data-slot="scope-preview"')
		expect(markup).toContain('href="/products/pottery/mug-abcd1234"')
		expect(markup).toContain('Speckled Tumbler')
		// A fixed width under the results grid's 320px track: a scope card can
		// never stretch the grid.
		expect(markup).toContain('w-[120px]')
		expect(markup).toContain('line-clamp-2')
	})

	test('renders the listing’s own image, square and covered', () => {
		const markup = renderToStaticMarkup(
			createElement(ScopePreview, { href: '/p/one', title: 'Mug', image: 'https://example.test/mug.png' }),
		)
		expect(markup).toContain('data-slot="scope-preview-shot"')
		expect(markup).toContain('src="https://example.test/mug.png"')
		expect(markup).toContain('object-cover')
		expect(markup).toContain('aspect-square')
		// A real image means no art fallback underneath it.
		expect(markup).not.toContain('widget-product-art')
	})

	test('falls back to the deterministic art tile when the listing has no image', () => {
		const markup = renderToStaticMarkup(createElement(ScopePreview, { href: '/p/one', title: 'Mug', material: 'm3' }))
		expect(markup).toContain('data-testid="widget-product-art-m3"')
		expect(markup).not.toContain('<img')
	})

	test('states the price, muted, only when the listing states one', () => {
		const priced = renderToStaticMarkup(
			createElement(ScopePreview, { href: '/p/one', title: 'Mug', priceLabel: '18,000', priceUnit: 'sats' }),
		)
		expect(priced).toContain('data-slot="scope-preview-price"')
		expect(priced).toContain('18,000 sats')
		expect(priced).toContain('text-text-mid')

		const unpriced = renderToStaticMarkup(createElement(ScopePreview, { href: '/p/one', title: 'Mug' }))
		expect(unpriced).not.toContain('data-slot="scope-preview-price"')
	})

	test('carries no card chrome: no seller line, no tools, no stock note', () => {
		const markup = renderToStaticMarkup(
			createElement(ScopePreview, { href: '/p/one', title: 'Mug', priceLabel: '18,000', priceUnit: 'sats' }),
		)
		for (const slot of ['product-card', 'tools', 'tool-three-dots', 'price-row']) {
			expect(markup).not.toContain(`data-slot="${slot}"`)
		}
	})

	test('opens the listing through the app’s SPA link primitive, not a full document load', () => {
		// A raw `<a href>` reloads the whole SPA, re-running boot and auth; the
		// host swaps `UiLink` for the router's `Link`, so the tile must use that
		// primitive. The marker stands in for the router link here.
		const CustomLink = ({ href, children }: { href: string; children?: ReactNode }) =>
			createElement('a', { 'data-router-link': '1', href }, children)
		const markup = renderToStaticMarkup(
			createElement(UiProvider, {
				components: { Link: CustomLink },
				children: createElement(ScopePreview, { href: '/products/pottery/mug-abcd1234', title: 'Speckled Tumbler' }),
			}),
		)
		expect(markup).toContain('data-router-link="1"')
		expect(markup).toContain('href="/products/pottery/mug-abcd1234"')
		// The tile itself still carries its slot, which the router link cannot.
		expect(markup).toContain('data-slot="scope-preview"')
	})
})
