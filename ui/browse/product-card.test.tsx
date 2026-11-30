/**
 * ui/browse/product-card.test.tsx — Unit tests for the one ProductCard,
 * ProductContextMenu, and ProductStrip.
 *
 * Uses bun:test + renderToStaticMarkup (react-dom/server), matching the
 * existing test pattern in ui/products/product-search-results.test.tsx.
 */

import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ProductCard, ProductContextMenu, type ProductCardProps } from './product-card'
import { ProductStrip } from './product-strip'
import type { MaterialClass } from './art'
import type { StripItem } from './product-strip'

function makeCard(opts: Partial<ProductCardProps> = {}): ProductCardProps {
	return {
		id: 'test-1',
		title: 'Test Product',
		material: 'm1' as MaterialClass,
		...opts,
	}
}

// ---------------------------------------------------------------------------
// ProductCard
// ---------------------------------------------------------------------------

describe('ProductCard', () => {
	test('renders the zine tile: the card, the shot, the identity/title row and the price row', () => {
		const markup = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c1' })))

		expect(markup).toContain('data-slot="product-card"')
		expect(markup).toContain('widget-product-card-c1')
		expect(markup).toContain('<article')
		expect(markup).toContain('class="zn-pc"')
		expect(markup).toContain('class="zn-ph"')
		expect(markup).toContain('class="zn-b"')
		expect(markup).toContain('class="zn-t"')
	})

	test('renders the title as the card’s real anchor with a stretched hit area', () => {
		const markup = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c2', href: '/products/pottery/mug-abc' })))

		expect(markup).toContain('href="/products/pottery/mug-abc"')
		expect(markup).toContain('after:absolute')
		expect(markup).toContain('after:inset-0')
	})

	test('renders no link when the caller has no deep link', () => {
		const markup = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c3' })))
		expect(markup).not.toContain('href="/products')
	})

	test('renders the host-resolved identity node in its own slot', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductCard, makeCard({ id: 'c4', identity: createElement('span', { 'data-testid': 'id-node' }, 'Seller') })),
		)
		expect(markup).toContain('data-slot="card-identity"')
		expect(markup).toContain('data-testid="id-node"')
	})

	test('renders the host-resolved single price line, and nothing when absent', () => {
		const withPrice = renderToStaticMarkup(
			createElement(ProductCard, makeCard({ id: 'c5', price: createElement('span', null, '21,000 sats') })),
		)
		expect(withPrice).toContain('class="zn-p"')
		expect(withPrice).toContain('21,000 sats')

		const withoutPrice = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c6' })))
		expect(withoutPrice).not.toContain('class="zn-p"')
	})

	test('renders the overlay badge when one is supplied', () => {
		const markup = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c7', badge: 'Best seller' })))
		expect(markup).toContain('class="zn-badge"')
		expect(markup).toContain('Best seller')
	})

	test('renders the optional notice node inside the card', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductCard, makeCard({ id: 'c8', notice: createElement('div', { id: 'test-notice' }, 'Test listing') })),
		)
		expect(markup).toContain('id="test-notice"')
	})

	test("renders the listing's own image when it carries one, art otherwise", () => {
		const withImage = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c9', image: 'https://example.test/mug.png' })))
		expect(withImage).toContain('src="/api/img?w=480&amp;u=https%3A%2F%2Fexample.test%2Fmug.png"')
		expect(withImage).toContain('mz-img')

		const withoutImage = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c10' })))
		expect(withoutImage).not.toContain('<img')
		expect(withoutImage).toContain('widget-product-art-m1')
	})

	test('renders the three-dots tool and its context menu with Add to list / Copy link / Open in new tab', () => {
		const markup = renderToStaticMarkup(
			createElement(
				ProductCard,
				makeCard({
					id: 'c11',
					href: '/products/pottery/mug-abc',
					menuOpen: true,
					addToListSlot: createElement('button', { 'data-testid': 'add-to-list-slot' }, 'Add to list'),
					onReport: () => {},
				}),
			),
		)

		expect(markup).toContain('data-slot="tool-three-dots"')
		expect(markup).toContain('aria-label="More actions"')
		expect(markup).toContain('aria-expanded="true"')
		expect(markup).toContain('data-testid="widget-product-context-menu"')
		expect(markup).toContain('data-testid="add-to-list-slot"')
		expect(markup).toContain('data-testid="widget-context-menu-copy-link"')
		expect(markup).toContain('data-testid="widget-context-menu-open-new-tab"')
		expect(markup).toContain('Open in new tab')
		expect(markup).toContain('data-testid="widget-context-menu-report"')
	})

	test('keeps the context menu closed by default', () => {
		const markup = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c12' })))
		expect(markup).not.toContain('data-testid="widget-product-context-menu"')
		expect(markup).toContain('aria-expanded="false"')
	})

	test('renders with custom className', () => {
		const markup = renderToStaticMarkup(createElement(ProductCard, makeCard({ id: 'c13', className: 'custom-class' })))
		expect(markup).toContain('custom-class')
		expect(markup).toContain('zn-pc')
	})
})

// ---------------------------------------------------------------------------
// ProductContextMenu
// ---------------------------------------------------------------------------

describe('ProductContextMenu', () => {
	test('renders closed (no DOM output)', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductContextMenu, {
				open: false,
				onClose: () => {},
			}),
		)
		expect(markup).not.toContain('widget-product-context-menu')
	})

	test('renders add to list when open and callback provided', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductContextMenu, {
				open: true,
				onAddToList: () => {},
				onClose: () => {},
			}),
		)
		expect(markup).toContain('widget-product-context-menu')
		expect(markup).toContain('widget-context-menu-add-to-list')
	})

	test('renders copy link when open and callback provided', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductContextMenu, {
				open: true,
				onCopyLink: () => {},
				onClose: () => {},
			}),
		)
		expect(markup).toContain('widget-product-context-menu')
		expect(markup).toContain('widget-context-menu-copy-link')
	})

	test('renders report when open and callback provided', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductContextMenu, {
				open: true,
				onReport: () => {},
				onClose: () => {},
			}),
		)
		expect(markup).toContain('widget-product-context-menu')
		expect(markup).toContain('widget-context-menu-report')
	})

	test('renders open in new tab as a real anchor when a href is supplied', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductContextMenu, {
				open: true,
				openHref: '/products/pottery/mug-abc',
				onCopyLink: () => {},
				onReport: () => {},
				onClose: () => {},
			}),
		)
		expect(markup).toContain('widget-context-menu-open-new-tab')
		expect(markup).toContain('href="/products/pottery/mug-abc"')
		expect(markup).toContain('target="_blank"')
		expect(markup).toContain('rel="noopener noreferrer"')
		expect(markup).toContain('Open in new tab')
	})

	test('exposes a host-supplied add-to-list row in place of the callback button', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductContextMenu, {
				open: true,
				onAddToList: () => {},
				addToListSlot: createElement('button', { 'data-testid': 'test-add-to-list-slot' }, 'Add to list'),
				onClose: () => {},
			}),
		)
		expect(markup).toContain('data-testid="test-add-to-list-slot"')
		expect(markup).not.toContain('widget-context-menu-add-to-list')
	})

	test('renders custom className', () => {
		const markup = renderToStaticMarkup(
			createElement(ProductContextMenu, {
				open: true,
				onClose: () => {},
				className: 'custom-menu-class',
			}),
		)
		expect(markup).toContain('custom-menu-class')
	})
})

// ---------------------------------------------------------------------------
// ProductStrip
// ---------------------------------------------------------------------------

describe('ProductStrip', () => {
	function makeItem(opts: Partial<StripItem> = {}) {
		return {
			id: 'item-1',
			title: 'Item One',
			seller: 'Seller A',
			material: 'm1' as MaterialClass,
			symbolId: 'p-bowl' as StripItem['symbolId'],
			href: '/?p=item-1',
			...opts,
		}
	}

	test('renders strip with all items and data-testid', () => {
		const items = [makeItem({ id: 'i1' }), makeItem({ id: 'i2', material: 'm2' })]
		const markup = renderToStaticMarkup(createElement(ProductStrip, { items }))
		expect(markup).toContain('widget-product-strip')
		expect(markup).toContain('widget-strip-item-i1')
		expect(markup).toContain('widget-strip-item-i2')
	})

	test('renders single item strip', () => {
		const markup = renderToStaticMarkup(createElement(ProductStrip, { items: [makeItem({ id: 'solo' })] }))
		expect(markup).toContain('widget-product-strip')
		expect(markup).toContain('widget-strip-item-solo')
	})
})
