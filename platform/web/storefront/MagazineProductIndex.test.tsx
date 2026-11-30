/**
 * `MagazineProductIndex.test.tsx` — the magazine home's **product** reads with
 * the products index as their source.
 *
 * Two surfaces, one gate (`getBrowseSearchProvider()`):
 *   - the category section (`CategorySectionSlot`) — read by the seller's own
 *     `t` tags, which the index answers with one `category_tags IN [...]`;
 *   - the featured showcase (`useShowcaseProducts`, the spread/pinboard/picks) —
 *     read by the curator's `30402:<pubkey>:<d>` coordinates.
 *
 * Each test seeds the index read's own query key. With the provider off the
 * seeded rows must NOT be painted: the section then reads its relay path and
 * reports that read's state, unchanged.
 */
import { afterEach, describe, expect, test, mock } from 'bun:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configureBrowseSearch, resetBrowseSearchConfig } from '@platform/web/browse/browseQuery'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'

/** The card host reaches for the router; these tests are about the read, not the card. */
mock.module('@platform/web/products/ProductCardHost', () => ({
	ProductCardHost: ({ product }: { product: { tags: string[][] } }) =>
		createElement('div', { 'data-product': product.tags.find((tag) => tag[0] === 'd')?.[1] ?? 'no-d' }),
}))

mock.module('@platform/web/config/publicConfigQuery', () => ({
	useConfigQuery: () => ({ data: { appPublicKey: AUTHOR } }),
}))

mock.module('@platform/web/featured/featuredQueries', () => ({
	useFeaturedProducts: () => ({ data: { featuredProducts: [COORDINATE] }, isLoading: false }),
	useFeaturedCollections: () => ({ data: null }),
	useFeaturedAuctions: () => ({ data: null }),
	useFeaturedUsers: () => ({ data: null }),
}))

import { CategorySectionSlot, useShowcaseProducts } from './MagazineBlockSlots'
import { productIndexQueryOptions } from './productIndexRead'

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
			['image', 'https://cdn.test/tee.png'],
		],
		...overrides,
	}
}

function clientWith(key: readonly unknown[], data: unknown): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	client.setQueryData(key, data)
	return client
}

function render(client: QueryClient, children: ReactElement): string {
	return renderToStaticMarkup(createElement(QueryClientProvider, { client }, children))
}

/** A probe that reports what `useShowcaseProducts` resolved, with no magazine visuals in the way. */
function ShowcaseProbe({ source, productDTags, count }: { source: 'featured' | 'picked'; productDTags: string[]; count: number }) {
	const { products, isLoading } = useShowcaseProducts(source, productDTags, count)
	const ids = (products ?? []).map((event) => event.tags.find((tag) => tag[0] === 'd')?.[1] ?? 'no-d')
	return createElement('div', { 'data-showcase': `loading=${isLoading} products=${ids.join('|')}` })
}

afterEach(() => {
	resetBrowseSearchConfig()
})

const CATEGORY_PROPS = { id: 'cat-1', label: '', title: 'Pottery', subtitle: '', tags: 'pottery', limit: 3, linkLabel: 'See all' }

/** The section's read: one tag, so the index is asked for `PER_TAG_READ` listings of it. */
function seededCategoryClient(event: NostrEventLike | null): QueryClient {
	return clientWith(productIndexQueryOptions({ tags: ['pottery'], limit: 24, visibility: 'purchasable' }).queryKey, event ? [event] : [])
}

describe('the category section', () => {
	test('provider on: the section paints the listings the index resolved for its tags', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const markup = render(seededCategoryClient(listing()), createElement(CategorySectionSlot, CATEGORY_PROPS))
		expect(markup).toContain('data-product="tee"')
	})

	test('provider off: the index is not a source — its seeded listings are not painted', () => {
		const markup = render(seededCategoryClient(listing()), createElement(CategorySectionSlot, CATEGORY_PROPS))
		expect(markup).not.toContain('data-product="tee"')
		// The relay read is the source and no relay has answered.
		expect(markup).toContain('mz-skel')
	})

	test('provider on: an empty index answer renders the section’s own empty state', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const markup = render(seededCategoryClient(null), createElement(CategorySectionSlot, CATEGORY_PROPS))
		expect(markup).not.toContain('data-product="tee"')
		expect(markup).not.toContain('mz-skel')
	})
})

describe('the featured showcase', () => {
	function seededShowcaseClient(event: NostrEventLike | null): QueryClient {
		return clientWith(productIndexQueryOptions({ coordinates: [COORDINATE], limit: 1 }).queryKey, event ? [event] : [])
	}

	test('provider on: the curator’s coordinate is resolved from the index', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const markup = render(seededShowcaseClient(listing()), createElement(ShowcaseProbe, { source: 'featured', productDTags: [], count: 3 }))
		expect(markup).toContain('products=tee')
	})

	test('provider off: the index’s seeded listing is not painted, and the relay read is the source', () => {
		const markup = render(seededShowcaseClient(listing()), createElement(ShowcaseProbe, { source: 'featured', productDTags: [], count: 3 }))
		expect(markup).toContain('loading=true products=')
	})

	test('provider on: a hand-picked row has no index read (bare `d` tags are not addresses)', () => {
		configureBrowseSearch({ provider: 'rabbithole' })
		const markup = render(
			seededShowcaseClient(listing()),
			createElement(ShowcaseProbe, { source: 'picked', productDTags: ['tee'], count: 3 }),
		)
		// The seeded index answer belongs to the featured coordinate, so a picked
		// row must not pick it up: its own relay read is what answers.
		expect(markup).toContain('loading=true products=')
	})
})
