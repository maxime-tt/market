/**
 * `StorefrontProductIndex.test.tsx` — the storefront **product** blocks with the
 * products index as their source.
 *
 * Three surfaces, one gate (`getBrowseSearchProvider()`):
 *   - `ProductRow` (list-sourced) — the list's own `30402:<pubkey>:<d>`
 *     coordinates, resolved by address. A manual row stores bare `d` tags, which
 *     are not addresses, so the index is not a source for it (asserted here too,
 *     so the boundary is pinned rather than assumed).
 *   - `ProductGrid` / `FeaturedProduct` — the author's listings.
 *
 * Each test seeds the index read's own query key, so the render turns only on
 * which source answered. The relays are never dialled: with the provider off the
 * seeded index rows must NOT be painted, and the block reports the relay read's
 * own state instead.
 */
import { afterEach, describe, expect, test, mock } from 'bun:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configureBrowseSearch, resetBrowseSearchConfig } from '@platform/web/browse/browseQuery'
import { listsKeys } from '@sdk/core/query/queryKeyFactory'
import { StorefrontProvider } from '@ui/storefront/StorefrontContext'
import type { FeaturedProductBlockProps, ProductGridBlockProps, ProductRowBlockProps } from '@ui/storefront'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'

/** The card host reaches for the router; these tests are about the read, not the card. */
mock.module('@platform/web/products/ProductCardHost', () => ({
	ProductCardHost: ({ product }: { product: { tags: string[][] } }) =>
		createElement('div', { 'data-product': product.tags.find((tag) => tag[0] === 'd')?.[1] ?? 'no-d' }),
}))

import { productIndexQueryOptions } from './productIndexRead'
import { storefrontBlockSlots } from './StorefrontBlockSlots'

const AUTHOR = 'a'.repeat(64)
const COORDINATE = `30402:${AUTHOR}:tee`

function listing(overrides: Partial<NostrEventLike> = {}): NostrEventLike {
	return {
		id: 'e'.repeat(64),
		pubkey: AUTHOR,
		kind: 30402,
		created_at: 1_700_000_000,
		content: '',
		tags: [
			['d', 'tee'],
			['title', 'Test Tee'],
		],
		...overrides,
	}
}

function clientWith(key: readonly unknown[], data: unknown): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	client.setQueryData(key, data)
	return client
}

function renderSlot(element: ReactElement, client: QueryClient): string {
	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client },
			createElement(StorefrontProvider, { value: { pubkey: AUTHOR, isEditing: false }, children: element }),
		),
	)
}

afterEach(() => {
	resetBrowseSearchConfig()
})

const ProductRow = storefrontBlockSlots.ProductRow!
const ProductGrid = storefrontBlockSlots.ProductGrid!
const FeaturedProduct = storefrontBlockSlots.FeaturedProduct!

/** The row's read: one list coordinate, so the index is asked for exactly one address. */
function seededRowClient(event: NostrEventLike | null): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	client.setQueryData(listsKeys.byATag(AUTHOR, 'summer'), { items: [COORDINATE] })
	client.setQueryData(productIndexQueryOptions({ coordinates: [COORDINATE], limit: 1 }).queryKey, event ? [event] : [])
	return client
}

describe('ProductRow, list source', () => {
	const props: ProductRowBlockProps = { source: 'list', listRef: 'summer', productDTags: [] }

	test('provider on: the row paints the listing the index resolved', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const markup = renderSlot(createElement(ProductRow, props), seededRowClient(listing()))
		expect(markup).toContain('data-product="tee"')
	})

	test('provider off: the index is not a source — its seeded listing is not painted', () => {
		const markup = renderSlot(createElement(ProductRow, props), seededRowClient(listing()))
		// The relay read is the source and no relay has answered, so the row
		// reports "nothing yet" rather than showing the index's answer.
		expect(markup).not.toContain('data-product="tee"')
		expect(markup).toContain('storefront-product-row-loading')
	})

	test('provider on: a coordinate the index did not return leaves the row empty, not invented', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const markup = renderSlot(createElement(ProductRow, props), seededRowClient(null))
		expect(markup).not.toContain('data-product="tee"')
	})
})

describe('ProductRow, manual source', () => {
	// A bare `d` tag is not an address and the listings index exposes no `d_tag`
	// filter, so the manual row keeps its relay read in every provider state.
	test('the index is never the source for a hand-picked row', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const client = clientWith(['storefront', 'product-row', 'tee'], [listing()])
		const props: ProductRowBlockProps = { source: 'manual', listRef: '', productDTags: ['tee'] }
		const markup = renderSlot(createElement(ProductRow, props), client)
		expect(markup).toContain('data-product="tee"')
	})
})

describe('the author-scoped grid', () => {
	const props: ProductGridBlockProps = {
		title: 'Shop',
		source: 'all',
		collectionDTag: '',
		limit: 12,
		columns: 3,
		emptyMessage: 'No products yet.',
	}
	const featuredProps: FeaturedProductBlockProps = { productDTag: 'tee' }

	function seededGridClient(event: NostrEventLike | null): QueryClient {
		return clientWith(productIndexQueryOptions({ author: AUTHOR, limit: 50, visibility: 'purchasable' }).queryKey, event ? [event] : [])
	}

	test('provider on: the grid paints the author’s listings from the index', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		expect(renderSlot(createElement(ProductGrid, props), seededGridClient(listing()))).toContain('data-product="tee"')
	})

	test('provider off: the index’s seeded listings are not painted', () => {
		const markup = renderSlot(createElement(ProductGrid, props), seededGridClient(listing()))
		expect(markup).not.toContain('data-product="tee"')
		expect(markup).toContain('storefront-product-grid-loading')
	})

	test('provider on: FeaturedProduct resolves its `d` tag out of the same index read', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		expect(renderSlot(createElement(FeaturedProduct, featuredProps), seededGridClient(listing()))).toContain('data-product="tee"')
	})

	test('provider off: FeaturedProduct is not answered by the index', () => {
		expect(renderSlot(createElement(FeaturedProduct, featuredProps), seededGridClient(listing()))).not.toContain('data-product="tee"')
	})
})
