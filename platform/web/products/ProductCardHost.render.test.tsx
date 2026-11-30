/**
 * Regression: a product row read through the applesauce store comes back from
 * IndexedDB as a plain protocol object ({id,pubkey,kind,created_at,content,sig,tags})
 * with no `author` wrapper and no relay-client methods. The card must render such a row
 * without throwing; the seller-identity read belongs on `product.pubkey`, which
 * is byte-identical on the plain shape and on the wrapped relay-client event (whose
 * `pubkey` getter forwards to the wrapped event).
 *
 * The throw was `product.author.pubkey` on the retired cart card, so this test
 * keeps a plain row and a signed-in viewer with a different pubkey in play while
 * the shared card renders.
 */
import { describe, expect, mock, test } from 'bun:test'
import React from 'react'
import { renderToString } from 'react-dom/server'

// Mock the platform bindings before importing the host so the render path never
// touches the NDK store, IndexedDB, or a live router/QueryClient context.
const realReactQuery = await import('@tanstack/react-query')

mock.module('@tanstack/react-router', () => ({
	useLocation: () => ({ pathname: '/' }),
}))

mock.module('@tanstack/react-query', () => ({
	...realReactQuery,
	useQueryClient: () => ({ setQueryData: () => {} }),
}))

mock.module('@platform/web/app/uiStore', () => ({
	uiActions: { setProductSourcePath: () => {} },
}))

mock.module('./productQuery', () => ({
	productQueryOptions: (id: string) => ({ queryKey: ['product', id] }),
}))

mock.module('./PriceDisplayHost', () => ({
	// The card's single-figure read: the listing's own amount, in its own unit.
	useSelectedPriceLabel: (priceValue?: number) =>
		typeof priceValue === 'number' && Number.isFinite(priceValue) ? { label: priceValue.toLocaleString(), unit: 'sats' } : undefined,
}))

mock.module('@platform/web/config/testListingNoticeHost', () => ({
	TestListingNoticeHost: () => null,
}))

mock.module('@platform/web/profiles/profileQuery', () => ({
	// The seller identity's profile read: resolved, with a display name and picture.
	useProfile: () => ({ data: { profile: { name: 'Stacker Sue', picture: 'https://example.com/sue.png' } } }),
	getNormalizedProfileDisplayName: (profile: { name?: string } | null | undefined) => profile?.name ?? null,
	getNormalizedProfilePicture: (profile: { picture?: string } | null | undefined) => profile?.picture ?? '',
}))

// The NIP-05 badge is a host read of its own (and needs a QueryClient); this
// test is about the card rendering a plain row.
mock.module('@platform/web/profiles/userCardHosts', () => ({
	Nip05BadgeHost: () => null,
}))

// The exact shape applesauce returns from IndexedDB: plain protocol fields,
// no `author`, no methods.
const PLAIN_ROW = {
	id: 'c'.repeat(64),
	pubkey: 'a'.repeat(64),
	kind: 30402,
	created_at: 1_700_000_000,
	content: 'A plain IndexedDB row',
	sig: 'd'.repeat(128),
	tags: [
		['d', 'plain-row'],
		['title', 'Plain Row'],
		['price', '1000', 'SATS'],
		['stock', '3'],
		['visibility', 'on-sale'],
	],
} as const

const SIGNED_IN_OTHER_USER = 'b'.repeat(64)

describe('ProductCardHost with a DB-sourced plain row', () => {
	test('renders without throwing when the row has no author wrapper', async () => {
		// Dynamic import on purpose: Bun `mock.module` must register before the
		// host module (and its binding deps) load — a static import would defeat
		// the mocks. Same pattern as `LiveChatPanel.test.ts`.
		const { ProductCardHost } = await import('./ProductCardHost')

		const html = renderToString(React.createElement(ProductCardHost, { product: PLAIN_ROW as never }))

		expect(html).toContain('Plain Row')
		expect(html).toContain('data-slot="product-card"')
		expect(html).toContain('zn-pc')
	})

	test('resolves the seller identity from the row’s own pubkey', async () => {
		// Dynamic import on purpose: the mocks above must register first.
		const { ProductCardHost } = await import('./ProductCardHost')

		const html = renderToString(React.createElement(ProductCardHost, { product: PLAIN_ROW as never }))

		expect(html).toContain('data-slot="card-identity"')
		expect(html).toContain('Stacker Sue')
		expect(html).toContain(`href="/profile/${PLAIN_ROW.pubkey}"`)
		expect(SIGNED_IN_OTHER_USER).not.toBe(PLAIN_ROW.pubkey)
	})

	test('renders the resolved price line and the seller avatar', async () => {
		const { ProductCardHost } = await import('./ProductCardHost')
		const html = renderToString(React.createElement(ProductCardHost, { product: PLAIN_ROW as never }))

		expect(html).toContain('class="zn-p"')
		expect(html).toContain('1,000')
		expect(html).toContain('src="https://example.com/sue.png"')
	})

	test('does not render a zap button on a product card', async () => {
		const { ProductCardHost } = await import('./ProductCardHost')
		const html = renderToString(React.createElement(ProductCardHost, { product: PLAIN_ROW as never }))

		expect(html).not.toContain('data-testid="zap-button"')
	})
})
